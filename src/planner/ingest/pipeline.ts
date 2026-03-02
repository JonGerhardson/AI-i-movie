import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import type Database from 'better-sqlite3';
import type { AgentConfig, SceneBoundary, Transcript } from '../../common/types.js';
import { fastHash } from '../../common/hash.js';
import { detectScenes } from '../../executor/heuristics/scene-detect.js';
import { detectAudioPeaks } from '../../executor/heuristics/audio-peaks.js';
import { probeMedia, extractFrames } from '../../executor/context/index.js';
import { stitchGrid } from '../../executor/context/index.js';
import { createSourceWorkspace } from '../project.js';
import {
  insertSource,
  insertScenes,
  insertTranscriptSegments,
  insertEmbedding,
} from '../catalog/queries.js';
import type { TranscribeAdapter } from './speakr.js';
import { extractAudio } from './speakr.js';
import { embedScenes } from './clip-embed.js';

export interface IngestConfig {
  scene_detection: AgentConfig['scene_detection'];
  audio_peaks: AgentConfig['audio_peaks'];
  max_frames: number;
  transcriber: TranscribeAdapter;
  skip_embeddings?: boolean;
}

export interface IngestResult {
  source_id: string;
  hash: string;
  scenes: SceneBoundary[];
  transcript: Transcript;
  embedding_count: number;
}

export async function ingestFile(
  projectPath: string,
  db: Database.Database,
  filePath: string,
  sourceId: string,
  config: IngestConfig,
): Promise<IngestResult> {
  // 1. Hash
  const hash = await fastHash(filePath);

  // 2. Create source workspace
  const wsPath = await createSourceWorkspace(projectPath, hash, filePath.split('/').pop()!);

  // 3. Probe media
  const probe = await probeMedia(filePath);

  // 4. Scene detection
  const sceneResult = await detectScenes(filePath, wsPath, config.scene_detection);
  const scenes = sceneResult.scenes;

  // 5. Parallel: audio peaks + transcription + frame extraction
  const audioPath = join(wsPath, 'audio.wav');
  const [_audioPeaks, transcript, _frames] = await Promise.all([
    detectAudioPeaks(filePath, wsPath, config.audio_peaks),
    extractAudio(filePath, audioPath)
      .then(() => config.transcriber.transcribe(audioPath))
      .then(t => { t.source_id = sourceId; return t; }),
    extractFrames(filePath, wsPath, scenes, config.max_frames),
  ]);

  // 6. After frames: parallel grid + embeddings
  const sceneFrames = scenes.map((s, i) => ({
    sceneId: `${sourceId}_scene_${String(s.index).padStart(2, '0')}`,
    framePath: join(wsPath, 'frames', `frame_${String(i).padStart(4, '0')}.jpg`),
  }));

  const [_grid, embeddings] = await Promise.all([
    stitchGrid(wsPath, _frames).catch(() => null), // grid is optional
    config.skip_embeddings
      ? Promise.resolve(new Map<string, Float32Array>())
      : embedScenes(sceneFrames).catch(() => new Map<string, Float32Array>()),
  ]);

  // 7. Write to catalog
  insertSource(db, {
    source_id: sourceId,
    filename: filePath.split('/').pop()!,
    file_hash: hash,
    duration: probe.duration,
    resolution: probe.resolution,
    codec: probe.codec,
    fps: probe.fps,
    has_speech: transcript.speech_detected ? 1 : 0,
    ingested_at: new Date().toISOString(),
  });

  insertScenes(db, sourceId, scenes);

  // Insert transcript segments per scene (match by time overlap)
  for (const scene of scenes) {
    const sceneId = `${sourceId}_scene_${String(scene.index).padStart(2, '0')}`;
    const overlapping = transcript.segments.filter(seg => seg.start < scene.end && seg.end > scene.start);
    if (overlapping.length > 0) {
      insertTranscriptSegments(db, sceneId, overlapping);
    }
  }

  // Insert embeddings
  for (const [sceneId, emb] of embeddings) {
    insertEmbedding(db, sceneId, emb);
  }

  // 8. Write transcript to workspace
  await writeFile(join(wsPath, 'transcript.json'), JSON.stringify(transcript, null, 2));

  return {
    source_id: sourceId,
    hash,
    scenes,
    transcript,
    embedding_count: embeddings.size,
  };
}

export async function ingestFiles(
  projectPath: string,
  db: Database.Database,
  filePaths: string[],
  config: IngestConfig,
  maxParallel: number = 4,
): Promise<IngestResult[]> {
  const results: IngestResult[] = [];
  let running = 0;
  let nextIdx = 0;

  return new Promise((resolve, reject) => {
    function startNext(): void {
      if (nextIdx >= filePaths.length && running === 0) {
        resolve(results);
        return;
      }

      while (running < maxParallel && nextIdx < filePaths.length) {
        const idx = nextIdx++;
        const sourceId = `src_${String(idx + 1).padStart(2, '0')}`;
        running++;
        ingestFile(projectPath, db, filePaths[idx], sourceId, config)
          .then(result => {
            results[idx] = result;
            running--;
            startNext();
          })
          .catch(reject);
      }
    }

    startNext();
  });
}
