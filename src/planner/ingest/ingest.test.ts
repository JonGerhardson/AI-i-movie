import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { access, rm, readFile } from 'node:fs/promises';
import type Database from 'better-sqlite3';
import {
  normalizeTranscript,
  normalizeWhisperX,
  StubAdapter,
  HttpSpeakrAdapter,
  WhisperXAdapter,
  extractAudio,
} from './speakr.js';
import type { TranscribeAdapter, SpeakrRawResponse, WhisperXRawResponse } from './speakr.js';
import { embedFrame } from './clip-embed.js';
import { ingestFile, ingestFiles } from './pipeline.js';
import { getSource, getAllSources, getScenesForSource, getTranscriptForScene } from '../catalog/queries.js';
import { DEFAULT_CONFIG } from '../../common/types.js';
import type { Transcript } from '../../common/types.js';
import { createProject, closeProject } from '../project.js';
import type { ProjectHandle } from '../project.js';

const TEST_VIDEO = join(process.cwd(), 'test_sample.mp4');

describe('normalizeTranscript (Speakr)', () => {
  it('should convert Speakr response to Transcript format', () => {
    const raw: SpeakrRawResponse = {
      segments: [
        { speaker: 'SPEAKER_01', sentence: 'Hello world', start_time: 1.5, end_time: 3.2 },
        { speaker: 'SPEAKER_02', sentence: 'Goodbye', start_time: 5.0, end_time: 7.8 },
      ],
    };

    const transcript = normalizeTranscript('src_01', raw);
    assert.equal(transcript.source_id, 'src_01');
    assert.equal(transcript.language, 'en');
    assert.equal(transcript.speech_detected, true);
    assert.equal(transcript.segments.length, 2);

    assert.equal(transcript.segments[0].speaker, 'SPEAKER_01');
    assert.equal(transcript.segments[0].text, 'Hello world');
    assert.equal(transcript.segments[0].start, '00:00:01.500');
    assert.equal(transcript.segments[0].end, '00:00:03.200');
    assert.deepEqual(transcript.segments[0].words, []);

    assert.equal(transcript.segments[1].start, '00:00:05.000');
  });

  it('should handle empty segments', () => {
    const transcript = normalizeTranscript('src_02', { segments: [] });
    assert.equal(transcript.speech_detected, false);
    assert.equal(transcript.segments.length, 0);
  });
});

describe('normalizeWhisperX', () => {
  it('should convert WhisperX response with word segments', () => {
    const raw: WhisperXRawResponse = {
      segments: [
        { text: ' Hello world', start: 1.5, end: 3.2, speaker: 'SPEAKER_01' },
      ],
      word_segments: [
        { word: 'Hello', start: 1.5, end: 2.0, score: 0.95 },
        { word: 'world', start: 2.1, end: 3.2, score: 0.90 },
      ],
      language: 'en',
    };

    const transcript = normalizeWhisperX(raw);
    assert.equal(transcript.speech_detected, true);
    assert.equal(transcript.segments.length, 1);
    assert.equal(transcript.segments[0].text, 'Hello world');
    assert.equal(transcript.segments[0].speaker, 'SPEAKER_01');
    assert.equal(transcript.segments[0].words.length, 2);
    assert.equal(transcript.segments[0].words[0].word, 'Hello');
    assert.equal(transcript.segments[0].words[0].start, '00:00:01.500');
  });

  it('should handle missing speaker as UNKNOWN', () => {
    const raw: WhisperXRawResponse = {
      segments: [{ text: ' Test', start: 0.0, end: 1.0 }],
      word_segments: [],
      language: 'en',
    };
    const transcript = normalizeWhisperX(raw);
    assert.equal(transcript.segments[0].speaker, 'UNKNOWN');
  });
});

describe('StubAdapter', () => {
  it('should return empty transcript', async () => {
    const stub = new StubAdapter();
    const result = await stub.transcribe('/tmp/fake.wav');
    assert.equal(result.speech_detected, false);
    assert.equal(result.segments.length, 0);
  });
});

