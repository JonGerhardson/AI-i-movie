import type { Intent, IntentClass, VLMExecution } from '../types.js';

export interface ParsedVLMOutput {
  intent: Intent;
  execution: VLMExecution;
  contradiction?: string;
}

/**
 * Parse VLM JSON output into Intent + VLMExecution.
 * Expects the VLM response to contain two JSON blocks:
 * 1. Intent block with intent_class and rationale
 * 2. Execution block with execution_tier and payload
 */
export function parseVLMOutput(vlmContent: string): ParsedVLMOutput {
  // Extract JSON blocks from the response
  const jsonBlocks = extractJsonBlocks(vlmContent);

  if (jsonBlocks.length < 2) {
    throw new Error(`Expected at least 2 JSON blocks in VLM output, got ${jsonBlocks.length}`);
  }

  const intentBlock = jsonBlocks.find(
    (b) => 'intent_class' in b,
  ) as { intent_class: string; rationale?: string; notes?: string } | undefined;

  if (!intentBlock) {
    throw new Error('No intent block found in VLM output');
  }

  const validClasses: IntentClass[] = [
    'INTENT_CENTER', 'INTENT_THIRDS', 'INTENT_HEADROOM', 'INTENT_STYLISTIC',
  ];
  if (!validClasses.includes(intentBlock.intent_class as IntentClass)) {
    throw new Error(`Invalid intent_class: ${intentBlock.intent_class}`);
  }

  const intent: Intent = {
    intent_class: intentBlock.intent_class as IntentClass,
    rationale: intentBlock.rationale,
    notes: intentBlock.notes,
  };

  const execBlock = jsonBlocks.find(
    (b) => 'execution_tier' in b,
  ) as Record<string, unknown> | undefined;

  if (!execBlock) {
    throw new Error('No execution block found in VLM output');
  }

  const tier = execBlock.execution_tier as string;
  if (tier !== 'structured' && tier !== 'raw_cli') {
    throw new Error(`Invalid execution_tier: ${tier}`);
  }

  const execution = execBlock as unknown as VLMExecution;

  return { intent, execution };
}

/**
 * Extract JSON objects from a string that may contain markdown fences.
 */
function extractJsonBlocks(text: string): Record<string, unknown>[] {
  const results: Record<string, unknown>[] = [];

  // Try fenced blocks first
  const fenceRegex = /```(?:json)?\s*\n?([\s\S]*?)```/g;
  let match;
  while ((match = fenceRegex.exec(text)) !== null) {
    try {
      const parsed = JSON.parse(match[1].trim());
      if (typeof parsed === 'object' && parsed !== null) {
        results.push(parsed);
      }
    } catch { /* skip non-JSON fences */ }
  }

  if (results.length >= 2) return results;

  // Fallback: find bare JSON objects
  const braceRegex = /\{[\s\S]*?\}(?=\s*(?:\{|$))/g;
  while ((match = braceRegex.exec(text)) !== null) {
    try {
      const parsed = JSON.parse(match[0]);
      if (typeof parsed === 'object' && parsed !== null) {
        // Avoid duplicates from fenced blocks
        if (!results.some((r) => JSON.stringify(r) === JSON.stringify(parsed))) {
          results.push(parsed);
        }
      }
    } catch { /* skip */ }
  }

  return results;
}

// ─── Keyword Heuristic Cross-Check (§5.3) ────────────────────────

const CENTER_KEYWORDS = /\b(center|centered|centred|middle)\b/i;
const THIRDS_KEYWORDS = /\b(rule of thirds|thirds)\b/i;
const GEOMETRIC_KEYWORDS = /\b(crop|frame|fit|reframe|position)\b/i;

/**
 * Validate VLM intent against user prompt keywords per ARCHITECTURE.md §5.3.
 * Returns a contradiction string if there's a mismatch, undefined otherwise.
 */
export function validateIntentKeywords(
  userPrompt: string,
  intentClass: IntentClass,
): string | undefined {
  const hasCenter = CENTER_KEYWORDS.test(userPrompt);
  const hasThirds = THIRDS_KEYWORDS.test(userPrompt);
  const hasGeometric = GEOMETRIC_KEYWORDS.test(userPrompt);

  // "center"/"middle" but non-CENTER intent
  if (hasCenter && intentClass !== 'INTENT_CENTER') {
    return `User prompt contains centering language but VLM chose ${intentClass}`;
  }

  // "rule of thirds" but non-THIRDS intent
  if (hasThirds && intentClass !== 'INTENT_THIRDS') {
    return `User prompt contains "rule of thirds" but VLM chose ${intentClass}`;
  }

  // Geometric keywords but STYLISTIC intent
  if (hasGeometric && !hasCenter && !hasThirds && intentClass === 'INTENT_STYLISTIC') {
    return `User prompt contains geometric language ("crop"/"frame"/"fit") but VLM chose INTENT_STYLISTIC`;
  }

  // No geometric keywords but geometric intent → flag for confirmation
  if (!hasCenter && !hasThirds && !hasGeometric && intentClass !== 'INTENT_STYLISTIC') {
    return `No geometric keywords in prompt but VLM inferred ${intentClass} — confirm with user`;
  }

  return undefined;
}

/**
 * Parse VLM output and validate intent against the user's prompt.
 */
export function parseAndValidate(
  vlmContent: string,
  userPrompt: string,
): ParsedVLMOutput {
  const result = parseVLMOutput(vlmContent);
  result.contradiction = validateIntentKeywords(userPrompt, result.intent.intent_class);
  return result;
}
