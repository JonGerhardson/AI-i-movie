import type Database from 'better-sqlite3';
import { getAllSources, getScenesForSource } from './queries.js';
import type { SceneRow } from './queries.js';
import type { FrameInfo } from '../../common/types.js';
import { stitchGrid } from '../../executor/context/grid-stitch.js';
import { join } from 'node:path';
import { mkdir, copyFile, readdir } from 'node:fs/promises';

/**
 * Select representative frames across all sources and stitch an overview grid.
 * Saves to {projectPath}/overview_grid.jpg.
 */
export async function buildOverviewGrid(
  db: Database.Database,
  projectPath: string,
): Promise<string> {
  const sources = getAllSources(db);
  const frameSelections: Array<{ sourceId: string; scene: SceneRow }> = [];

  if (sources.length <= 60) {
    // 2 frames each: first + last scene midpoints
    for (const src of sources) {
      const scenes = getScenesForSource(db, src.source_id);
      if (scenes.length === 0) continue;
      frameSelections.push({ sourceId: src.source_id, scene: scenes[0] });
      if (scenes.length > 1) {
        frameSelections.push({ sourceId: src.source_id, scene: scenes[scenes.length - 1] });
      }
    }
  } else {
    // 1 frame each: longest scene midpoint
    for (const src of sources) {
      const scenes = getScenesForSource(db, src.source_id);
      if (scenes.length === 0) continue;
      const longest = scenes.reduce((a, b) => (a.duration_seconds > b.duration_seconds ? a : b));
      frameSelections.push({ sourceId: src.source_id, scene: longest });
    }
  }

  // Hard cap 80 frames
  const capped = frameSelections.slice(0, 80);

  // Build a temp workspace with frame files for stitchGrid
  const tempDir = join(projectPath, '.overview_tmp');
  const framesDir = join(tempDir, 'frames');
  await mkdir(framesDir, { recursive: true });

  const frameInfos: FrameInfo[] = [];

  for (let i = 0; i < capped.length; i++) {
    const { sourceId, scene } = capped[i];
    const srcFramesDir = join(projectPath, 'workspaces', sourceId, 'frames');

    // Find the frame file for this scene's grid_position
    try {
      const files = await readdir(srcFramesDir);
      const jpgs = files.filter((f) => f.endsWith('.jpg')).sort();
      const pos = scene.grid_position ?? scene.scene_index;
      const srcFile = jpgs[pos] ?? jpgs[0];
      if (srcFile) {
        const destName = `frame_${String(i).padStart(4, '0')}.jpg`;
        await copyFile(join(srcFramesDir, srcFile), join(framesDir, destName));
        frameInfos.push({
          grid_position: i,
          timestamp: scene.midframe_timestamp ?? scene.start_time,
          scene_index: scene.scene_index,
        });
      }
    } catch {
      // Source frames may not exist; skip
    }
  }

  if (frameInfos.length === 0) {
    throw new Error('No frames available for overview grid');
  }

  const gridPath = await stitchGrid(tempDir, frameInfos);

  // Move to final location
  const outputPath = join(projectPath, 'overview_grid.jpg');
  await copyFile(gridPath, outputPath);

  // Cleanup temp dir
  const { rm } = await import('node:fs/promises');
  await rm(tempDir, { recursive: true, force: true });

  return outputPath;
}
