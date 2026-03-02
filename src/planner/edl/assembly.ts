import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import type { EDL, ExecutorResponse, StructuredTimeline } from '../../common/types.js';
import { renderStructured } from '../../executor/execution/structured.js';
import { getTranscriptForScene } from '../catalog/queries.js';
import { timestampToSeconds } from '../../common/time.js';

const OUTPUT_DIR = '/tmp/agent_renders';

export async function assembleFinalOutput(
  edl: EDL,
  responses: ExecutorResponse[],
  projectPath: string,
): Promise<string> {
  const successfulCuts = responses.filter((r) => r.status === 'success' && r.output_path);

  if (successfulCuts.length === 0) {
    throw new Error('No successful cuts to assemble');
  }

  // Build a structured timeline from rendered cut files
  const timeline: StructuredTimeline = {
    execution_tier: 'structured',
    timeline: successfulCuts.map((r, i) => {
      const cut = edl.sequence.find((c) => c.id === r.cut_id);

      let volume: number | undefined;
      const volEffect = cut?.effects?.find(e => e.type === 'volume');
      if (volEffect && typeof volEffect.level === 'number') {
        volume = volEffect.level;
      }

      return {
        file: r.output_path!,
        start: '00:00:00.000', // already trimmed
        end: getDuration(cut),
        transition: cut?.transition_out ?? undefined,
        volume,
      };
    }),
    output_preset: edl.project.output_preset,
  };

  const { outputPath } = await renderStructured(timeline, 'assembled_output.mp4');

  // LUFS normalization
  const normalizedPath = join(OUTPUT_DIR, 'final_output.mp4');
  await runFfmpeg([
    '-i', outputPath,
    '-af', `loudnorm=I=${edl.audio.normalize_lufs}:LRA=11:TP=-1`,
    '-c:v', 'copy',
    '-y', normalizedPath,
  ]);

  let finalPath = normalizedPath;

  // Music underlay
  if (edl.audio.music_track) {
    const withMusicPath = join(OUTPUT_DIR, 'final_with_music.mp4');

    if (edl.audio.mix_strategy === 'music_only') {
      await runFfmpeg([
        '-i', normalizedPath,
        '-i', edl.audio.music_track,
        '-map', '0:v:0', '-map', '1:a:0',
        '-c:v', 'copy',
        '-c:a', 'aac', '-b:a', '192k',
        '-shortest',
        '-y', withMusicPath,
      ]);
    } else {
      await runFfmpeg([
        '-i', normalizedPath,
        '-i', edl.audio.music_track,
        '-filter_complex', '[1]volume=0.3[m];[0:a][m]amix=inputs=2:duration=first[aout]',
        '-map', '0:v', '-map', '[aout]',
        '-c:v', 'copy',
        '-y', withMusicPath,
      ]);
    }
    finalPath = withMusicPath;
  }

  return finalPath;
}

export function generateSRT(edl: EDL, db: Database.Database): string {
  let index = 1;
  let positionOffset = 0;
  const entries: string[] = [];

  for (const cut of edl.sequence) {
    const segments = getTranscriptForScene(db, cut.scene_id);
    const cutStart = timestampToSeconds(cut.start);

    for (const seg of segments) {
      const segStart = timestampToSeconds(seg.start_time) - cutStart + positionOffset;
      const segEnd = timestampToSeconds(seg.end_time) - cutStart + positionOffset;

      if (segStart < 0) continue;

      entries.push(
        `${index}\n${formatSRTTime(segStart)} --> ${formatSRTTime(segEnd)}\n${seg.text}\n`,
      );
      index++;
    }

    const cutDuration = timestampToSeconds(cut.end) - cutStart;
    positionOffset += cutDuration;
    if (cut.transition_in) {
      positionOffset -= cut.transition_in.duration;
    }
  }

  return entries.join('\n');
}

function getDuration(cut: { start: string; end: string } | undefined): string {
  if (!cut) return '00:00:05.000';
  const dur = timestampToSeconds(cut.end) - timestampToSeconds(cut.start);
  return formatHMS(dur);
}

function formatHMS(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${s.toFixed(3).padStart(6, '0')}`;
}

function formatSRTTime(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  const ms = Math.round((seconds % 1) * 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

function runFfmpeg(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    proc.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code !== 0) reject(new Error(`ffmpeg exited ${code}: ${stderr.slice(-500)}`));
      else resolve(stderr);
    });
  });
}
