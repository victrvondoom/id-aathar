/**
 * Compression with a hard output cap. Every compressed input this code reads (Aadhaar Secure QR, offline QR codes,
 * status lists) comes from someone who may be hostile, and deflate expands up to ~1000:1, so decompression stops
 * as soon as the output passes `maxBytes` instead of buffering a "zip bomb" into memory.
 */
import { concatBytes } from './encoding';
import { ProtocolError } from './errors';

export type CompressionKind = 'gzip' | 'deflate';

export async function compress(bytes: Uint8Array, kind: CompressionKind): Promise<Uint8Array> {
  return new Uint8Array(await new Response(new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new CompressionStream(kind))).arrayBuffer());
}

export async function decompress(bytes: Uint8Array, kind: CompressionKind, maxBytes: number, errorCode = 'compression.too_large'): Promise<Uint8Array> {
  const reader = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream(kind)).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new ProtocolError(errorCode, `Decompressed data exceeds ${maxBytes} bytes`);
    }
    chunks.push(value);
  }
  return concatBytes(...chunks);
}
