import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { SceneBoundary, FrameInfo } from '../../common/types.js';
import { secondsToTimestamp, timestampToSeconds } from '../../common/time.js';

/**
 * Determine which timestamps to extract frames at, based on scene boundaries.
 *
 * - One frame at each scene midpoint.
 * - For scenes >10s, one frame every 5s within the segment instead.
 * - Hard cap: maxFrames total.
 */
export function planFrameTimestamps(
  scenes: SceneBoundary[],
  maxFrames: number,
): Array<{ timestamp: string; sceneIndex: number }> {
  const planned: Array<{ timestamp: string; sceneIndex: number }> = [];

  for (const scene of scenes) {
    if (scene.duration_seconds > 10) {
      const start = timestampToSeconds(scene.start);
      const end = timestampToSeconds(scene.end);
      for (let t = start + 2.5; t < end; t += 5) {
        planned.push({
          timestamp: secondsToTimestamp(t),
          sceneIndex: scene.index,
        });
      }
    } else {
      planned.push({
        timestamp: scene.midframe_timestamp,
        sceneIndex: scene.index,
      });
    }
  }

  // Enforce hard cap — evenly sample if over limit
  if (planned.length > maxFrames) {
    const step = planned.length / maxFrames;
    const sampled: typeof planned = [];
    for (let i = 0; i < maxFrames; i++) {
      sampled.push(planned[Math.floor(i * step)]);
    }
    return sampled;
  }

  return planned;
}

/**
 * Extract a single frame from a video at a specific timestamp using ffmpeg.
 */
function extractFrame(
  videoPath: string,
  timestamp: string,
  outputPath: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn('ffmpeg', [
      '-ss', timestamp,
      '-i', videoPath,
      '-frames:v', '1',
      '-q:v', '3',
      '-y',
      outputPath,
    ], { stdio: ['ignore', 'ignore', 'ignore'] });

    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code !== 0) reject(new Error(`ffmpeg frame extract failed at ${timestamp}`));
      else resolve();
    });
  });
}

/**
 * Extract all planned frames from a video and save them as JPEG files.
 * Returns FrameInfo[] with grid positions and metadata.
 */
export async function extractFrames(
  videoPath: string,
  workspacePath: string,
  scenes: SceneBoundary[],
  maxFrames: number,
): Promise<FrameInfo[]> {
  const framesDir = join(workspacePath, 'frames');
  await mkdir(framesDir, { recursive: true });

  const planned = planFrameTimestamps(scenes, maxFrames);
  const frames: FrameInfo[] = [];

  process.stderr.write(`Extracting ${planned.length} frames...\n`);

  for (let i = 0; i < planned.length; i++) {
    const { timestamp, sceneIndex } = planned[i];
    const outputPath = join(framesDir, `frame_${String(i).padStart(4, '0')}.jpg`);
    await extractFrame(videoPath, timestamp, outputPath);

    frames.push({
      grid_position: i,
      timestamp,
      scene_index: sceneIndex,
    });
  }

  process.stderr.write(`Extracted ${frames.length} frames\n`);
  return frames;
}
