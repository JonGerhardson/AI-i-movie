import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join, basename, extname } from 'node:path';
import type { StructuredTimeline } from '../../common/types.js';
import { timestampToSeconds } from '../../common/time.js';

const OUTPUT_DIR = '/tmp/agent_renders';

/** Map preset names to ffmpeg encoding args. */
const PRESETS: Record<string, string[]> = {
  h264_high: ['-c:v', 'libx264', '-preset', 'slow', '-crf', '18', '-c:a', 'aac', '-b:a', '192k'],
  h264_fast: ['-c:v', 'libx264', '-preset', 'fast', '-crf', '22', '-c:a', 'aac', '-b:a', '128k'],
  h265_high: ['-c:v', 'libx265', '-preset', 'slow', '-crf', '22', '-c:a', 'aac', '-b:a', '192k'],
  prores: ['-c:v', 'prores_ks', '-profile:v', '3', '-c:a', 'pcm_s16le'],
  copy: ['-c', 'copy'],
};

interface FiltergraphResult {
  filtergraph: string;
  mapArgs: string[];
}

/**
 * Build ffmpeg arguments from a StructuredTimeline.
 *
 * Handles:
 * - Single or multi-segment trim + concat
 * - xfade transitions between segments
 * - Basic video filters (vignette, etc.)
 */
export function buildFfmpegArgs(
  timeline: StructuredTimeline,
  outputPath: string,
): string[] {
  const segments = timeline.timeline;
  const args: string[] = [];

  if (segments.length === 1) {
    // Single segment — simple trim
    const seg = segments[0];
    args.push('-i', seg.file);
    args.push('-ss', seg.start, '-to', seg.end);

    // Apply filters and normalization
    const vfParts = buildVideoFilters(timeline.filters);
    vfParts.push('scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1');
    args.push('-vf', vfParts.join(','));
    // Normalize audio
    args.push('-af', 'aformat=sample_rates=48000:channel_layouts=stereo');
  } else {
    // Multi-segment: use filter_complex for concat/xfade
    const hasTransitions = segments.some((s) => s.transition);

    for (const seg of segments) {
      args.push('-i', seg.file);
    }

    const result = hasTransitions
      ? buildXfadeFiltergraph(segments, timeline.filters)
      : buildConcatFiltergraph(segments, timeline.filters);

    args.push('-filter_complex', result.filtergraph);
    args.push(...result.mapArgs);
  }

  // Encoding preset
  const preset = timeline.output_preset ?? 'h264_high';
  const presetArgs = PRESETS[preset] ?? PRESETS['h264_high'];
  args.push(...presetArgs);

  args.push('-y', outputPath);
  return args;
}

function buildVideoFilters(
  filters?: Record<string, boolean | string | number>,
): string[] {
  if (!filters) return [];
  const parts: string[] = [];
  for (const [name, value] of Object.entries(filters)) {
    if (value === true) {
      parts.push(name);
    } else if (value !== false) {
      parts.push(`${name}=${value}`);
    }
  }
  return parts;
}

/**
 * Build a simple concat filtergraph (no transitions).
 */
function buildConcatFiltergraph(
  segments: StructuredTimeline['timeline'],
  filters?: Record<string, boolean | string | number>,
): FiltergraphResult {
  const parts: string[] = [];

  // Trim each input (trim filter needs seconds, not HH:MM:SS)
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const startSec = timestampToSeconds(seg.start);
    const endSec = timestampToSeconds(seg.end);
    const vol = seg.volume !== undefined ? `,volume=${seg.volume}` : '';
    parts.push(`[${i}:v]trim=start=${startSec}:end=${endSec},setpts=PTS-STARTPTS,scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1[v${i}]`);
    parts.push(`[${i}:a]atrim=start=${startSec}:end=${endSec},asetpts=PTS-STARTPTS,aformat=sample_rates=48000:channel_layouts=stereo${vol}[a${i}]`);
  }

  // Concat — each segment contributes one video + one audio stream, interleaved
  const concatInputs = segments.map((_, i) => `[v${i}][a${i}]`).join('');
  parts.push(`${concatInputs}concat=n=${segments.length}:v=1:a=1[vout][aout]`);

  // Apply video filters on output
  const vf = buildVideoFilters(filters);
  if (vf.length > 0) {
    parts.push(`[vout]${vf.join(',')}[vfinal]`);
    return {
      filtergraph: parts.join(';'),
      mapArgs: ['-map', '[vfinal]', '-map', '[aout]'],
    };
  }

  return {
    filtergraph: parts.join(';'),
    mapArgs: ['-map', '[vout]', '-map', '[aout]'],
  };
}