describe('Integration: WhisperXAdapter', () => {
  const WHISPERX_ENDPOINT = 'http://localhost:9000';
  const audioPath = '/tmp/agent_renders/whisperx_test.wav';

  before(async () => {
    await access(TEST_VIDEO);
    await extractAudio(TEST_VIDEO, audioPath);
  });

  it('should transcribe audio via whisperx-asr and return Transcript', async () => {
    const adapter = new WhisperXAdapter(WHISPERX_ENDPOINT);
    const transcript = await adapter.transcribe(audioPath);

    assert.equal(transcript.language, 'en');
    assert.equal(transcript.speech_detected, true);
    assert.ok(transcript.segments.length > 0, 'Should have segments');

    const seg = transcript.segments[0];
    assert.ok(seg.text.length > 0, 'Segment text should be non-empty');
    assert.ok(seg.start.match(/^\d{2}:\d{2}:\d{2}\.\d{3}$/), `Bad start: ${seg.start}`);
    assert.ok(seg.end.match(/^\d{2}:\d{2}:\d{2}\.\d{3}$/), `Bad end: ${seg.end}`);
  });
});

describe('Integration: HttpSpeakrAdapter', () => {
  const SPEAKR_ENDPOINT = 'http://localhost:8899';
  const SPEAKR_TOKEN = 'bW6FjR5xCJEnbGExCGnz5lyOoOsE0QDQ3TC2i3yN9Bw';
  const audioPath = '/tmp/agent_renders/speakr_real_test.wav';

  before(async () => {
    await access(TEST_VIDEO);
    await extractAudio(TEST_VIDEO, audioPath);
  });

  it('should upload, poll, and retrieve a real transcript from Speakr', async () => {
    const adapter = new HttpSpeakrAdapter(SPEAKR_ENDPOINT, SPEAKR_TOKEN);
    const transcript = await adapter.transcribe(audioPath);

    assert.equal(transcript.speech_detected, true);
    assert.ok(transcript.segments.length > 0, `Expected segments, got ${transcript.segments.length}`);

    const seg = transcript.segments[0];
    assert.ok(typeof seg.speaker === 'string', 'Should have speaker');
    assert.ok(seg.text.length > 0, 'Text should be non-empty');
    assert.ok(seg.start.match(/^\d{2}:\d{2}:\d{2}\.\d{3}$/), 'Timestamps should be HH:MM:SS.mmm');
  });
});

describe('Integration: extractAudio', () => {
  const outputPath = '/tmp/agent_renders/test_extract_audio.wav';

  before(async () => {
    await access(TEST_VIDEO);
  });

  it('should extract 16kHz mono WAV from test video', async () => {
    await extractAudio(TEST_VIDEO, outputPath);
    await access(outputPath);
    const buf = await readFile(outputPath);
    assert.ok(buf.length > 44, 'WAV file should have data beyond header');
    assert.equal(buf.toString('ascii', 0, 4), 'RIFF');
    assert.equal(buf.readUInt32LE(24), 16000, 'Should be 16kHz');
    assert.equal(buf.readUInt16LE(22), 1, 'Should be mono');
  });
});

describe('Integration: CLIP embedFrame', () => {
  const framePath = '/tmp/agent_renders/clip_test_frame.jpg';

  before(async () => {
    await access(TEST_VIDEO);
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const exec = promisify(execFile);
    await exec('ffmpeg', ['-i', TEST_VIDEO, '-ss', '00:00:05', '-frames:v', '1', '-y', framePath]);
  });

  it('should produce a 512-dim Float32Array embedding', async () => {
    const embedding = await embedFrame(framePath);
    assert.ok(embedding instanceof Float32Array, 'Should be Float32Array');
    assert.equal(embedding.length, 512, 'CLIP ViT-B/32 produces 512-dim embeddings');
    const hasNonZero = embedding.some(v => v !== 0);
    assert.ok(hasNonZero, 'Embedding should have non-zero values');
    for (let i = 0; i < embedding.length; i++) {
      assert.ok(Number.isFinite(embedding[i]), `embedding[${i}] should be finite`);
    }
  });
});

