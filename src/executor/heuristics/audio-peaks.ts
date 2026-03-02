import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AudioPeak, AgentConfig } from '../../common/types.js';
import { secondsToTimestamp } from '../../common/time.js';

const SAMPLE_RATE = 8000; // Matches the -ar flag in ffmpeg extraction

/**
 * Extract raw PCM float32 mono audio from a video file via ffmpeg pipe.
 */
function extractPCM(videoPath: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const proc = spawn('ffmpeg', [
      '-i', videoPath,
      '-vn',
      '-ac', '1',
      '-ar', String(SAMPLE_RATE),
      '-f', 'f32le',
      'pipe:1',
    ], { stdio: ['ignore', 'pipe', 'ignore'] });

    proc.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    proc.stdout.on('end', () => resolve(Buffer.concat(chunks)));
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code !== 0) reject(new Error(`ffmpeg PCM extraction exited with code ${code}`));
    });
  });
}

/**
 * Dual-window sliding analysis over PCM float32 samples.
 *
 * Sustained window: detects crowd noise, music swells, engine roar.
 * Transient window: detects sharp impacts (claps, snaps, clapboards).
 *
 * Peaks within `dedup_interval` seconds are collapsed to a single entry.
 */
function analyzeAmplitude(
  samples: Float32Array,
  config: AgentConfig['audio_peaks'],
): AudioPeak[] {
  const peaks: Array<{ sample: number; type: 'transient' | 'sustained'; amplitude: number }> = [];

  // Sliding window for sustained energy
  for (let i = 0; i <= samples.length - config.sustained_window; i += Math.floor(config.sustained_window / 2)) {
    let sum = 0;
    for (let j = i; j < i + config.sustained_window; j++) {
      sum += Math.abs(samples[j]);
    }
    const avg = sum / config.sustained_window;
    if (avg >= config.sustained_threshold) {
      peaks.push({ sample: i + Math.floor(config.sustained_window / 2), type: 'sustained', amplitude: avg });
    }
  }

  // Sliding window for transient peaks
  for (let i = 0; i <= samples.length - config.transient_window; i += Math.floor(config.transient_window / 2)) {
    let maxAmp = 0;
    for (let j = i; j < i + config.transient_window; j++) {
      const abs = Math.abs(samples[j]);
      if (abs > maxAmp) maxAmp = abs;
    }
    if (maxAmp >= config.transient_threshold) {
      peaks.push({ sample: i + Math.floor(config.transient_window / 2), type: 'transient', amplitude: maxAmp });
    }
  }

  // Sort by sample position
  peaks.sort((a, b) => a.sample - b.sample);

  // Dedup within interval
  const dedupSamples = Math.floor(config.dedup_interval * SAMPLE_RATE);
  const deduped: typeof peaks = [];
  for (const peak of peaks) {
    if (deduped.length === 0 || peak.sample - deduped[deduped.length - 1].sample >= dedupSamples) {
      deduped.push(peak);
    } else {
      // Keep the one with higher amplitude
      const prev = deduped[deduped.length - 1];
      if (peak.amplitude > prev.amplitude) {
        deduped[deduped.length - 1] = peak;
      }
    }
  }

  return deduped.map((p) => ({
    timestamp: secondsToTimestamp(p.sample / SAMPLE_RATE),
    type: p.type,
    amplitude: Math.round(p.amplitude * 10000) / 10000,
  }));
}

/**
 * Run audio peak detection on a video file and write audio_peaks.json to the workspace.
 */
export async function detectAudioPeaks(
  videoPath: string,
  workspacePath: string,
  config: AgentConfig['audio_peaks'],
): Promise<AudioPeak[]> {
  process.stderr.write('Extracting audio PCM...\n');
  const pcmBuffer = await extractPCM(videoPath);

  const samples = new Float32Array(
    pcmBuffer.buffer,
    pcmBuffer.byteOffset,
    pcmBuffer.byteLength / 4,
  );

  process.stderr.write(`Analyzing ${samples.length} samples (${(samples.length / SAMPLE_RATE).toFixed(1)}s)...\n`);
  const peaks = analyzeAmplitude(samples, config);

  process.stderr.write(`Found ${peaks.length} audio peaks\n`);

  await writeFile(
    join(workspacePath, 'audio_peaks.json'),
    JSON.stringify(peaks, null, 2),
  );

  return peaks;
}
