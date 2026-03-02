import { stat } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import type { SanityCheckResult } from '../../common/types.js';

/**
 * Run all post-execution sanity checks on a rendered output file.
 */
export async function runSanityChecks(
  outputPath: string,
  expectedDuration?: number,
  complexFiltergraph = false,
): Promise<SanityCheckResult[]> {
  const results: SanityCheckResult[] = [];

  // 1. File existence and size
  results.push(await checkFileSize(outputPath));

  // 2. Stream validation
  results.push(await checkStreams(outputPath));

  // 3. Duration deviation (if expected duration provided)
  if (expectedDuration != null) {
    results.push(await checkDuration(outputPath, expectedDuration));
  }

  // 4. Black frame detection (conditional)
  if (complexFiltergraph) {
    results.push(await checkBlackFrames(outputPath));
  }

  return results;
}

async function checkFileSize(path: string): Promise<SanityCheckResult> {
  try {
    const s = await stat(path);
    if (s.size < 1024) {
      return { check: 'file_size', passed: false, message: `File is only ${s.size} bytes (< 1KB)` };
    }
    return { check: 'file_size', passed: true, message: `File size: ${(s.size / 1024 / 1024).toFixed(1)} MB` };
  } catch {
    return { check: 'file_size', passed: false, message: 'Output file does not exist' };
  }
}

function checkStreams(path: string): Promise<SanityCheckResult> {
  return new Promise((resolve) => {
    const proc = spawn('ffprobe', [
      '-v', 'error',
      '-show_entries', 'stream=codec_type',
      '-of', 'json',
      path,
    ], { stdio: ['ignore', 'pipe', 'ignore'] });

    let data = '';
    proc.stdout.on('data', (chunk: Buffer) => { data += chunk.toString(); });

    proc.on('close', (code) => {
      if (code !== 0) {
        resolve({ check: 'streams', passed: false, message: 'ffprobe failed to read output file' });
        return;
      }
      try {
        const info = JSON.parse(data);
        const hasVideo = info.streams?.some(
          (s: { codec_type: string }) => s.codec_type === 'video',
        );
        if (!hasVideo) {
          resolve({ check: 'streams', passed: false, message: 'No video stream in output' });
        } else {
          resolve({ check: 'streams', passed: true, message: 'Video stream present' });
        }
      } catch {
        resolve({ check: 'streams', passed: false, message: 'Failed to parse ffprobe output' });
      }
    });
  });
}

function checkDuration(path: string, expected: number): Promise<SanityCheckResult> {
  return new Promise((resolve) => {
    const proc = spawn('ffprobe', [
      '-v', 'quiet',
      '-show_entries', 'format=duration',
      '-of', 'csv=p=0',
      path,
    ], { stdio: ['ignore', 'pipe', 'ignore'] });

    let data = '';
    proc.stdout.on('data', (chunk: Buffer) => { data += chunk.toString(); });

    proc.on('close', () => {
      const actual = parseFloat(data.trim());
      if (isNaN(actual)) {
        resolve({ check: 'duration', passed: false, message: 'Could not determine output duration' });
        return;
      }
      const deviation = Math.abs(actual - expected) / expected;
      if (deviation > 0.20) {
        resolve({
          check: 'duration',
          passed: false,
          message: `Duration deviation ${(deviation * 100).toFixed(0)}% (expected ${expected.toFixed(1)}s, got ${actual.toFixed(1)}s)`,
        });
      } else {
        resolve({
          check: 'duration',
          passed: true,
          message: `Duration ${actual.toFixed(1)}s (${(deviation * 100).toFixed(0)}% deviation from expected ${expected.toFixed(1)}s)`,
        });
      }
    });
  });
}

function checkBlackFrames(path: string): Promise<SanityCheckResult> {
  return new Promise((resolve) => {
    const proc = spawn('ffmpeg', [
      '-i', path,
      '-vf', 'blackdetect=d=2:pix_th=0.1',
      '-f', 'null',
      '-',
    ], { stdio: ['ignore', 'ignore', 'pipe'] });

    let stderr = '';
    proc.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });

    proc.on('close', () => {
      // Parse black_duration from stderr
      const matches = [...stderr.matchAll(/black_duration:([\d.]+)/g)];
      const totalBlack = matches.reduce((sum, m) => sum + parseFloat(m[1]), 0);

      // Get total duration from the same stderr output
      const durMatch = stderr.match(/Duration:\s*([\d:.]+)/);
      if (!durMatch) {
        resolve({ check: 'black_frames', passed: true, message: 'Could not determine duration for black frame check (passing)' });
        return;
      }

      const parts = durMatch[1].split(':');
      const totalDur = parseInt(parts[0], 10) * 3600 + parseInt(parts[1], 10) * 60 + parseFloat(parts[2]);

      if (totalDur > 0 && totalBlack / totalDur > 0.5) {
        resolve({
          check: 'black_frames',
          passed: false,
          message: `${(totalBlack / totalDur * 100).toFixed(0)}% of output is black frames (${totalBlack.toFixed(1)}s / ${totalDur.toFixed(1)}s)`,
        });
      } else {
        resolve({
          check: 'black_frames',
          passed: true,
          message: `Black frames: ${totalBlack.toFixed(1)}s / ${totalDur.toFixed(1)}s`,
        });
      }
    });
  });
}