describe('Integration: ingestFile', () => {
  let handle: ProjectHandle;
  let db: Database.Database;

  before(async () => {
    await access(TEST_VIDEO);
    handle = await createProject('ingest-test');
    db = handle.db;
  });

  after(async () => {
    closeProject(handle);
    await rm(handle.path, { recursive: true, force: true });
  });

  it('should ingest test_sample.mp4 with StubAdapter and skip_embeddings', async () => {
    const result = await ingestFile(handle.path, db, TEST_VIDEO, 'src_01', {
      scene_detection: DEFAULT_CONFIG.scene_detection,
      audio_peaks: DEFAULT_CONFIG.audio_peaks,
      max_frames: DEFAULT_CONFIG.max_frames,
      transcriber: new StubAdapter(),
      skip_embeddings: true,
    });

    assert.equal(result.source_id, 'src_01');
    assert.ok(result.hash.length > 0);
    assert.ok(result.scenes.length >= 1);
    assert.equal(result.transcript.speech_detected, false);
    assert.equal(result.embedding_count, 0);

    const source = getSource(db, 'src_01');
    assert.ok(source);
    assert.equal(source.filename, 'test_sample.mp4');
    assert.equal(source.file_hash, result.hash);

    const scenes = getScenesForSource(db, 'src_01');
    assert.equal(scenes.length, result.scenes.length);
    assert.equal(scenes[0].scene_id, 'src_01_scene_00');

    const transcriptPath = join(handle.path, 'sources', `media_${result.hash}`, 'transcript.json');
    const transcriptRaw = await readFile(transcriptPath, 'utf-8');
    const transcript = JSON.parse(transcriptRaw);
    assert.equal(transcript.source_id, 'src_01');
  });
});

describe('Integration: ingestFile with mock transcript', () => {
  let handle: ProjectHandle;
  let db: Database.Database;

  before(async () => {
    await access(TEST_VIDEO);
    handle = await createProject('ingest-transcript-test');
    db = handle.db;
  });

  after(async () => {
    closeProject(handle);
    await rm(handle.path, { recursive: true, force: true });
  });

  it('should write transcript segments to scene_transcripts table', async () => {
    const mockTranscriber: TranscribeAdapter = {
      async transcribe(_audioPath: string): Promise<Transcript> {
        return {
          source_id: '',
          language: 'en',
          speech_detected: true,
          segments: [
            { speaker: 'SPEAKER_01', start: '00:00:00.500', end: '00:00:02.000', text: 'First sentence', words: [] },
            { speaker: 'SPEAKER_01', start: '00:00:03.000', end: '00:00:05.500', text: 'Second sentence', words: [] },
            { speaker: 'SPEAKER_02', start: '00:00:08.000', end: '00:00:10.000', text: 'Third sentence', words: [] },
          ],
        };
      },
    };

    const result = await ingestFile(handle.path, db, TEST_VIDEO, 'src_01', {
      scene_detection: DEFAULT_CONFIG.scene_detection,
      audio_peaks: DEFAULT_CONFIG.audio_peaks,
      max_frames: DEFAULT_CONFIG.max_frames,
      transcriber: mockTranscriber,
      skip_embeddings: true,
    });

    assert.equal(result.transcript.speech_detected, true);
    assert.equal(result.transcript.segments.length, 3);

    const firstSceneId = `src_01_scene_${String(result.scenes[0].index).padStart(2, '0')}`;
    const transcriptRows = getTranscriptForScene(db, firstSceneId);
    assert.ok(transcriptRows.length > 0, `Expected transcript rows for ${firstSceneId}`);
    assert.equal(transcriptRows[0].speaker, 'SPEAKER_01');

    const transcriptPath = join(handle.path, 'sources', `media_${result.hash}`, 'transcript.json');
    const transcriptRaw = await readFile(transcriptPath, 'utf-8');
    const transcript = JSON.parse(transcriptRaw);
    assert.equal(transcript.speech_detected, true);
    assert.equal(transcript.segments.length, 3);
  });
});

