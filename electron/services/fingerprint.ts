// Sampled content fingerprint: fast even for 50 GB files, and independent of the file name.
// SHA-256 over: file size + 24 chunks of 64 KiB taken at evenly spaced offsets (first and last chunk always included).
// Two copies with identical bytes always match; re-encodes, different cuts or different releases almost never do.
import { open } from 'node:fs/promises';
import { createHash } from 'node:crypto';

export const FP_CHUNK = 64 * 1024;
export const FP_SAMPLES = 24;

export async function sampledFingerprint(path: string): Promise<{ fingerprint: string; size: number }> {
  const fh = await open(path, 'r');
  try {
    const { size } = await fh.stat();
    const hash = createHash('sha256');
    hash.update(`svw1:${size}:`);
    const buf = Buffer.alloc(FP_CHUNK);
    if (size <= FP_CHUNK * FP_SAMPLES) {
      // small file: hash everything
      let pos = 0;
      while (pos < size) {
        const { bytesRead } = await fh.read(buf, 0, FP_CHUNK, pos);
        if (!bytesRead) break;
        hash.update(buf.subarray(0, bytesRead));
        pos += bytesRead;
      }
    } else {
      const span = size - FP_CHUNK;
      for (let i = 0; i < FP_SAMPLES; i++) {
        const off = Math.floor((span * i) / (FP_SAMPLES - 1));
        const { bytesRead } = await fh.read(buf, 0, FP_CHUNK, off);
        hash.update(buf.subarray(0, bytesRead));
      }
    }
    return { fingerprint: hash.digest('hex').slice(0, 40), size };
  } finally {
    await fh.close();
  }
}
