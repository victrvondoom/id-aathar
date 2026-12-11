/**
 * HTTP-layer defences: which Host names the server answers to (Host-header injection, DNS rebinding), who the
 * client is behind proxies (rate-limit keys), fixed-window rate limits that cannot be reset by flooding, and
 * bounded, expiring maps so no unauthenticated request can grow server memory or the state file without limit.
 */

// ---------------------------------------------------------------- Host policy
export interface HostPolicy {
  /** The canonical origin, when PUBLIC_ORIGIN is set: every URL the server signs uses it. */
  publicOrigin?: string;
  /** Is this Host header value one the server answers to? */
  allowed(host: string): boolean;
  /** Origin to put in signed URLs (response_uri, request_uri, status list URI). Never taken from an unchecked Host. */
  base(requestUrl: string): string;
  /** Origins a browser may legitimately send in `Origin` for this request. */
  sameOrigin(origin: string, requestUrl: string): boolean;
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

function splitHost(host: string): { name: string; port: string } {
  const h = host.trim().toLowerCase();
  if (h.startsWith('[')) {
    const end = h.indexOf(']');
    if (end < 0) return { name: '', port: '' };
    return { name: h.slice(0, end + 1), port: h.slice(end + 1).replace(/^:/, '') };
  }
  const i = h.lastIndexOf(':');
  return i < 0 ? { name: h.replace(/\.$/, ''), port: '' } : { name: h.slice(0, i).replace(/\.$/, ''), port: h.slice(i + 1) };
}

/**
 * Without PUBLIC_ORIGIN the server answers only to loopback names (any port) and the names in ALLOWED_HOSTS, and
 * builds URLs from the (checked) Host. With PUBLIC_ORIGIN, URLs always use that origin, whatever the Host says.
 * A page on attacker.example that rebinds its DNS to 127.0.0.1 still sends `Host: attacker.example` and is refused.
 */
export function hostPolicy(opts: { publicOrigin?: string; allowedHosts?: string[] } = {}): HostPolicy {
  let publicOrigin: string | undefined;
  if (opts.publicOrigin) {
    const u = new URL(opts.publicOrigin);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error(`PUBLIC_ORIGIN must be an http(s) origin, got ${opts.publicOrigin}`);
    if ((u.pathname !== '/' && u.pathname !== '') || u.search || u.hash || u.username || u.password) throw new Error('PUBLIC_ORIGIN must be an origin only (scheme://host[:port])');
    publicOrigin = u.origin;
  }
  const exact = new Set<string>();
  const names = new Set<string>();
  for (const raw of opts.allowedHosts ?? []) {
    const h = raw.trim().toLowerCase();
    if (!h) continue;
    if (h === '*' || h.includes('/') || h.includes('*')) throw new Error(`ALLOWED_HOSTS takes host names (optionally host:port), not patterns: ${raw}`);
    const { name, port } = splitHost(h);
    if (port) exact.add(`${name}:${port}`); else names.add(name);
  }
  if (publicOrigin) exact.add(new URL(publicOrigin).host), names.add(new URL(publicOrigin).hostname);
  return {
    publicOrigin,
    allowed(host) {
      if (!host || host.length > 255) return false;
      const { name, port } = splitHost(host);
      if (!name || (port && !/^\d{1,5}$/.test(port))) return false;
      return LOOPBACK.has(name) || names.has(name) || exact.has(port ? `${name}:${port}` : name);
    },
    base(requestUrl) {
      return publicOrigin ?? new URL(requestUrl).origin;
    },
    sameOrigin(origin, requestUrl) {
      return origin === new URL(requestUrl).origin || (!!publicOrigin && origin === publicOrigin);
    },
  };
}

// ---------------------------------------------------------------- Client address
/**
 * The address to rate-limit. With `trustedHops` = N reverse proxies in front (TRUST_PROXY=N), the client is the
 * N-th X-Forwarded-For entry from the right: each proxy appends the address it saw, so entries further left were
 * written by the client and are worthless. IPv6 clients are grouped by /64, the block one subscriber controls.
 */
export function clientAddress(xff: string | undefined, socketAddress: string | undefined, trustedHops: number): string {
  let ip = socketAddress ?? '';
  if (trustedHops > 0 && xff) {
    const hops = xff.split(',').map((x) => x.trim()).filter(Boolean);
    if (hops.length) ip = hops[Math.max(0, hops.length - trustedHops)]!;
  }
  return normaliseIp(ip) || 'unknown';
}

export function normaliseIp(raw: string): string {
  let ip = raw.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  if (mapped) return mapped[1]!;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(ip)) return ip;
  if (!ip.includes(':')) return ip.slice(0, 64);
  ip = ip.split('%')[0]!; // zone id
  const [head, tail] = ip.split('::') as [string, string | undefined];
  const h = head ? head.split(':') : [];
  const t = tail !== undefined && tail ? tail.split(':') : [];
  const full = tail === undefined ? h : [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t];
  return `${full.slice(0, 4).map((x) => (x || '0').replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

// ---------------------------------------------------------------- Bounded, expiring map
export interface BoundedOpts<V> {
  /** Most entries kept; beyond it the oldest (least recently set) entries are dropped. */
  max: number;
  /** Default time to live, ms. */
  ttlMs: number;
  now: () => number;
  /** Optional size budget: weigh(v) summed over entries stays ≤ maxWeight (oldest dropped first). */
  weigh?: (v: V) => number;
  maxWeight?: number;
}

/**
 * A Map whose entries expire and whose size is capped. `get`/`has` never return an expired entry; `set` moves the
 * key to the back (most recent), sweeps expired entries and evicts from the front when over budget.
 */
export class BoundedMap<K, V> extends Map<K, V> {
  private expiry = new Map<K, number>();
  private weight = 0;
  private lastSweep = 0;
  constructor(private readonly o: BoundedOpts<V>) { super(); }

  override set(key: K, value: V, ttlMs?: number): this {
    if (super.has(key)) this.delete(key);
    super.set(key, value);
    this.expiry.set(key, this.o.now() + (ttlMs ?? this.o.ttlMs));
    if (this.o.weigh) this.weight += this.o.weigh(value);
    this.trim();
    return this;
  }
  override get(key: K): V | undefined {
    const e = this.expiry.get(key);
    if (e !== undefined && e <= this.o.now()) { this.delete(key); return undefined; }
    return super.get(key);
  }
  override has(key: K): boolean { return this.get(key) !== undefined; }
  override delete(key: K): boolean {
    if (!super.has(key)) return false;
    if (this.o.weigh) this.weight -= this.o.weigh(super.get(key) as V);
    this.expiry.delete(key);
    return super.delete(key);
  }
  override clear(): void { this.expiry.clear(); this.weight = 0; super.clear(); }
  /** When `key` stops being returned (ms epoch), or undefined. */
  expiresAt(key: K): number | undefined { return this.expiry.get(key); }
  /** Re-weigh after mutating a value in place. */
  touch(key: K, value: V, oldWeight: number) { if (this.o.weigh && super.has(key)) { this.weight += this.o.weigh(value) - oldWeight; this.trim(); } }
  get totalWeight() { return this.weight; }
  /** Drop every expired entry. Cheap to call often: it runs at most once a second unless forced. */
  sweep(force = false) {
    const t = this.o.now();
    if (!force && t - this.lastSweep < 1000) return;
    this.lastSweep = t;
    for (const [k, e] of this.expiry) if (e <= t) this.delete(k);
  }
  /** Entries that have not expired (iteration of the Map itself may still include not-yet-swept ones). */
  live(): Array<[K, V]> { this.sweep(true); return [...super.entries()]; }
  private trim() {
    const over = () => super.size > this.o.max || (this.o.maxWeight !== undefined && this.weight > this.o.maxWeight);
    if (!over()) return;
    this.sweep(true);
    for (const k of super.keys()) { if (!over()) break; this.delete(k); }
  }
}

// ---------------------------------------------------------------- Rate limiting
/**
 * Fixed one-minute windows per (scope, client). The table is bounded: expired windows are swept, and when it is
 * full the oldest windows go first. It is never cleared wholesale (which used to let a flood of fresh addresses
 * reset everyone's counters, the attacker's included).
 */
export class RateLimiter {
  private readonly buckets: BoundedMap<string, { n: number; reset: number }>;
  constructor(private readonly now: () => number = Date.now, max = 100_000) {
    this.buckets = new BoundedMap({ max, ttlMs: 60_000, now });
  }
  /** Counts one hit; returns seconds to wait when over `max` per minute, else 0. */
  hit(key: string, max: number): number {
    const t = this.now();
    const b = this.buckets.get(key);
    if (!b) { this.buckets.set(key, { n: 1, reset: t + 60_000 }); return 0; }
    b.n += 1;
    return b.n > max ? Math.max(1, Math.ceil((b.reset - t) / 1000)) : 0;
  }
  get size() { return this.buckets.size; }
}

// ---------------------------------------------------------------- One-time codes
/** Uniform 6-digit code (rejection sampling: no modulo bias). */
export function sixDigitCode(): string {
  const buf = new Uint32Array(1);
  const limit = Math.floor(0x1_0000_0000 / 1_000_000) * 1_000_000;
  for (;;) {
    crypto.getRandomValues(buf);
    if (buf[0]! < limit) return String(buf[0]! % 1_000_000).padStart(6, '0');
  }
}

/** Constant-time comparison of two equal-length byte strings. */
export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i]! ^ b[i]!;
  return d === 0;
}

export function maskMobile(m: string): string {
  const d = m.replace(/\D/g, '');
  return d.length >= 4 ? `${'•'.repeat(Math.max(0, d.length - 4))}${d.slice(-4)}` : '••••';
}