describe('Integration: ingestFiles', () => {
  let handle: ProjectHandle;
  let db: Database.Database;

  before(async () => {
    await access(TEST_VIDEO);
    handle = await createProject('ingest-multi-test');
    db = handle.db;
  });

  after(async () => {
    closeProject(handle);
    await rm(handle.path, { recursive: true, force: true });
  });

  it('should ingest 1 file via ingestFiles and verify catalog', async () => {
    const results = await ingestFiles(handle.path, db, [TEST_VIDEO], {
      scene_detection: DEFAULT_CONFIG.scene_detection,
      audio_peaks: DEFAULT_CONFIG.audio_peaks,
      max_frames: DEFAULT_CONFIG.max_frames,
      transcriber: new StubAdapter(),
      skip_embeddings: true,
    });

    assert.equal(results.length, 1);
    assert.equal(results[0].source_id, 'src_01');

    const sources = getAllSources(db);
    assert.equal(sources.length, 1);

    const scenes = getScenesForSource(db, 'src_01');
    assert.ok(scenes.length >= 1);
  });
});

describe('Integration: ingestFile with WhisperX', () => {
  const WHISPERX_ENDPOINT = 'http://localhost:9000';
  let handle: ProjectHandle;
  let db: Database.Database;

  before(async () => {
    await access(TEST_VIDEO);
    handle = await createProject('ingest-whisperx');
    db = handle.db;
  });

  after(async () => {
    closeProject(handle);
    await rm(handle.path, { recursive: true, force: true });
  });

  it('should ingest with WhisperX and populate scene_transcripts', async () => {
    const result = await ingestFile(handle.path, db, TEST_VIDEO, 'src_01', {
      scene_detection: DEFAULT_CONFIG.scene_detection,
      audio_peaks: DEFAULT_CONFIG.audio_peaks,
      max_frames: DEFAULT_CONFIG.max_frames,
      transcriber: new WhisperXAdapter(WHISPERX_ENDPOINT),
      skip_embeddings: true,
    });

    assert.equal(result.transcript.speech_detected, true);
    assert.ok(result.transcript.segments.length > 0);

    for (const seg of result.transcript.segments) {
      assert.ok(seg.start.match(/^\d{2}:\d{2}:\d{2}\.\d{3}$/), `Bad timestamp: ${seg.start}`);
      assert.ok(seg.text.length > 0);
    }

    const scenes = getScenesForSource(db, 'src_01');
    let totalTranscriptRows = 0;
    for (const scene of scenes) {
      totalTranscriptRows += getTranscriptForScene(db, scene.scene_id).length;
    }
    assert.ok(totalTranscriptRows > 0, `Expected transcript rows, got ${totalTranscriptRows}`);
  });
});

describe('Integration: ingestFile with real Speakr', () => {
  const SPEAKR_ENDPOINT = 'http://localhost:8899';
  const SPEAKR_TOKEN = 'bW6FjR5xCJEnbGExCGnz5lyOoOsE0QDQ3TC2i3yN9Bw';
  let handle: ProjectHandle;
  let db: Database.Database;

  before(async () => {
    await access(TEST_VIDEO);
    handle = await createProject('ingest-real-speakr');
    db = handle.db;
  });

  after(async () => {
    closeProject(handle);
    await rm(handle.path, { recursive: true, force: true });
  });

  it('should ingest with Speakr and populate scene_transcripts', async () => {
    const result = await ingestFile(handle.path, db, TEST_VIDEO, 'src_01', {
      scene_detection: DEFAULT_CONFIG.scene_detection,
      audio_peaks: DEFAULT_CONFIG.audio_peaks,
      max_frames: DEFAULT_CONFIG.max_frames,
      transcriber: new HttpSpeakrAdapter(SPEAKR_ENDPOINT, SPEAKR_TOKEN),
      skip_embeddings: true,
    });

    assert.equal(result.transcript.speech_detected, true);
    assert.ok(result.transcript.segments.length > 0);

    const scenes = getScenesForSource(db, 'src_01');
    let totalTranscriptRows = 0;
    for (const scene of scenes) {
      totalTranscriptRows += getTranscriptForScene(db, scene.scene_id).length;
    }
    assert.ok(totalTranscriptRows > 0, `Expected transcript rows, got ${totalTranscriptRows}`);
  });
});
