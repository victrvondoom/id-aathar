import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import type { Plugin } from 'vite';

/**
 * Emits sw.js with the exact files of this build, so the app opens offline after one visit. The cache version
 * is a hash of every precached file, so any change to the app replaces the old cache on the next visit.
 * Fonts are left out of the precache (dozens of subsets); the service worker caches the ones a page uses.
 */
export function offlineShell(): Plugin {
  const publicDir = new URL('./public/', import.meta.url);
  return {
    name: 'pratinidhi-offline-shell',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const built = Object.entries(bundle).filter(([f]) => !/\.(map|woff2?|ttf)$/.test(f));
      const pub = readdirSync(publicDir).filter((f) => f !== 'sw.js');
      const shell = [...new Set(['/', '/index.html', ...built.map(([f]) => `/${f}`), ...pub.map((f) => `/${f}`)])];
      const h = createHash('sha256');
      for (const [f, chunk] of built) h.update(f).update(chunk.type === 'chunk' ? chunk.code : chunk.source);
      for (const f of pub) h.update(f).update(readFileSync(new URL(f, publicDir)));
      const source = readFileSync(new URL('./sw.js', import.meta.url), 'utf8')
        .replace('__VERSION__', h.digest('hex').slice(0, 16))
        .replace('__SHELL__', JSON.stringify(shell));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}
