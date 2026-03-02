import { mkdir, readFile, writeFile, access } from 'node:fs/promises';
import { join } from 'node:path';
import type { WorkspaceMeta } from './types.js';

const WORKSPACE_ROOT = '.pi-workspace';
const EXTENSION_VERSION = '0.1.0';

export function workspacePath(hash: string): string {
  return join(WORKSPACE_ROOT, `media_${hash}`);
}

export function projectWorkspacePath(projectId: string): string {
  return join(WORKSPACE_ROOT, `project_${projectId}`);
}

export async function workspaceExists(hash: string): Promise<boolean> {
  try {
    await access(workspacePath(hash));
    return true;
  } catch {
    return false;
  }
}

export async function createWorkspace(
  hash: string,
  sourceFilename: string,
): Promise<string> {
  const wsPath = workspacePath(hash);
  await mkdir(wsPath, { recursive: true });

  const meta: WorkspaceMeta = {
    created_at: new Date().toISOString(),
    source_hash: hash,
    source_filename: sourceFilename,
    extension_version: EXTENSION_VERSION,
  };
  await writeFile(join(wsPath, 'meta.json'), JSON.stringify(meta, null, 2));
  return wsPath;
}

export async function readMeta(hash: string): Promise<WorkspaceMeta> {
  const metaPath = join(workspacePath(hash), 'meta.json');
  const raw = await readFile(metaPath, 'utf-8');
  return JSON.parse(raw) as WorkspaceMeta;
}

export function isStale(meta: WorkspaceMeta, maxDays: number): boolean {
  const created = new Date(meta.created_at);
  const now = new Date();
  const diffMs = now.getTime() - created.getTime();
  const diffDays = diffMs / (1000 * 60 * 60 * 24);
  return diffDays > maxDays;
}
