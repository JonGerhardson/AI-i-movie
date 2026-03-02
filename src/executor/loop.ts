import { readFile } from 'node:fs/promises';
import { join, basename, extname } from 'node:path';
import type {
  AgentConfig,
  TimelineManifest,
  Intent,
  VLMExecution,
  StructuredTimeline,
  RawCLIExecution,
  VerificationResult,
} from '../common/types.js';
import type { VLMAdapter, VLMMessage, VLMContentPart } from '../common/vlm/adapter.js';
import { buildSystemPrompt, loadSkill } from '../common/vlm/system-prompt.js';
import { parseAndValidate } from '../common/vlm/intent.js';
import { formatEditPlan, promptApproval } from '../common/vlm/human-gate.js';
import type { EditPlan } from '../common/vlm/human-gate.js';
import { renderStructured } from './execution/structured.js';
import { runSanityChecks } from './execution/sanity.js';
import { executeWithRetry } from './execution/retry.js';
import type { VLMCorrectionFn, RetryTier } from './execution/retry.js';
import { verifyGeometry } from './verification/index.js';

const OUTPUT_DIR = '/tmp/agent_renders';

export interface ExecutorLoopOptions {
  adapter: VLMAdapter;
  config: AgentConfig;
  manifest: TimelineManifest;
  gridImagePath?: string;
  userPrompt: string;
  /** Skip human gate (for testing/automation) */
  autoApprove?: boolean;
  /** Override output filename */
  outputFilename?: string;
}

export interface ExecutorLoopResult {
  success: boolean;
  outputPath?: string;
  intent?: Intent;
  execution?: VLMExecution;
  verification?: VerificationResult;
  error?: string;
  retryAttempts?: number;
}

/**
 * Main executor loop — the "main function" from ARCHITECTURE.md §2.
 *
 * manifest + grid → VLM → parse intent → validate → human gate →
 * execute (structured or raw+retry) → verify → output
 */
export async function executorLoop(opts: ExecutorLoopOptions): Promise<ExecutorLoopResult> {
  const { adapter, manifest, gridImagePath, userPrompt, config } = opts;

  // 1. Build system prompt
  const systemPrompt = buildSystemPrompt(manifest, gridImagePath);

  // 2. Build user message with optional grid image
  const userContent: VLMContentPart[] = [{ type: 'text', text: userPrompt }];

  if (gridImagePath) {
    try {
      const gridBuffer = await readFile(gridImagePath);
      const ext = extname(gridImagePath).slice(1) || 'jpeg';
      const base64 = gridBuffer.toString('base64');
      userContent.push({
        type: 'image_url',
        image_url: { url: `data:image/${ext};base64,${base64}`, detail: 'high' },
      });
    } catch {
      // Grid image not available — proceed without it
    }
  }

  const messages: VLMMessage[] = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userContent },
  ];

  // 3. Call VLM
  let vlmResponse;
  try {
    vlmResponse = await adapter.chat(messages, { json_mode: false, max_tokens: 4096 });
  } catch (err) {
    return { success: false, error: `VLM call failed: ${(err as Error).message}` };
  }

  // 4. Parse intent + execution
  let parsed;
  try {
    parsed = parseAndValidate(vlmResponse.content, userPrompt);
  } catch (err) {
    return { success: false, error: `Failed to parse VLM output: ${(err as Error).message}` };
  }

  const { intent, execution, contradiction } = parsed;

  // 5. Determine output path
  const sourceName = basename(manifest.media, extname(manifest.media));
  const outputFilename = opts.outputFilename ?? `${sourceName}_edit.mp4`;
  const outputPath = join(OUTPUT_DIR, outputFilename);

  // 6. Human gate
  const plan: EditPlan = { intent, execution, outputPath, contradiction };

  if (!opts.autoApprove) {
    const approval = await promptApproval(plan);
    if (approval === 'rejected') {
      return { success: false, intent, execution, error: 'User rejected the edit plan' };
    }
    if (approval !== 'approved') {
      // User provided a correction — re-run with the correction as a new prompt
      return executorLoop({ ...opts, userPrompt: approval });
    }
  } else if (contradiction) {
    // In auto-approve mode, log contradictions but proceed
    console.warn(`Intent contradiction: ${contradiction}`);
  }

  // 7. Execute
  if (execution.execution_tier === 'structured') {
    return executeStructuredPath(execution, outputPath, outputFilename, intent, config, adapter, messages);
  } else {
    return executeRawPath(execution, outputPath, intent, config, adapter, messages);
  }
}

