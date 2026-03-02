import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import type { SceneBoundary, AgentConfig } from '../../common/types.js';

// scenecut's ESM bundle is broken (fluent-ffmpeg compat issue), so load via CJS
const require = createRequire(import.meta.url);
const { detectSceneChanges } = require('@doedja/scenecut') as {
  detectSceneChanges: (
    videoPath: string,
    options?: {
      sensitivity?: 'low' | 'medium' | 'high';
      onProgress?: (p: { percent: number; scenesDetected: number }) => void;
    },
  ) => Promise<{
    scenes: Array<{
      frameNumber: number;
      timestamp: number;
      timecode: string;
      confidence: number;
      duration: number;
      frameCount: number;
    }>;
    metadata: {
      totalFrames: number;
      duration: number;
      fps: number;
      resolution: { width: number; height: number };
      codec?: string;
    };
  }>;
};
import { secondsToTimestamp } from '../../common/time.js';

/**
 * Map numeric sensitivity (0.0–1.0) to scenecut's preset levels.
 * ≤0.3 → low, ≤0.6 → medium, >0.6 → high
 */
function sensitivityLevel(value: number): 'low' | 'medium' | 'high' {
  if (value <= 0.3) return 'low';
  if (value <= 0.6) return 'medium';
  return 'high';
}

/**
 * Enforce minimum scene duration by merging short scenes into their predecessor.
 */
function applyMinDuration(
  scenes: SceneBoundary[],
  minDuration: number,
): SceneBoundary[] {
  if (scenes.length === 0) return scenes;

  const merged: SceneBoundary[] = [];
  let current: SceneBoundary | null = null;

  for (let i = 0; i < scenes.length; i++) {
    if (!current) {
      current = { ...scenes[i], index: merged.length };
    } else {
      if (current.duration_seconds < minDuration) {
        // Extend current to absorb scenes[i]
        current.end = scenes[i].end;
        current.duration_seconds += scenes[i].duration_seconds;
        current.midframe_timestamp = secondsToTimestamp(
          (timestampToSec(current.start) + timestampToSec(current.end)) / 2,
        );
      } else {
        merged.push(current);
        current = { ...scenes[i], index: merged.length };
      }
    }
  }

  if (current) {
    if (current.duration_seconds < minDuration && merged.length > 0) {
      // If the last scene is too short, merge it into the previous one
      const prev = merged[merged.length - 1];
      prev.end = current.end;
      prev.duration_seconds += current.duration_seconds;
      prev.midframe_timestamp = secondsToTimestamp(
        (timestampToSec(prev.start) + timestampToSec(prev.end)) / 2,
      );
    } else {
      merged.push(current);
    }
  }

  return merged;
}

function timestampToSec(ts: string): number {
  const parts = ts.split(':');
  return (
    parseInt(parts[0], 10) * 3600 +
    parseInt(parts[1], 10) * 60 +
    parseFloat(parts[2])
  );
}

export interface SceneDetectResult {
  scenes: SceneBoundary[];
  metadata: {
    totalFrames: number;
    duration: number;
    fps: number;
    resolution: { width: number; height: number };
    codec?: string;
  };
}

/**
 * Run scene detection on a video file and write scenes.json to the workspace.
 */
export async function detectScenes(
  videoPath: string,
  workspacePath: string,
  config: AgentConfig['scene_detection'],
): Promise<SceneDetectResult> {
  const level = sensitivityLevel(config.sensitivity);

  const result = await detectSceneChanges(videoPath, {
    sensitivity: level,
    onProgress: (p) => {
      if (p.percent % 10 === 0) {
        process.stderr.write(
          `\rScene detection: ${p.percent}% (${p.scenesDetected} scenes)`,
        );
      }
    },
  });

  process.stderr.write('\n');

  // Convert scenecut output to our SceneBoundary format.
  // Each scene in the result is a scene *start*. We derive end times from the
  // next scene's start (or video duration for the last scene).
  const rawScenes: SceneBoundary[] = result.scenes.map((s, i) => {
    const nextStart =
      i + 1 < result.scenes.length
        ? result.scenes[i + 1].timestamp
        : result.metadata.duration;
    const duration = nextStart - s.timestamp;
    const midpoint = s.timestamp + duration / 2;

    return {
      index: i,
      start: secondsToTimestamp(s.timestamp),
      end: secondsToTimestamp(nextStart),
      duration_seconds: duration,
      midframe_timestamp: secondsToTimestamp(midpoint),
    };
  });

  // Apply minimum scene duration
  const scenes = applyMinDuration(rawScenes, config.min_scene_duration);

  // Write to workspace
  await writeFile(
    join(workspacePath, 'scenes.json'),
    JSON.stringify(scenes, null, 2),
  );

  return {
    scenes,
    metadata: {
      totalFrames: result.metadata.totalFrames,
      duration: result.metadata.duration,
      fps: result.metadata.fps,
      resolution: result.metadata.resolution,
      codec: result.metadata.codec,
    },
  };
}
