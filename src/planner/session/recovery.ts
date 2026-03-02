import { readdir, readFile } from 'node:fs/promises';
import { readFileSync as readFileSyncFs } from 'node:fs';
import { join } from 'node:path';
import type { ProjectSummary, ProjectStatus, EDL } from '../../common/types.js';
import { openProject, type ProjectHandle } from '../project.js';
import { getProjectStats } from '../catalog/queries.js';
import { secondsToTimestamp, timestampToSeconds } from '../../common/time.js';

const WORKSPACE_ROOT = '.pi-workspace';

export async function listProjects(): Promise<ProjectSummary[]> {
  let entries: string[];
  try {
    entries = await readdir(WORKSPACE_ROOT);
  } catch {
    return [];
  }

  const projects: ProjectSummary[] = [];
  for (const entry of entries) {
    if (!entry.startsWith('project_')) continue;
    try {
      const raw = await readFile(join(WORKSPACE_ROOT, entry, 'meta.json'), 'utf-8');
      const meta = JSON.parse(raw) as ProjectSummary;
      projects.push(meta);
    } catch {
      // skip invalid project dirs
    }
  }
  return projects;
}

export function getProjectStatus(handle: ProjectHandle): ProjectStatus {
  const stats = getProjectStats(handle.db);

  let edlVersion: number | null = null;
  let edlCutCount = 0;
  let edlTotalDuration: string | null = null;
  let lastModified = handle.meta.created_at;

  try {
    const raw = readFileSyncFs(join(handle.path, 'edl.json'), 'utf-8');
    const edl = JSON.parse(raw) as EDL;
    edlVersion = edl.version;
    edlCutCount = edl.sequence.length;
    if (edl.sequence.length > 0) {
      let totalSec = 0;
      for (const cut of edl.sequence) {
        totalSec += timestampToSeconds(cut.end) - timestampToSeconds(cut.start);
      }
      edlTotalDuration = secondsToTimestamp(totalSec);
    }
    lastModified = edl.last_modified;
  } catch {
    // no EDL yet
  }

  return {
    project: {
      id: handle.meta.id,
      name: handle.meta.name,
      created_at: handle.meta.created_at,
    },
    source_count: stats.source_count,
    scene_count: stats.scene_count,
    cataloged_count: stats.cataloged_count,
    edl_version: edlVersion,
    edl_cut_count: edlCutCount,
    edl_total_duration: edlTotalDuration,
    last_modified: lastModified,
  };
}

export function formatStatusSummary(status: ProjectStatus): string {
  const lines: string[] = [];
  lines.push(`Project: ${status.project.name} (${status.project.id})`);
  lines.push(`Created: ${status.project.created_at}`);
  lines.push(`Sources: ${status.source_count}`);
  const pct = status.scene_count > 0
    ? Math.round((status.cataloged_count / status.scene_count) * 100)
    : 0;
  lines.push(`Scenes: ${status.scene_count} (${status.cataloged_count} cataloged, ${pct}%)`);
  if (status.edl_version !== null) {
    lines.push(`EDL: v${status.edl_version}, ${status.edl_cut_count} cuts, ${status.edl_total_duration ?? '0s'}`);
  } else {
    lines.push('EDL: not created');
  }
  lines.push(`Last modified: ${status.last_modified}`);
  return lines.join('\n');
}

export async function resumeSession(
  projectId?: string,
): Promise<{ handle: ProjectHandle; status: ProjectStatus }> {
  if (projectId) {
    const handle = await openProject(projectId);
    const status = getProjectStatus(handle);
    return { handle, status };
  }

  const projects = await listProjects();
  if (projects.length === 0) {
    throw new Error('No projects found');
  }
  if (projects.length === 1) {
    const handle = await openProject(projects[0].id);
    const status = getProjectStatus(handle);
    return { handle, status };
  }

  // Multiple projects — return the most recently created
  projects.sort((a, b) => b.created_at.localeCompare(a.created_at));
  const handle = await openProject(projects[0].id);
  const status = getProjectStatus(handle);
  return { handle, status };
}
