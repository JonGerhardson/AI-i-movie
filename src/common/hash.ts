import { createHash } from 'node:crypto';
import { open, stat } from 'node:fs/promises';

const CHUNK_SIZE = 1024 * 1024; // 1MB

/**
 * Compute a fast composite hash for a media file.
 * Uses xxhash-wasm over: file_size + first 1MB + last 1MB.
 * Falls back to crypto.createHash if xxhash-wasm is unavailable.
 */
export async function fastHash(filePath: string): Promise<string> {
  const fileStat = await stat(filePath);
  const fileSize = fileStat.size;

  const fh = await open(filePath, 'r');
  try {
    // Read first 1MB
    const firstBuf = Buffer.alloc(Math.min(CHUNK_SIZE, fileSize));
    await fh.read(firstBuf, 0, firstBuf.length, 0);

    // Read last 1MB
    const lastOffset = Math.max(0, fileSize - CHUNK_SIZE);
    const lastLen = Math.min(CHUNK_SIZE, fileSize);
    const lastBuf = Buffer.alloc(lastLen);
    await fh.read(lastBuf, 0, lastLen, lastOffset);

    // Try xxhash-wasm first, fall back to sha256
    try {
      const xxhash = await import('xxhash-wasm');
      const hasher = await xxhash.default();
      const h = hasher.create64();
      h.update(String(fileSize));
      h.update(new Uint8Array(firstBuf));
      h.update(new Uint8Array(lastBuf));
      return h.digest().toString(16);
    } catch {
      // Fallback to built-in crypto
      const hash = createHash('sha256');
      hash.update(String(fileSize));
      hash.update(firstBuf);
      hash.update(lastBuf);
      return hash.digest('hex').slice(0, 16);
    }
  } finally {
    await fh.close();
  }
}
