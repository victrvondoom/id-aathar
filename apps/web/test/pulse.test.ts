import { describe, expect, it } from 'vitest';
import { ago } from '../src/lib/pulse';

describe('ago: short relative time for the trust-pulse feed', () => {
  const now = Date.parse('2026-12-12T12:00:00.000Z');
  const at = (msAgo: number) => new Date(now - msAgo).toISOString();
  it('uses seconds, minutes, hours, then days, in English and Hindi', () => {
    expect(ago(at(12_000), now, 'en')).toBe('12s ago');
    expect(ago(at(12_000), now, 'hi')).toBe('12 से. पहले');
    expect(ago(at(3 * 60_000), now, 'en')).toBe('3 min ago');
    expect(ago(at(5 * 3_600_000), now, 'en')).toBe('5 h ago');
    expect(ago(at(3 * 86_400_000), now, 'en')).toBe('3 d ago');
    expect(ago(at(3 * 86_400_000), now, 'hi')).toBe('3 दिन पहले');
  });
  it('never shows a negative time for a clock ahead of this device, and nothing for a bad timestamp', () => {
    expect(ago(new Date(now + 30_000).toISOString(), now, 'en')).toBe('0s ago');
    expect(ago('not a date', now, 'en')).toBe('');
  });
});
