/**
 * Seeded fuzzer: every endpoint gets hundreds of hostile requests (random JSON near-misses, corrupted JSON,
 * prototype-pollution payloads, path-traversal and unicode path params, junk Authorization headers).
 * Invariants: never a 5xx, every non-2xx is the JSON error shape, Object.prototype is never polluted.
 * Reproduce a failure with FUZZ_SEED=<seed> (printed on failure); scale with FUZZ_RUNS.
 */
import { describe, expect, it } from 'vitest';
import { CONTRACT, ERROR_CODE, LIVE, boot, randomBody, randomJson, rng } from './harness';

const SEED = Number(process.env.FUZZ_SEED ?? 20261209);
const RUNS = Number(process.env.FUZZ_RUNS ?? 60);
const PARAMS = ['x', '..', '%2e%2e', '%00', 'a'.repeat(3000), '🙂', '%F0%9F%99%82', 'ovse:apollo-hospitals', '__proto__', 'constructor', '%', '%zz', '-1', '0'];

describe(`API fuzz (seed ${SEED}, ${RUNS} runs/route)`, async () => {
  const { send } = await boot();
  const check = (label: string, r: { status: number; json: any; text: string }) => {
    expect(r.status, `${label} → ${r.status} ${r.text.slice(0, 300)}`).toBeLessThan(500);
    if (r.status >= 400 && r.status !== 429) {
      expect(r.json, `${label}: non-JSON error ${r.text.slice(0, 100)}`).toBeTypeOf('object');
      expect(r.json.error, label).toMatch(ERROR_CODE);
      expect(r.json.message ?? '', label).toBeTypeOf('string');
    }
  };

  it.each(CONTRACT.filter((c) => c.method === 'POST'))('POST $path survives random bodies', async ({ path, sample }) => {
    const r = rng(SEED ^ [...path].reduce((h, ch) => Math.imul(h, 31) + ch.charCodeAt(0), 7));
    for (let i = 0; i < RUNS; i++) {
      const body = randomBody(r);
      const headers: Record<string, string> = { 'content-type': r.next() < 0.9 ? 'application/json' : r.pick(['application/json; charset=utf-8', 'APPLICATION/JSON', 'text/plain', '']) };
      if (r.next() < 0.3) headers.authorization = r.pick(['Bearer ', 'Bearer x', 'Basic Zm9vOmJhcg==', 'Bearer ' + 'A'.repeat(5000), 'bearer a.b.c']);
      check(`[seed ${SEED} i=${i}] POST ${sample} ${body.slice(0, 120)}`, await send('POST', sample, { body, headers }));
    }
  });

  it.each(CONTRACT.filter((c) => c.path.includes(':')))('$method $path survives hostile path params', async ({ method, path }) => {
    for (const p of PARAMS) {
      const url = path.replace(/:[A-Za-z]+(?=\/|$)/g, p);
      check(`${method} ${url.slice(0, 120)}`, await send(method, url, method === 'POST' ? { json: {} } : {}));
    }
  });

  it('GET endpoints survive hostile query strings', async () => {
    const r = rng(SEED);
    for (const { sample } of CONTRACT.filter((c) => c.method === 'GET')) {
      for (let i = 0; i < 10; i++) {
        const v = encodeURIComponent(String(JSON.stringify(randomJson(r))));
        check(`GET ${sample}?auth=…`, await send('GET', `${sample}?auth=${v}&auth=${v}&${'q'.repeat(r.int(50))}=1`));
      }
    }
  });

  it('nothing pollutes Object.prototype', () => {
    expect(({} as any).polluted).toBeUndefined();
    expect(Object.prototype.hasOwnProperty('polluted')).toBe(false);
  });

  it.skipIf(LIVE)('server is still healthy and consistent after the barrage', async () => {
    expect((await send('GET', '/api/health')).json.ok).toBe(true);
    const log = (await send('GET', '/api/status/log')).json;
    expect(log.tree_size).toBeTypeOf('number');
  });
});
