/**
 * RFC 6962 / RFC 9162 Merkle tree: the public, append-only log of mandate events (hashes only, no
 * personal data). A blockchain's auditability without a blockchain.
 *
 * `MerkleLog` keeps the hash of every complete subtree, so appending a leaf costs O(log n) hashes and the
 * root, an inclusion proof or a consistency proof for any tree size is O(log n) (O(log² n) worst case)
 * instead of re-hashing the whole log on every request. Consistency proofs let anyone who saw an earlier
 * signed tree head check that the log only grew: a registry that rewrites or drops history is caught.
 */
import { b64u, concatBytes, sha256 } from './encoding';

const LEAF = new Uint8Array([0]);
const NODE = new Uint8Array([1]);

export async function leafHash(data: Uint8Array): Promise<Uint8Array> {
  return sha256(concatBytes(LEAF, data));
}

export async function nodeHash(l: Uint8Array, r: Uint8Array): Promise<Uint8Array> {
  return sha256(concatBytes(NODE, l, r));
}

/** Largest power of two strictly below n (n ≥ 2). */
function split(n: number): number {
  let k = 1;
  while (k * 2 < n) k *= 2;
  return k;
}
const isPow2 = (n: number) => n > 0 && (n & (n - 1)) === 0;
const log2 = (n: number) => 31 - Math.clz32(n);

export class MerkleLog {
  /** levels[h][i] = hash of the complete subtree over leaves [i·2^h, (i+1)·2^h). */
  private readonly levels: Uint8Array[][] = [[]];

  get size(): number { return this.levels[0]!.length; }

  /** Leaf hashes must already be RFC 6962 leaf hashes (see `leafHash`). */
  static async from(leafHashes: Uint8Array[]): Promise<MerkleLog> {
    const t = new MerkleLog();
    for (const l of leafHashes) await t.append(l);
    return t;
  }

  leaf(index: number): Uint8Array {
    const l = this.levels[0]![index];
    if (!l) throw new RangeError('leaf index out of range');
    return l;
  }

  leaves(): Uint8Array[] { return this.levels[0]!.slice(); }

  /** Appends a leaf hash; returns its index. Each completed subtree is hashed exactly once, ever. */
  async append(leaf: Uint8Array): Promise<number> {
    const index = this.size;
    this.levels[0]!.push(leaf);
    for (let h = 0, i = index; i % 2 === 1; h++, i = (i - 1) / 2) {
      const row = this.levels[h]!;
      (this.levels[h + 1] ??= []).push(await nodeHash(row[i - 1]!, row[i]!));
    }
    return index;
  }

  /** MTH(D[start : start+n]) for a range the RFC 6962 recursion produces (left parts are aligned, complete subtrees). */
  private async hashRange(start: number, n: number): Promise<Uint8Array> {
    if (n === 0) return sha256(new Uint8Array());
    if (isPow2(n) && start % n === 0) return this.levels[log2(n)]![start / n]!;
    const k = split(n);
    return nodeHash(await this.hashRange(start, k), await this.hashRange(start + k, n - k));
  }

  private check(treeSize: number) {
    if (!Number.isInteger(treeSize) || treeSize < 0 || treeSize > this.size) throw new RangeError('tree size out of range');
  }

  /** Root of the tree made of the first `treeSize` leaves (default: all of them). */
  async root(treeSize = this.size): Promise<string> {
    this.check(treeSize);
    return b64u.encode(await this.hashRange(0, treeSize));
  }

  /** RFC 9162 §2.1.3.1 audit path for leaf `index` in the tree of size `treeSize`. */
  async inclusionProof(index: number, treeSize = this.size): Promise<string[]> {
    this.check(treeSize);
    if (!Number.isInteger(index) || index < 0 || index >= treeSize) throw new RangeError('leaf index out of range');
    const out: Uint8Array[] = [];
    let start = 0, n = treeSize, m = index;
    const right: Uint8Array[] = [];
    // Walk down from the root; siblings are collected top-down and emitted bottom-up.
    while (n > 1) {
      const k = split(n);
      if (m < k) { right.push(await this.hashRange(start + k, n - k)); n = k; }
      else { right.push(await this.hashRange(start, k)); start += k; m -= k; n -= k; }
    }
    for (let i = right.length - 1; i >= 0; i--) out.push(right[i]!);
    return out.map((h) => b64u.encode(h));
  }

