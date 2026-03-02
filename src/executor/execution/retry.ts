import type { RawCLIExecution } from '../../common/types.js';
import { executeRawCLI } from './raw-cli.js';
import { runSanityChecks } from './sanity.js';

export type RetryTier = 1 | 2 | 3;

export interface RetryResult {
  success: boolean;
  tier: RetryTier | 0;
  outputPath: string;
  attempts: Array<{
    tier: RetryTier;
    stderr: string;
    sanityFailures: string[];
  }>;
}

/**
 * Callback type for the VLM correction loop.
 * Takes error context and returns a corrected command (or commands for tier 3).
 */
export type VLMCorrectionFn = (
  tier: RetryTier,
  errorContext: string,
  skillExcerpt?: string,
) => Promise<string[]>;

/**
 * Execute a raw CLI command with the 3-tier escalating retry matrix.
 *
 * - Tier 1: Feed stderr to VLM for quick fix
 * - Tier 2: Feed stderr + SKILL.md excerpt for re-grounding
 * - Tier 3: Ask VLM to decompose into sequential steps
 * - Hard stop after Tier 3 failure
 */
export async function executeWithRetry(
  execution: RawCLIExecution,
  outputPath: string,
  vlmCorrect: VLMCorrectionFn,
  skillExcerpt?: string,
  expectedDuration?: number,
): Promise<RetryResult> {
  const attempts: RetryResult['attempts'] = [];

  // Initial attempt
  let commands = execution.commands;

  for (let i = 0; i < commands.length; i++) {
    const result = await executeRawCLI(commands[i]);

    if (result.exitCode === 0) {
      // Run sanity checks on the output
      const checks = await runSanityChecks(outputPath, expectedDuration, true);
      const failures = checks.filter((c) => !c.passed);

      if (failures.length === 0) {
        return { success: true, tier: 0, outputPath, attempts };
      }

      // Sanity check failed — enter retry matrix
      const errorContext = failures.map((f) => f.message).join('\n');
      return await retryLoop(errorContext, outputPath, vlmCorrect, skillExcerpt, expectedDuration, attempts);
    } else {
      // Command failed — enter retry matrix
      return await retryLoop(result.stderr, outputPath, vlmCorrect, skillExcerpt, expectedDuration, attempts);
    }
  }

  return { success: false, tier: 0, outputPath, attempts };
}

async function retryLoop(
  initialError: string,
  outputPath: string,
  vlmCorrect: VLMCorrectionFn,
  skillExcerpt: string | undefined,
  expectedDuration: number | undefined,
  attempts: RetryResult['attempts'],
): Promise<RetryResult> {
  let lastError = initialError;

  for (const tier of [1, 2, 3] as RetryTier[]) {
    const corrected = await vlmCorrect(
      tier,
      lastError,
      tier >= 2 ? skillExcerpt : undefined,
    );

    for (const cmd of corrected) {
      const result = await executeRawCLI(cmd);

      if (result.exitCode === 0) {
        const checks = await runSanityChecks(outputPath, expectedDuration, true);
        const failures = checks.filter((c) => !c.passed);

        if (failures.length === 0) {
          return { success: true, tier, outputPath, attempts };
        }

        lastError = failures.map((f) => f.message).join('\n');
        attempts.push({ tier, stderr: lastError, sanityFailures: failures.map((f) => f.message) });
      } else {
        lastError = result.stderr;
        attempts.push({ tier, stderr: result.stderr, sanityFailures: [] });
      }
    }
  }

  // Hard stop
  return { success: false, tier: 3, outputPath, attempts };
}
