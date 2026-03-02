import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fastHash } from './hash.js';

describe('fastHash', () => {
  const tmpFile = join(tmpdir(), `hash_test_${Date.now()}.bin`);

  it('produces a hex string hash for a file', async () => {
    // Create a 2MB test file
    const buf = Buffer.alloc(2 * 1024 * 1024, 0xab);
    await writeFile(tmpFile, buf);
    try {
      const hash = await fastHash(tmpFile);
      assert.ok(typeof hash === 'string');
      assert.ok(hash.length > 0);
      assert.match(hash, /^[0-9a-f]+$/);
    } finally {
      await unlink(tmpFile).catch(() => {});
    }
  });

  it('produces consistent hashes for the same file', async () => {
    const buf = Buffer.alloc(1024, 0xcd);
    await writeFile(tmpFile, buf);
    try {
      const hash1 = await fastHash(tmpFile);
      const hash2 = await fastHash(tmpFile);
      assert.equal(hash1, hash2);
    } finally {
      await unlink(tmpFile).catch(() => {});
    }
  });

  it('produces different hashes for different content', async () => {
    const tmpFile2 = join(tmpdir(), `hash_test2_${Date.now()}.bin`);
    await writeFile(tmpFile, Buffer.alloc(1024, 0x01));
    await writeFile(tmpFile2, Buffer.alloc(1024, 0x02));
    try {
      const hash1 = await fastHash(tmpFile);
      const hash2 = await fastHash(tmpFile2);
      assert.notEqual(hash1, hash2);
    } finally {
      await unlink(tmpFile).catch(() => {});
      await unlink(tmpFile2).catch(() => {});
    }
  });

  it('throws for nonexistent file', async () => {
    await assert.rejects(fastHash('/tmp/nonexistent_file_12345.bin'));
  });
});
