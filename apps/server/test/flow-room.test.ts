import { describe, expect, it } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as C from '@pratinidhi/core';
import { createApp } from '../src/app';

const B = 'http://localhost';

async function boot(demo = true, now?: () => Date) {
  const { app } = await createApp({ dataDir: mkdtempSync(join(tmpdir(), 'room-')), rateLimit: false, demo, ...(now ? { now } : {}) });
  return async (path: string, body?: unknown) => {
    const r = await app.request(B + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await r.text(); let json: any = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: r.status, json, headers: r.headers };
  };
}

describe('control room: /api/flow and simulated residents', () => {
  it('an empty server gives a valid, empty snapshot', async () => {
    const call = await boot();
    const r = await call('/api/flow');
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-store');
    const f = C.parseFlow(r.json);
    expect(f).not.toBeNull();
    expect(f!.requests).toEqual([]);
    expect(f!.asks).toEqual([]);
    expect(f!.sim).toMatchObject({ enabled: true, rounds: 0 });
    expect(f!.sources.map((s) => s.id)).toContain('ovse:aravali-kisan-bank');
  });

  it('one full cycle of simulated traffic: every outcome is decided by the real verifier and registry', async () => {
    const call = await boot();
    for (let i = 0; i < 11; i++) {
      const t = await call('/api/demo/traffic', {});
      expect(t.status, JSON.stringify(t.json)).toBe(200);
    }
    const f = C.parseFlow((await call('/api/flow')).json)!;
    expect(f).not.toBeNull();
    const errors = f.sim.events.filter((e) => e.kind === 'sim.error');
    expect(errors, JSON.stringify(errors)).toEqual([]);
    const done = f.requests.filter((r) => r.sim);
    const verified = done.filter((r) => r.status === 'verified');
    const refused = done.filter((r) => r.status === 'refused');
    expect(verified.length).toBeGreaterThanOrEqual(4);
    // Every refusal is the verifier's own code, not one the simulator wrote.
    expect(new Set(refused.map((r) => r.error))).toEqual(new Set(['status.revoked', 'scope.purpose', 'presence.missing', 'status.exhausted']));
    expect(verified.some((r) => r.actor === 'self') && verified.some((r) => r.actor === 'delegate')).toBe(true);
    // The fake KYC request was stopped on the phone and never presented.
    expect(f.sim.blocked_on_phone).toBe(1);
    expect(f.requests.find((r) => r.source === 'scam')?.status).toBe('waiting');
    // The ledger is the transparency log: grants, uses and the cancelled letter.
    expect(new Set(f.ledger.map((l) => l.status))).toEqual(new Set(['granted', 'used', 'void']));
    expect(f.ledger.every((l) => l.label === null || l.label.endsWith('(simulated)'))).toBe(true);
    expect(f.tree.size).toBe(f.ledger.length);
    expect(f.counters.presentations_verified).toBe(verified.length);
    expect(f.counters.presentations_refused).toBe(refused.length);
    // The co-sign question waits for a person.
    expect(f.asks).toHaveLength(1);
    expect(f.asks[0]).toMatchObject({ kind: 'cosign', sim: true, answered: 0, of: 1, purpose: 'banking.high_value_withdrawal' });
    // No identifiers or claim values in the snapshot.
    const text = JSON.stringify(f);
    expect(text).not.toMatch(/did:jwk|urn:pratinidhi:mandate|eyJ|Kamla Devi|xxxx-xxxx/);
  });

  it('answering a simulated co-sign question signs a real approval; the bank then verifies the withdrawal', async () => {
    const call = await boot();
    for (let i = 0; i < 4; i++) await call('/api/demo/traffic', {});
    const ask = C.parseFlow((await call('/api/flow')).json)!.asks[0]!;
    expect(ask.id).toBeTruthy();
    const r = await call(`/api/demo/traffic/asks/${ask.id}`, { decision: 'approve' });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(r.json).toMatchObject({ decision: 'approve', verified: true });
    const f = C.parseFlow((await call('/api/flow')).json)!;
    expect(f.asks).toEqual([]);
    expect(f.sim.events.some((e) => e.kind === 'cosign.approved')).toBe(true);
    // A question can be answered once.
    expect((await call(`/api/demo/traffic/asks/${ask.id}`, { decision: 'approve' })).json.error).toBe('ask.unknown');
  });

  it('declining leaves the withdrawal unattempted', async () => {
    const call = await boot();
    for (let i = 0; i < 4; i++) await call('/api/demo/traffic', {});
    const ask = C.parseFlow((await call('/api/flow')).json)!.asks[0]!;
    const r = await call(`/api/demo/traffic/asks/${ask.id}`, { decision: 'decline' });
    expect(r.json).toMatchObject({ decision: 'decline', verified: false });
    const f = C.parseFlow((await call('/api/flow')).json)!;
    expect(f.counters.presentations_verified).toBe(f.requests.filter((x) => x.status === 'verified').length);
    expect(f.requests.filter((x) => x.purpose === 'banking.high_value_withdrawal').every((x) => x.status === 'waiting')).toBe(true);
  });

  it('a question nobody answers expires on the server and is forgotten by the simulated family', async () => {
    let t = Date.now();
    const call = await boot(true, () => new Date(t));
    for (let i = 0; i < 4; i++) await call('/api/demo/traffic', {});
    expect(C.parseFlow((await call('/api/flow')).json)!.sim.open_asks).toBe(1);
    t += 2 * 3600_000;
    await call('/api/demo/traffic', {});
    const f = C.parseFlow((await call('/api/flow')).json)!;
    expect(f.asks).toEqual([]);
    expect(f.sim.open_asks).toBe(0);
  });

  it('is refused when demo mode is off; answers must be approve or decline', async () => {
    const off = await boot(false);
    expect((await off('/api/demo/traffic', {})).status).toBe(403);
    expect((await off('/api/flow')).json.sim.enabled).toBe(false);
    const on = await boot();
    expect((await on('/api/demo/traffic/asks/nope', { decision: 'maybe' })).status).toBe(400);
  });

  it('parseFlow rejects malformed snapshots', () => {
    expect(C.parseFlow(null)).toBeNull();
    expect(C.parseFlow({ at: 'x' })).toBeNull();
    expect(C.describeRefusal('scope.purpose').en).toMatch(/purpose/);
    expect(C.describeRefusal('constructor').en).toBe('constructor');
    expect(C.describeRefusal(null).en).toBe('Refused');
  });
});
