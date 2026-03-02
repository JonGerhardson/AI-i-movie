import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { type AgentConfig, DEFAULT_CONFIG } from './types.js';

const DEFAULT_CONFIG_PATH = join('.pi-workspace', 'config.json');

export function resolveConfigPath(): string {
  return DEFAULT_CONFIG_PATH;
}

function deepMerge(base: Record<string, unknown>, override: Record<string, unknown>): Record<string, unknown> {
  const result = { ...base };
  for (const key of Object.keys(override)) {
    if (
      typeof base[key] === 'object' && base[key] !== null && !Array.isArray(base[key]) &&
      typeof override[key] === 'object' && override[key] !== null && !Array.isArray(override[key])
    ) {
      result[key] = deepMerge(base[key] as Record<string, unknown>, override[key] as Record<string, unknown>);
    } else {
      result[key] = override[key];
    }
  }
  return result;
}

export async function loadConfig(configPath?: string): Promise<AgentConfig> {
  const path = configPath ?? DEFAULT_CONFIG_PATH;
  try {
    const raw = await readFile(path, 'utf-8');
    const partial = JSON.parse(raw) as Record<string, unknown>;
    return deepMerge(DEFAULT_CONFIG as unknown as Record<string, unknown>, partial) as unknown as AgentConfig;
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export async function saveConfig(config: AgentConfig, configPath?: string): Promise<void> {
  const path = configPath ?? DEFAULT_CONFIG_PATH;
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(config, null, 2));
}
