import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';

const OUTPUT_DIR = '/tmp/agent_renders';

export interface CLIResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

/**
 * Execute a raw CLI command string.
 * Commands are run via `sh -c` for shell features (pipes, redirects).
 * Ensures the output directory exists before execution.
 */
export async function executeRawCLI(command: string): Promise<CLIResult> {
  await mkdir(OUTPUT_DIR, { recursive: true });

  return new Promise((resolve, reject) => {
    const proc = spawn('sh', ['-c', command], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';

    proc.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString(); });
    proc.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });

    proc.on('error', reject);
    proc.on('close', (exitCode) => {
      resolve({ exitCode: exitCode ?? 1, stdout, stderr });
    });
  });
}

/**
 * Execute a list of raw CLI commands sequentially.
 * Stops on first non-zero exit unless continueOnError is set.
 */
export async function executeRawCLISequence(
  commands: string[],
  continueOnError = false,
): Promise<CLIResult[]> {
  const results: CLIResult[] = [];

  for (const cmd of commands) {
    const result = await executeRawCLI(cmd);
    results.push(result);

    if (result.exitCode !== 0 && !continueOnError) {
      break;
    }
  }

  return results;
}