/**
 * Build an xfade filtergraph for transitions between segments.
 */
function buildXfadeFiltergraph(
  segments: StructuredTimeline['timeline'],
  filters?: Record<string, boolean | string | number>,
): FiltergraphResult {
  const parts: string[] = [];

  // Trim each input (trim filter needs seconds, not HH:MM:SS)
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const startSec = timestampToSeconds(seg.start);
    const endSec = timestampToSeconds(seg.end);
    const vol = seg.volume !== undefined ? `,volume=${seg.volume}` : '';
    parts.push(`[${i}:v]trim=start=${startSec}:end=${endSec},setpts=PTS-STARTPTS,scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1[v${i}]`);
    parts.push(`[${i}:a]atrim=start=${startSec}:end=${endSec},asetpts=PTS-STARTPTS,aformat=sample_rates=48000:channel_layouts=stereo${vol}[a${i}]`);
  }

  // Chain xfade between consecutive segments
  let currentVideo = 'v0';
  let offset = 0;

  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i];
    const transition = seg.transition;
    const duration = transition?.duration ?? 0.5;
    const type = transition?.type ?? 'fade';

    const segDur = parseTimeDiff(seg.end, seg.start);
    offset += segDur - duration;

    const outLabel = i < segments.length - 2 ? `xf${i}` : 'vout';
    parts.push(
      `[${currentVideo}][v${i + 1}]xfade=transition=${type}:duration=${duration}:offset=${offset.toFixed(3)}[${outLabel}]`,
    );
    currentVideo = outLabel;
  }

  // Audio crossfade chain
  let currentAudio = 'a0';
  offset = 0;
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i];
    const duration = seg.transition?.duration ?? 0.5;
    const segDur = parseTimeDiff(seg.end, seg.start);
    offset += segDur - duration;

    const outLabel = i < segments.length - 2 ? `af${i}` : 'aout';
    parts.push(
      `[${currentAudio}][a${i + 1}]acrossfade=d=${duration}[${outLabel}]`,
    );
    currentAudio = outLabel;
  }

  // Apply video filters on output
  const vf = buildVideoFilters(filters);
  if (vf.length > 0) {
    parts.push(`[vout]${vf.join(',')}[vfinal]`);
    return {
      filtergraph: parts.join(';'),
      mapArgs: ['-map', '[vfinal]', '-map', '[aout]'],
    };
  }

  return {
    filtergraph: parts.join(';'),
    mapArgs: ['-map', '[vout]', '-map', '[aout]'],
  };
}

function parseTimeDiff(end: string, start: string): number {
  return timestampToSeconds(end) - timestampToSeconds(start);
}

/**
 * Render a structured timeline via ffmpeg.
 * Returns the output file path on success.
 */
export async function renderStructured(
  timeline: StructuredTimeline,
  outputFilename?: string,
): Promise<{ outputPath: string; stderr: string }> {
  await mkdir(OUTPUT_DIR, { recursive: true });

  const sourceName = basename(timeline.timeline[0]?.file ?? 'output', extname(timeline.timeline[0]?.file ?? ''));
  const filename = outputFilename ?? `${sourceName}_edit.mp4`;
  const outputPath = join(OUTPUT_DIR, filename);

  const args = buildFfmpegArgs(timeline, outputPath);

  return new Promise((resolve, reject) => {
    const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });

    let stderr = '';
    proc.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });

    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`ffmpeg exited with code ${code}: ${stderr.slice(-500)}`));
      } else {
        resolve({ outputPath, stderr });
      }
    });
  });
}
