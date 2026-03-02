import type Database from 'better-sqlite3';
import type { VLMAdapter, VLMMessage, VLMContentPart } from '../../common/vlm/adapter.js';
import type {
  CatalogSubagentOutput,
  SceneClassification,
  ProjectBrief,
  TaxonomyField,
} from '../../common/types.js';
import {
  getScenesForSource,
  getTranscriptForScene,
  getCorrections,
  insertClassification,
  getUncatalogedSources,
} from './queries.js';
import type { SceneRow, CorrectionRow } from './queries.js';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Build the "footage logging assistant" system prompt per PLANNER.md §5.2.
 */
export function buildSubagentPrompt(
  taxonomy: TaxonomyField[],
  corrections: CorrectionRow[],
): string {
  const taxonomyDesc = taxonomy.map((f) => {
    let desc = `- ${f.name} (${f.type}`;
    if (f.values && f.values.length > 0) {
      desc += `, values: ${f.values.join(', ')}`;
    }
    if (f.extensible) desc += ', extensible';
    desc += `, ${f.required ? 'required' : 'optional'})`;
    return desc;
  }).join('\n');

  let prompt = `You are a footage logging assistant. Your job is to classify scenes from video footage according to the taxonomy below.

## Taxonomy Fields
${taxonomyDesc}

## Output Format
Respond with a JSON object:
{
  "classifications": [
    {
      "scene_index": <number>,
      "taxonomy_tags": { "<field_name>": "<value>", ... },
      "auto_tags": ["<tag>", ...],
      "description": "<brief description of the scene>",
      "proposed_new_values": [
        { "field": "<field_name>", "value": "<proposed value>", "reason": "<why>" }
      ]
    }
  ]
}

Classify every scene provided. For enum fields, use one of the listed values. If none fit and the field is extensible, propose a new value in proposed_new_values. For free_text fields, provide a concise descriptor.`;

  // Add corrections as few-shot examples (up to 10)
  const recent = corrections.slice(0, 10);
  if (recent.length > 0) {
    prompt += '\n\n## Previous Corrections (learn from these)\n';
    for (const c of recent) {
      prompt += `- Scene ${c.scene_id}, field "${c.field_name}": was "${c.original_value}" → corrected to "${c.corrected_value}"\n`;
    }
  }

  return prompt;
}

/**
 * Build the user message payload for a single source: grid image + scene/transcript context.
 */
export async function buildSubagentPayload(
  sourceId: string,
  db: Database.Database,
  projectPath: string,
): Promise<VLMContentPart[]> {
  const scenes = getScenesForSource(db, sourceId);
  const parts: VLMContentPart[] = [];

  // Try to attach the grid image as base64
  const gridPath = join(projectPath, 'workspaces', sourceId, 'grid.jpg');
  try {
    const gridBuf = await readFile(gridPath);
    const b64 = gridBuf.toString('base64');
    parts.push({
      type: 'image_url',
      image_url: { url: `data:image/jpeg;base64,${b64}`, detail: 'high' },
    });
  } catch {
    // Grid may not exist; proceed without it
  }

  // Build text context for each scene
  let text = `Source: ${sourceId}\nScenes:\n`;
  for (const scene of scenes) {
    text += `\n[Scene ${scene.scene_index}] ${scene.start_time} → ${scene.end_time} (${scene.duration_seconds.toFixed(1)}s)`;
    if (scene.midframe_timestamp) {
      text += `, midframe: ${scene.midframe_timestamp}`;
    }
    // Transcript excerpts
    const transcript = getTranscriptForScene(db, scene.scene_id);
    if (transcript.length > 0) {
      const excerpt = transcript.map((t) => `  ${t.speaker ?? '?'}: "${t.text}"`).join('\n');
      text += `\n${excerpt}`;
    }
  }

  parts.push({ type: 'text', text });
  return parts;
}

/**
 * Parse VLM JSON response into CatalogSubagentOutput.
 */
export function parseClassifications(
  vlmContent: string,
  sourceId: string,
): CatalogSubagentOutput {
  // Extract JSON from potential markdown code blocks
  let jsonStr = vlmContent.trim();
  const fenceMatch = jsonStr.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fenceMatch) {
    jsonStr = fenceMatch[1].trim();
  }

  const parsed = JSON.parse(jsonStr);
  const classifications: SceneClassification[] = (parsed.classifications ?? []).map(
    (c: Record<string, unknown>) => ({
      scene_index: c.scene_index as number,
      taxonomy_tags: (c.taxonomy_tags ?? {}) as Record<string, string>,
      auto_tags: (c.auto_tags ?? []) as string[],
      description: (c.description ?? '') as string,
      proposed_new_values: (c.proposed_new_values ?? []) as SceneClassification['proposed_new_values'],
    }),
  );

  return { source_id: sourceId, classifications };
}

/**
 * Classify a single source: VLM call → parse → write to DB.
 */
export async function classifySource(
  adapter: VLMAdapter,
  sourceId: string,
  db: Database.Database,
  projectPath: string,
  brief: ProjectBrief,
): Promise<CatalogSubagentOutput> {
  const corrections = getCorrections(db);
  const systemPrompt = buildSubagentPrompt(brief.taxonomy.fields, corrections);
  const payload = await buildSubagentPayload(sourceId, db, projectPath);

  const messages: VLMMessage[] = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: payload },
  ];

  const response = await adapter.chat(messages, { json_mode: true, max_tokens: 4096 });
  const output = parseClassifications(response.content, sourceId);

  // Write classifications to DB
  const scenes = getScenesForSource(db, sourceId);
  for (const cls of output.classifications) {
    const scene = scenes.find((s) => s.scene_index === cls.scene_index);
    if (scene) {
      insertClassification(db, scene.scene_id, cls.taxonomy_tags, cls.auto_tags, cls.description);
    }
  }

  return output;
}

/**
 * Classify all uncataloged sources.
 */
export async function classifyAllSources(
  adapter: VLMAdapter,
  db: Database.Database,
  projectPath: string,
  brief: ProjectBrief,
): Promise<CatalogSubagentOutput[]> {
  const sourceIds = getUncatalogedSources(db);
  const results: CatalogSubagentOutput[] = [];
  for (const sourceId of sourceIds) {
    const result = await classifySource(adapter, sourceId, db, projectPath, brief);
    results.push(result);
  }
  return results;
}
