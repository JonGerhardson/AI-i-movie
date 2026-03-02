import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { createProject, openProject, writeProjectBrief, readProjectBrief, createSourceWorkspace, sourceWorkspacePath, closeProject } from './project.js';
import type { ProjectBrief } from '../common/types.js';

describe('Project Workspace', () => {
  const handles: Array<{ path: string }> = [];

  after(async () => {
    // Clean up created project directories
    for (const h of handles) {
      await rm(h.path, { recursive: true, force: true });
    }
  });

  it('should create and open a project', async () => {
    const handle = createProject('Test Project');
    const h = await handle;
    handles.push(h);

    assert.ok(h.id);
    assert.equal(h.meta.name, 'Test Project');
    assert.ok(h.db);

    // Can reopen
    const reopened = await openProject(h.id);
    assert.equal(reopened.meta.name, 'Test Project');
    closeProject(reopened);
    closeProject(h);
  });

  it('should round-trip a project brief', async () => {
    const handle = await createProject('Brief Test');
    handles.push(handle);

    const brief: ProjectBrief = {
      project_type: 'skate_video',
      target_duration: '00:03:00.000',
      output_platform: 'youtube',
      creative_brief: 'Energetic skate edit',
      taxonomy: {
        fields: [
          { name: 'trick_type', type: 'enum', values: ['kickflip', 'heelflip'], extensible: true, required: true },
        ],
      },
    };

    await writeProjectBrief(handle.path, brief);
    const loaded = await readProjectBrief(handle.path);
    assert.deepEqual(loaded, brief);

    closeProject(handle);
  });

  it('should create source workspaces', async () => {
    const handle = await createProject('Ingest Test');
    handles.push(handle);

    const wsPath = await createSourceWorkspace(handle.path, 'deadbeef', 'clip.mp4');
    assert.equal(wsPath, sourceWorkspacePath(handle.path, 'deadbeef'));

    closeProject(handle);
  });
});