async function executeStructuredPath(
  execution: StructuredTimeline,
  outputPath: string,
  outputFilename: string,
  intent: Intent,
  config: AgentConfig,
  adapter: VLMAdapter,
  conversationMessages: VLMMessage[],
): Promise<ExecutorLoopResult> {
  try {
    const result = await renderStructured(execution, outputFilename);

    // Sanity checks still apply
    const checks = await runSanityChecks(result.outputPath, undefined, execution.timeline.length > 1);
    const failures = checks.filter((c) => !c.passed);
    if (failures.length > 0) {
      return {
        success: false,
        outputPath: result.outputPath,
        intent,
        execution,
        error: `Structured render passed but sanity checks failed: ${failures.map((f) => f.message).join('; ')}`,
      };
    }

    // Verify geometry
    const verification = await verifyGeometry(result.outputPath, intent.intent_class);

    if (verification.result === 'fail') {
      // Feed pixel delta back to VLM for correction
      return handleVerificationFailure(
        verification, intent, execution, result.outputPath, adapter, conversationMessages,
      );
    }

    return { success: true, outputPath: result.outputPath, intent, execution, verification };
  } catch (err) {
    return {
      success: false,
      outputPath,
      intent,
      execution,
      error: `Structured render failed: ${(err as Error).message}`,
    };
  }
}

async function executeRawPath(
  execution: RawCLIExecution,
  outputPath: string,
  intent: Intent,
  config: AgentConfig,
  adapter: VLMAdapter,
  conversationMessages: VLMMessage[],
): Promise<ExecutorLoopResult> {
  // Build VLM correction function for retry matrix
  let ffmpegSkill: string | undefined;
  try {
    ffmpegSkill = await loadSkill('ffmpeg-raw');
  } catch { /* skill file not available */ }

  const vlmCorrect: VLMCorrectionFn = async (
    tier: RetryTier,
    errorContext: string,
    skillExcerpt?: string,
  ): Promise<string[]> => {
    let prompt: string;
    if (tier === 1) {
      prompt = `Command failed: ${errorContext}. Output the corrected command. No explanations.`;
    } else if (tier === 2) {
      const skills = skillExcerpt ?? ffmpegSkill ?? '';
      prompt = `Command failed again: ${errorContext}. Review these strict syntax rules:\n${skills}\nOutput the corrected command.`;
    } else {
      prompt = `Command failed a third time. Stop attempting a single command. Break this operation down into sequential steps using temporary files in /tmp/agent_renders/. Output the full list of commands as a JSON array of strings.`;
    }

    const messages: VLMMessage[] = [
      ...conversationMessages,
      { role: 'assistant', content: JSON.stringify(execution) },
      { role: 'user', content: prompt },
    ];

    const resp = await adapter.chat(messages, { max_tokens: 2048 });

    // Try to parse as JSON array of commands
    try {
      const parsed = JSON.parse(resp.content);
      if (Array.isArray(parsed)) return parsed;
      if (parsed.commands && Array.isArray(parsed.commands)) return parsed.commands;
    } catch { /* not JSON, treat as single command */ }

    return [resp.content.trim()];
  };

  const retryResult = await executeWithRetry(execution, outputPath, vlmCorrect, ffmpegSkill);

  if (!retryResult.success) {
    return {
      success: false,
      outputPath,
      intent,
      execution,
      error: `Raw CLI execution failed after ${retryResult.attempts.length} retry attempts`,
      retryAttempts: retryResult.attempts.length,
    };
  }

  // Verify geometry
  const verification = await verifyGeometry(retryResult.outputPath, intent.intent_class);

  if (verification.result === 'fail') {
    return handleVerificationFailure(
      verification, intent, execution, retryResult.outputPath, adapter, conversationMessages,
    );
  }

  return {
    success: true,
    outputPath: retryResult.outputPath,
    intent,
    execution,
    verification,
    retryAttempts: retryResult.attempts.length,
  };
}

async function handleVerificationFailure(
  verification: VerificationResult,
  intent: Intent,
  execution: VLMExecution,
  outputPath: string,
  _adapter: VLMAdapter,
  _messages: VLMMessage[],
): Promise<ExecutorLoopResult> {
  // In a full implementation, this would feed the pixel delta back to the VLM
  // and re-render. For now, return the failure with the delta info.
  return {
    success: false,
    outputPath,
    intent,
    execution,
    verification,
    error: `Geometric verification failed: ${verification.message}`,
  };
}
