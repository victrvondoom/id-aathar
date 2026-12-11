// Baseline: the transparency log before this change (recursive RFC 6962, every root recomputed from all leaves). Kept only for benchmarks.
/**
 * RFC 6962 / RFC 9162 Merkle tree: the public, append-only log of mandate events (hashes only, no
 * personal data). A blockchain's auditability without a blockchain.
 */
import { b64u, concatBytes, sha256 } from '../../packages/core/src/encoding';

const LEAF = new Uint8Array([0]);
const NODE = new Uint8Array([1]);

export async function leafHash(data: Uint8Array): Promise<Uint8Array> {
  return sha256(concatBytes(LEAF, data));
}

async function nodeHash(l: Uint8Array, r: Uint8Array): Promise<Uint8Array> {
  return sha256(concatBytes(NODE, l, r));
}

function largestPow2Below(n: number): number {
  let k = 1;
  while (k * 2 < n) k *= 2;
  return k;
}

async function mth(leaves: Uint8Array[]): Promise<Uint8Array> {
  if (leaves.length === 0) return sha256(new Uint8Array());
  if (leaves.length === 1) return leaves[0]!;
  const k = largestPow2Below(leaves.length);
  return nodeHash(await mth(leaves.slice(0, k)), await mth(leaves.slice(k)));
}

async function path(m: number, leaves: Uint8Array[]): Promise<Uint8Array[]> {
  if (leaves.length <= 1) return [];
  const k = largestPow2Below(leaves.length);
  if (m < k) return [...(await path(m, leaves.slice(0, k))), await mth(leaves.slice(k))];
  return [...(await path(m - k, leaves.slice(k))), await mth(leaves.slice(0, k))];
}

/** Root over pre-computed leaf hashes. */
export async function merkleRoot(leafHashes: Uint8Array[]): Promise<string> {
  return b64u.encode(await mth(leafHashes));
}

export async function inclusionProof(index: number, leafHashes: Uint8Array[]): Promise<string[]> {
  if (index < 0 || index >= leafHashes.length) throw new RangeError('leaf index out of range');
  return (await path(index, leafHashes)).map((h) => b64u.encode(h));
}

/** RFC 9162 §2.1.3.2 inclusion proof verification. */
export async function verifyInclusion(leaf: string, index: number, treeSize: number, proof: string[], root: string): Promise<boolean> {
  if (index >= treeSize || index < 0) return false;
  let fn = index;
  let sn = treeSize - 1;
  let r = b64u.decode(leaf);
  for (const p64 of proof) {
    const p = b64u.decode(p64);
    if (sn === 0) return false;
    if (fn % 2 === 1 || fn === sn) {
      r = await nodeHash(p, r);
      if (fn % 2 === 0) {
        while (fn % 2 === 0 && fn !== 0) {
          fn >>= 1;
          sn >>= 1;
        }
      }
    } else {
      r = await nodeHash(r, p);
    }
    fn >>= 1;
    sn >>= 1;
  }
  return sn === 0 && b64u.encode(r) === root;
}
