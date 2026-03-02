import { readFileSync } from 'node:fs';
import type { SourceChange, SourceChangeReport, EDLCut } from '../../common/types.js';
import type { ProjectHandle } from '../project.js';
import { fastHash } from '../../common/hash.js';
import { getAllSources } from '../catalog/queries.js';

export async function detectSourceChanges(
  handle: ProjectHandle,
  filePaths: string[],
): Promise<SourceChangeReport> {
  const changes: SourceChange[] = [];
  const dbSources = getAllSources(handle.db);
  const dbByFilename = new Map(dbSources.map((s) => [s.filename, s]));
  const seenFilenames = new Set<string>();

  for (const fp of filePaths) {
    const filename = fp;
    seenFilenames.add(filename);
    const existing = dbByFilename.get(filename);

    if (!existing) {
      changes.push({ filename, status: 'added' });
      continue;
    }

    const newHash = await fastHash(fp);
    if (newHash !== existing.file_hash) {
      const affected = getAffectedCuts(handle, existing.source_id);
      changes.push({
        filename,
        status: 'modified',
        old_hash: existing.file_hash,
        new_hash: newHash,
        affected_cuts: affected.length,
      });
    }
  }

  // Check for missing files
  for (const src of dbSources) {
    if (!seenFilenames.has(src.filename)) {
      const affected = getAffectedCuts(handle, src.source_id);
      changes.push({
        filename: src.filename,
        status: 'missing',
        old_hash: src.file_hash,
        affected_cuts: affected.length,
      });
    }
  }

  const hasBreaking = changes.some(
    (c) => (c.status === 'modified' || c.status === 'missing') && (c.affected_cuts ?? 0) > 0,
  );

  return { changes, has_breaking_changes: hasBreaking };
}

export function getAffectedCuts(handle: ProjectHandle, sourceId: string): EDLCut[] {
  try {
    const raw = readFileSync(`${handle.path}/edl.json`, 'utf-8');
    const edl = JSON.parse(raw);
    return (edl.sequence ?? []).filter((cut: EDLCut) => cut.source_id === sourceId);
  } catch {
    return [];
  }
}

export function formatChangeReport(report: SourceChangeReport): string {
  if (report.changes.length === 0) return 'No source changes detected.';

  const lines: string[] = [];
  for (const c of report.changes) {
    let line = `[${c.status.toUpperCase()}] ${c.filename}`;
    if (c.affected_cuts !== undefined && c.affected_cuts > 0) {
      line += ` (affects ${c.affected_cuts} EDL cut${c.affected_cuts > 1 ? 's' : ''})`;
    }
    lines.push(line);
  }

  if (report.has_breaking_changes) {
    lines.push('\n⚠ Breaking changes detected — EDL cuts reference modified/missing sources.');
  }

  return lines.join('\n');
}
