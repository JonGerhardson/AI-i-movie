import { createInterface } from 'node:readline';
import type { Intent, VLMExecution } from '../types.js';

export interface EditPlan {
  intent: Intent;
  execution: VLMExecution;
  outputPath: string;
  contradiction?: string;
}

/**
 * Format an edit plan for terminal display.
 */
export function formatEditPlan(plan: EditPlan): string {
  const lines = [
    '─── EDIT PLAN ───────────────────────────────',
  ];

  if (plan.contradiction) {
    lines.push(`⚠ WARNING: ${plan.contradiction}`);
  }

  lines.push(`Intent:    ${plan.intent.intent_class}`);
  if (plan.intent.rationale) {
    lines.push(`Rationale: ${plan.intent.rationale}`);
  }

  if (plan.execution.execution_tier === 'structured') {
    const segCount = plan.execution.timeline.length;
    const filters = plan.execution.filters
      ? Object.keys(plan.execution.filters).join(', ')
      : 'none';
    lines.push(`Tier:      Structured JSON (${segCount} segment${segCount !== 1 ? 's' : ''})`);
    lines.push(`Filters:   ${filters}`);
    lines.push(`Preset:    ${plan.execution.output_preset ?? 'h264_high'}`);
  } else {
    lines.push(`Tier:      Raw CLI (${plan.execution.commands.length} command${plan.execution.commands.length !== 1 ? 's' : ''})`);
    for (const cmd of plan.execution.commands) {
      lines.push(`Command:   ${cmd}`);
    }
  }

  lines.push(`Output:    ${plan.outputPath}`);
  lines.push('─────────────────────────────────────────────');

  return lines.join('\n');
}

/**
 * Prompt the user for approval via stdin/stdout.
 * Returns 'approved', 'rejected', or the user's correction text.
 */
export async function promptApproval(plan: EditPlan): Promise<'approved' | 'rejected' | string> {
  const display = formatEditPlan(plan);
  console.log(display);
  console.log('Proceed? [Enter] to approve / "n" to reject / type correction:');

  const rl = createInterface({ input: process.stdin, output: process.stdout });

  return new Promise((resolve) => {
    rl.question('> ', (answer) => {
      rl.close();
      const trimmed = answer.trim();
      if (trimmed === '') return resolve('approved');
      if (trimmed.toLowerCase() === 'n' || trimmed.toLowerCase() === 'no') return resolve('rejected');
      resolve(trimmed);
    });
  });
}
