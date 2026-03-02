export {
  extractAudio,
  normalizeTranscript,
  normalizeSpeakr,
  normalizeWhisperX,
  WhisperXAdapter,
  HttpSpeakrAdapter,
  StubSpeakrAdapter,
  StubAdapter,
} from './speakr.js';
export type {
  TranscribeAdapter,
  SpeakrRawResponse,
  SpeakrSegment,
  WhisperXRawResponse,
  WhisperXSegment,
  WhisperXWord,
} from './speakr.js';
export { embedFrame, embedScenes } from './clip-embed.js';
export { ingestFile, ingestFiles } from './pipeline.js';
export type { IngestConfig, IngestResult } from './pipeline.js';