  /** RFC 9162 §2.1.4.1 proof that the tree of size `from` is a prefix of the tree of size `to`. */
  async consistencyProof(from: number, to = this.size): Promise<string[]> {
    this.check(to);
    if (!Number.isInteger(from) || from < 1 || from > to) throw new RangeError('consistency range out of order');
    const out: Uint8Array[] = [];
    // SUBPROOF(m, D[start : start+n], b), unrolled; nodes are pushed in the same order the recursion returns them.
    const tail: Uint8Array[] = [];
    let m = from, start = 0, n = to, b = true;
    while (m !== n) {
      const k = split(n);
      if (m <= k) { tail.push(await this.hashRange(start + k, n - k)); n = k; }
      else { tail.push(await this.hashRange(start, k)); m -= k; start += k; n -= k; b = false; }
    }
    if (!b) out.push(await this.hashRange(start, n));
    for (let i = tail.length - 1; i >= 0; i--) out.push(tail[i]!);
    return out.map((h) => b64u.encode(h));
  }
}

/** Root over pre-computed leaf hashes. */
export async function merkleRoot(leafHashes: Uint8Array[]): Promise<string> {
  return (await MerkleLog.from(leafHashes)).root();
}

export async function inclusionProof(index: number, leafHashes: Uint8Array[]): Promise<string[]> {
  if (index < 0 || index >= leafHashes.length) throw new RangeError('leaf index out of range');
  return (await MerkleLog.from(leafHashes)).inclusionProof(index);
}

export async function consistencyProof(from: number, leafHashes: Uint8Array[]): Promise<string[]> {
  return (await MerkleLog.from(leafHashes)).consistencyProof(from);
}

/** RFC 9162 §2.1.3.2 inclusion proof verification. */
export async function verifyInclusion(leaf: string, index: number, treeSize: number, proof: string[], root: string): Promise<boolean> {
  if (!Number.isInteger(index) || !Number.isInteger(treeSize) || index >= treeSize || index < 0 || !Array.isArray(proof) || proof.length > 64) return false;
  let fn = index;
  let sn = treeSize - 1;
  let r: Uint8Array;
  try { r = b64u.decode(leaf); } catch { return false; }
  for (const p64 of proof) {
    let p: Uint8Array;
    try { p = b64u.decode(p64); } catch { return false; }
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

/**
 * RFC 9162 §2.1.4.2: does the tree of size `second` with root `secondRoot` extend the tree of size `first` with
 * root `firstRoot`? A log that rewrote, reordered or dropped any of the first `first` leaves cannot produce a
 * proof that passes.
 */
export async function verifyConsistency(first: number, second: number, firstRoot: string, secondRoot: string, proof: string[]): Promise<boolean> {
  if (!Number.isInteger(first) || !Number.isInteger(second) || first < 1 || first > second || !Array.isArray(proof) || proof.length > 128) return false;
  if (first === second) return proof.length === 0 && firstRoot === secondRoot;
  let path: Uint8Array[];
  try { path = proof.map((p) => b64u.decode(p)); } catch { return false; }
  if (isPow2(first)) {
    try { path = [b64u.decode(firstRoot), ...path]; } catch { return false; }
  }
  if (path.length === 0) return false;
  let fn = first - 1;
  let sn = second - 1;
  while (fn & 1) { fn >>= 1; sn >>= 1; }
  let fr = path[0]!;
  let sr = path[0]!;
  for (const c of path.slice(1)) {
    if (sn === 0) return false;
    if (fn & 1 || fn === sn) {
      fr = await nodeHash(c, fr);
      sr = await nodeHash(c, sr);
      if (!(fn & 1)) while (!(fn & 1) && fn !== 0) { fn >>= 1; sn >>= 1; }
    } else {
      sr = await nodeHash(sr, c);
    }
    fn >>= 1;
    sn >>= 1;
  }
  return sn === 0 && b64u.encode(fr) === firstRoot && b64u.encode(sr) === secondRoot;
}
