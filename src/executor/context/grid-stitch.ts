import sharp from 'sharp';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { FrameInfo } from '../../common/types.js';

const CELL_WIDTH = 320;
const CELL_HEIGHT = 180;

/**
 * Calculate grid dimensions (cols × rows) for a given frame count.
 * Aims for roughly square layout, max 12 columns.
 */
function gridLayout(count: number): { cols: number; rows: number } {
  const cols = Math.min(12, Math.ceil(Math.sqrt(count)));
  const rows = Math.ceil(count / cols);
  return { cols, rows };
}

/**
 * Burn a timestamp label into a frame thumbnail using sharp's composite.
 */
async function labelFrame(
  framePath: string,
  timestamp: string,
): Promise<Buffer> {
  // Create the text overlay as an SVG
  const svg = Buffer.from(`
    <svg width="${CELL_WIDTH}" height="${CELL_HEIGHT}">
      <rect x="2" y="${CELL_HEIGHT - 22}" width="${timestamp.length * 9 + 8}" height="20" rx="2"
            fill="rgba(0,0,0,0.7)"/>
      <text x="6" y="${CELL_HEIGHT - 7}" font-family="monospace" font-size="13"
            fill="white">${timestamp}</text>
    </svg>
  `);

  return sharp(framePath)
    .resize(CELL_WIDTH, CELL_HEIGHT, { fit: 'cover' })
    .composite([{ input: svg, top: 0, left: 0 }])
    .jpeg({ quality: 85 })
    .toBuffer();
}

/**
 * Stitch extracted frames into a single composite grid image with timestamp overlays.
 * Uses sharp (libvips) as the rendering backend.
 */
export async function stitchGrid(
  workspacePath: string,
  frames: FrameInfo[],
): Promise<string> {
  const framesDir = join(workspacePath, 'frames');
  const files = await readdir(framesDir);
  const jpgFiles = files.filter((f) => f.endsWith('.jpg')).sort();

  if (jpgFiles.length === 0) {
    throw new Error('No frame files found for grid stitching');
  }

  const { cols, rows } = gridLayout(jpgFiles.length);
  const gridWidth = cols * CELL_WIDTH;
  const gridHeight = rows * CELL_HEIGHT;

  // Build composites array
  const composites: sharp.OverlayOptions[] = [];

  for (let i = 0; i < jpgFiles.length; i++) {
    const framePath = join(framesDir, jpgFiles[i]);
    const timestamp = frames[i]?.timestamp ?? '';
    const labeled = await labelFrame(framePath, timestamp);

    const col = i % cols;
    const row = Math.floor(i / cols);

    composites.push({
      input: labeled,
      top: row * CELL_HEIGHT,
      left: col * CELL_WIDTH,
    });
  }

  const outputPath = join(workspacePath, 'grid.jpg');

  await sharp({
    create: {
      width: gridWidth,
      height: gridHeight,
      channels: 3,
      background: { r: 0, g: 0, b: 0 },
    },
  })
    .composite(composites)
    .jpeg({ quality: 90 })
    .toFile(outputPath);

  process.stderr.write(`Grid stitched: ${cols}×${rows} (${jpgFiles.length} frames) → grid.jpg\n`);
  return outputPath;
}
