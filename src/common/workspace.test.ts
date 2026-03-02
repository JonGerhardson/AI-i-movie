import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import {
  workspacePath,
  workspaceExists,
  createWorkspace,
  readMeta,
  isStale,
} from './workspace.js';
import type { WorkspaceMeta } from './types.js';

const TEST_HASH = 'testhash_unit_' + Date.now();

describe('workspace', () => {
  after(async () => {
    await rm(workspacePath(TEST_HASH), { recursive: true, force: true });
  });

  it('workspacePath returns expected format', () => {
    assert.equal(workspacePath('abc123'), '.pi-workspace/media_abc123');
  });

  it('workspaceExists returns false for missing workspace', async () => {
    assert.equal(await workspaceExists('nonexistent_' + Date.now()), false);
  });

  it('createWorkspace creates directory and meta.json', async () => {
    const wsPath = await createWorkspace(TEST_HASH, 'test.mp4');
    assert.ok(wsPath.includes(TEST_HASH));
    assert.equal(await workspaceExists(TEST_HASH), true);
  });

  it('readMeta returns valid workspace metadata', async () => {
    const meta = await readMeta(TEST_HASH);
    assert.equal(meta.source_hash, TEST_HASH);
    assert.equal(meta.source_filename, 'test.mp4');
    assert.ok(meta.created_at);
    assert.ok(meta.extension_version);
  });

  it('isStale returns false for fresh workspace', async () => {
    const meta = await readMeta(TEST_HASH);
    assert.equal(isStale(meta, 7), false);
  });

  it('isStale returns true for old workspace', () => {
    const oldMeta: WorkspaceMeta = {
      created_at: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString(),
      source_hash: 'old',
      source_filename: 'old.mp4',
      extension_version: '0.1.0',
    };
    assert.equal(isStale(oldMeta, 7), true);
  });
});
