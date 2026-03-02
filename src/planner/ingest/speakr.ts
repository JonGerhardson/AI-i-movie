import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import type { Transcript, TranscriptSegment, TranscriptWord } from '../../common/types.js';
import { secondsToTimestamp } from '../../common/time.js';

const execFileAsync = promisify(execFile);

// ─── Speakr Raw Response (from /api/v1/recordings) ─────────────

export interface SpeakrSegment {
  speaker: string;
  sentence: string;
  start_time: number;
  end_time: number;
}

export interface SpeakrRawResponse {
  segments: SpeakrSegment[];
}

// ─── WhisperX ASR Raw Response (from /asr) ──────────────────────

export interface WhisperXWord {
  word: string;
  start: number;
  end: number;
  score?: number;
}

export interface WhisperXSegment {
  text: string;
  start: number;
  end: number;
  speaker?: string;
}

export interface WhisperXRawResponse {
  segments: WhisperXSegment[];
  word_segments: WhisperXWord[];
  language: string;
}

// ─── Adapter Interface ──────────────────────────────────────────

export interface TranscribeAdapter {
  transcribe(audioPath: string): Promise<Transcript>;
}

// ─── WhisperX ASR Direct Adapter ────────────────────────────────

export class WhisperXAdapter implements TranscribeAdapter {
  constructor(private endpoint: string) {}

  async transcribe(audioPath: string): Promise<Transcript> {
    const audioData = await readFile(audioPath);
    const form = new FormData();
    form.append('audio_file', new Blob([audioData]), basename(audioPath));

    const url = `${this.endpoint}/asr?word_timestamps=true&output=json&language=en`;
    const res = await fetch(url, { method: 'POST', body: form });
    if (!res.ok) throw new Error(`WhisperX ASR failed: ${res.status}`);
    const raw = (await res.json()) as WhisperXRawResponse;

    return normalizeWhisperX(raw);
  }
}

// ─── Speakr HTTP Adapter (upload → poll → fetch) ────────────────

export class HttpSpeakrAdapter implements TranscribeAdapter {
  constructor(
    private endpoint: string,
    private token: string,
  ) {}

  async transcribe(audioPath: string): Promise<Transcript> {
    const audioData = await readFile(audioPath);
    const form = new FormData();
    form.append('file', new Blob([audioData]), basename(audioPath));
    form.append('language', 'en');

    // Upload
    const uploadRes = await fetch(`${this.endpoint}/api/v1/recordings/upload`, {
      method: 'POST',
      headers: { 'X-API-Token': this.token },
      body: form,
    });
    if (!uploadRes.ok) throw new Error(`Speakr upload failed: ${uploadRes.status}`);
    const { id } = (await uploadRes.json()) as { id: string };

    // Poll until terminal. FAILED is accepted because Speakr may mark a
    // recording FAILED when post-transcription steps (e.g. summary) fail
    // even though the transcript itself is available.
    let status = 'PROCESSING';
    while (status !== 'COMPLETED' && status !== 'FAILED') {
      await new Promise(r => setTimeout(r, 2000));
      const statusRes = await fetch(`${this.endpoint}/api/v1/recordings/${id}/status`, {
        headers: { 'X-API-Token': this.token },
      });
      if (!statusRes.ok) throw new Error(`Speakr status check failed: ${statusRes.status}`);
      const body = (await statusRes.json()) as { status: string };
      status = body.status;
      if (status === 'ERROR') {
        throw new Error(`Speakr transcription failed with status: ${status}`);
      }
    }

    // Fetch transcript
    const transcriptRes = await fetch(
      `${this.endpoint}/api/v1/recordings/${id}/transcript?format=json`,
      { headers: { 'X-API-Token': this.token } },
    );
    if (!transcriptRes.ok) throw new Error(`Speakr transcript fetch failed: ${transcriptRes.status}`);
    const raw = (await transcriptRes.json()) as SpeakrRawResponse;

    return normalizeSpeakr(raw);
  }
}

// ─── Stub Adapter ───────────────────────────────────────────────

export class StubAdapter implements TranscribeAdapter {
  async transcribe(_audioPath: string): Promise<Transcript> {
    return { source_id: '', language: 'en', speech_detected: false, segments: [] };
  }
}

/** @deprecated Use StubAdapter */
export class StubSpeakrAdapter implements TranscribeAdapter {
  async transcribe(_audioPath: string): Promise<Transcript> {
    return { source_id: '', language: 'en', speech_detected: false, segments: [] };
  }
}

// ─── Audio Extraction ───────────────────────────────────────────

export async function extractAudio(videoPath: string, outputPath: string): Promise<void> {
  await execFileAsync('ffmpeg', [
    '-i', videoPath,
    '-vn',
    '-acodec', 'pcm_s16le',
    '-ar', '16000',
    '-ac', '1',
    '-y',
    outputPath,
  ]);
}

// ─── Normalization ──────────────────────────────────────────────

export function normalizeSpeakr(raw: SpeakrRawResponse): Transcript {
  const segments: TranscriptSegment[] = raw.segments.map(seg => ({
    speaker: seg.speaker,
    start: secondsToTimestamp(seg.start_time),
    end: secondsToTimestamp(seg.end_time),
    text: seg.sentence,
    words: [],
  }));

  return {
    source_id: '',
    language: 'en',
    speech_detected: segments.length > 0,
    segments,
  };
}

export function normalizeWhisperX(raw: WhisperXRawResponse): Transcript {
  // Build word lookup by time range for matching words to segments
  const allWords: TranscriptWord[] = raw.word_segments.map(w => ({
    word: w.word,
    start: secondsToTimestamp(w.start),
    end: secondsToTimestamp(w.end),
  }));

  const segments: TranscriptSegment[] = raw.segments.map(seg => {
    // Find words that fall within this segment's time range
    const segWords = raw.word_segments
      .filter(w => w.start >= seg.start && w.end <= seg.end)
      .map(w => ({
        word: w.word,
        start: secondsToTimestamp(w.start),
        end: secondsToTimestamp(w.end),
      }));

    return {
      speaker: seg.speaker ?? 'UNKNOWN',
      start: secondsToTimestamp(seg.start),
      end: secondsToTimestamp(seg.end),
      text: seg.text.trim(),
      words: segWords,
    };
  });

  return {
    source_id: '',
    language: raw.language || 'en',
    speech_detected: segments.length > 0,
    segments,
  };
}

/** @deprecated Use normalizeSpeakr or normalizeWhisperX */
export function normalizeTranscript(sourceId: string, raw: SpeakrRawResponse): Transcript {
  const result = normalizeSpeakr(raw);
  result.source_id = sourceId;
  return result;
}
