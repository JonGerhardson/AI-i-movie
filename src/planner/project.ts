import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { ProjectBrief } from '../common/types.js';
import { projectWorkspacePath } from '../common/workspace.js';
import { openCatalog, closeCatalog } from './catalog/schema.js';

export interface ProjectMeta {
  id: string;
  name: string;
  created_at: string;
}

export interface ProjectHandle {
  id: string;
  path: string;
  meta: ProjectMeta;
  db: Database.Database;
}

export async function createProject(name?: string): Promise<ProjectHandle> {
  const id = randomUUID().slice(0, 8);
  const projPath = projectWorkspacePath(id);
  await mkdir(join(projPath, 'sources'), { recursive: true });

  const meta: ProjectMeta = {
    id,
    name: name ?? `project_${id}`,
    created_at: new Date().toISOString(),
  };
  await writeFile(join(projPath, 'meta.json'), JSON.stringify(meta, null, 2));

  const db = openCatalog(projPath);
  return { id, path: projPath, meta, db };
}

export async function openProject(projectId: string): Promise<ProjectHandle> {
  const projPath = projectWorkspacePath(projectId);
  const raw = await readFile(join(projPath, 'meta.json'), 'utf-8');
  const meta = JSON.parse(raw) as ProjectMeta;
  const db = openCatalog(projPath);
  return { id: projectId, path: projPath, meta, db };
}

export async function writeProjectBrief(projectPath: string, brief: ProjectBrief): Promise<void> {
  await writeFile(join(projectPath, 'project_brief.json'), JSON.stringify(brief, null, 2));
}

export async function readProjectBrief(projectPath: string): Promise<ProjectBrief> {
  const raw = await readFile(join(projectPath, 'project_brief.json'), 'utf-8');
  return JSON.parse(raw) as ProjectBrief;
}

export function sourceWorkspacePath(projectPath: string, hash: string): string {
  return join(projectPath, 'sources', `media_${hash}`);
}

export async function createSourceWorkspace(
  projectPath: string,
  hash: string,
  filename: string,
): Promise<string> {
  const wsPath = sourceWorkspacePath(projectPath, hash);
  await mkdir(wsPath, { recursive: true });
  await writeFile(
    join(wsPath, 'meta.json'),
    JSON.stringify({ hash, filename, created_at: new Date().toISOString() }, null, 2),
  );
  return wsPath;
}

export function closeProject(handle: ProjectHandle): void {
  closeCatalog(handle.db);
}
