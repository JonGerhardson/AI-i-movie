import { spawn } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join, basename } from 'node:path';
import type {
  SceneBoundary,
  AudioPeak,
  FrameInfo,
  TimelineManifest,
} from '../../common/types.js';
import { secondsToTimestamp } from '../../common/time.js';

interface ProbeResult {
  resolution: string;
  duration: string;
  codec: string;
  fps: number;
}

/**
 * Probe a media file with ffprobe to get resolution, duration, codec, and fps.
 */
export function probeMedia(videoPath: string): Promise<ProbeResult> {
  return new Promise((resolve, reject) => {
    const proc = spawn('ffprobe', [
      '-v', 'quiet',
      '-print_format', 'json',
      '-show_streams',
      '-show_format',
      videoPath,
    ], { stdio: ['ignore', 'pipe', 'ignore'] });

    let data = '';
    proc.stdout.on('data', (chunk: Buffer) => { data += chunk.toString(); });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`ffprobe failed with code ${code}`));
        return;
      }
      try {
        const info = JSON.parse(data);
        const videoStream = info.streams?.find(
          (s: { codec_type: string }) => s.codec_type === 'video',
        );

        if (!videoStream) {
          reject(new Error('No video stream found'));
          return;
        }

        const duration = parseFloat(info.format?.duration ?? '0');
        const [numStr, denStr] = (videoStream.r_frame_rate ?? '30/1').split('/');
        const fps = parseInt(numStr, 10) / parseInt(denStr, 10);

        resolve({
          resolution: `${videoStream.width}x${videoStream.height}`,
          duration: secondsToTimestamp(duration),
          codec: videoStream.codec_name ?? 'unknown',
          fps: Math.round(fps * 100) / 100,
        });
      } catch (e) {
        reject(e);
      }
    });
  });
}

/**
 * Build the timeline manifest from heuristic results and probe data.
 */
export async function buildManifest(
  videoPath: string,
  workspacePath: string,
  scenes: SceneBoundary[],
  audioPeaks: AudioPeak[],
  frames: FrameInfo[],
): Promise<TimelineManifest> {
  const probe = await probeMedia(videoPath);

  const manifest: TimelineManifest = {
    media: basename(videoPath),
    resolution: probe.resolution,
    duration: probe.duration,
    codec: probe.codec,
    fps: probe.fps,
    scenes: scenes.map((s) => ({
      index: s.index,
      start: s.start,
      end: s.end,
      midframe_grid_pos: frames.findIndex((f) => f.scene_index === s.index),
    })),
    audio_peaks: audioPeaks,
    frames_provided: frames,
  };

  await writeFile(
    join(workspacePath, 'manifest.json'),
    JSON.stringify(manifest, null, 2),
  );

  return manifest;
}
