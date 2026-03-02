import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { EDL, ProjectBrief } from '../../common/types.js';

const EDL_FILENAME = 'edl.json';

export async function readEDL(projectPath: string): Promise<EDL> {
  const raw = await readFile(join(projectPath, EDL_FILENAME), 'utf-8');
  return JSON.parse(raw) as EDL;
}

export async function writeEDL(projectPath: string, edl: EDL): Promise<void> {
  await writeFile(join(projectPath, EDL_FILENAME), JSON.stringify(edl, null, 2));
}

export function createEmptyEDL(brief: ProjectBrief): EDL {
  return {
    project: {
      title: brief.project_type,
      brief: brief.creative_brief,
      target_duration: brief.target_duration,
      output_platform: brief.output_platform,
      output_preset: 'h264_high',
      aspect_ratio: '16:9',
    },
    sequence: [],
    audio: {
      music_track: null,
      mix_strategy: brief.audio_direction ?? 'dialogue_first',
      normalize_lufs: -14,
    },
    captions: {
      generate: !!brief.caption_requirements,
      style: brief.caption_requirements,
    },
    version: 1,
    last_modified: new Date().toISOString(),
  };
}

export function bumpVersion(edl: EDL): EDL {
  return {
    ...edl,
    version: edl.version + 1,
    last_modified: new Date().toISOString(),
  };
}
