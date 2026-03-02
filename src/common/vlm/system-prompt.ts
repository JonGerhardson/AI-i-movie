import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { TimelineManifest } from '../types.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SKILLS_DIR = join(__dirname, '..', '..', '..', 'skills');

/**
 * Load a skill file from the skills/ directory.
 */
export async function loadSkill(name: string): Promise<string> {
  const path = join(SKILLS_DIR, `${name}.md`);
  return readFile(path, 'utf-8');
}

/**
 * Build the VLM system prompt per ARCHITECTURE.md §5.1.
 * Injects the timeline manifest and optionally a grid image reference.
 */
export function buildSystemPrompt(
  manifest: TimelineManifest,
  gridImagePath?: string,
): string {
  const lines: string[] = [
    'You are an expert video editor and colorist. You manipulate media using two methods:',
    '',
    '**For standard operations** (trimming, concatenation, transitions, text overlays, audio mixing, platform presets): Output a structured JSON timeline definition following the `StructuredTimeline` schema. The executor\'s `structured.ts` handles all filtergraph wiring and stream mapping deterministically.',
    '',
    '**For exotic operations** (custom filter expressions, per-pixel math via `geq`, complex `xstack` layouts, experimental filters): Output precise raw CLI commands for ffmpeg or ImageMagick.',
    '',
    'Always prefer the JSON path when possible. You never overwrite source files. All outputs go to `/tmp/agent_renders/`.',
    '',
    '## Intent Contract',
    '',
    'Before generating any edit definition, you MUST output a JSON block declaring your interpretation:',
    '',
    '```json',
    '{',
    '  "intent_class": "INTENT_CENTER | INTENT_THIRDS | INTENT_HEADROOM | INTENT_STYLISTIC",',
    '  "rationale": "Explain why this intent class was chosen"',
    '}',
    '```',
    '',
    '## Output Format',
    '',
    'After the intent block, output the execution definition as a single JSON object:',
    '',
    'For structured (Tier A):',
    '```json',
    '{"execution_tier": "structured", "timeline": [...], "filters": {...}, "output_preset": "h264_high"}',
    '```',
    '',
    'For raw CLI (Tier B):',
    '```json',
    '{"execution_tier": "raw_cli", "commands": ["ffmpeg ..."]}',
    '```',
    '',
    '## Timeline Manifest',
    '',
    '```json',
    JSON.stringify(manifest, null, 2),
    '```',
  ];

  if (gridImagePath) {
    lines.push('', `## Visual Reference`, '', `A grid image of key frames is attached. Each cell is labeled with its timestamp and grid position number.`);
  }

  return lines.join('\n');
}
