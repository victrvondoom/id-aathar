import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { resolve } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { createApp } from './app';

const root = resolve(import.meta.dirname, '../../..');
const { app } = await createApp({ dataDir: process.env.DATA_DIR ?? resolve(root, 'data') });
const web = resolve(root, 'apps/web/dist');
if (existsSync(web)) {
  app.use('/*', serveStatic({ root: web }));
  app.get('*', (c) => c.html(readFileSync(resolve(web, 'index.html'), 'utf8')));
}
const port = Number(process.env.PORT ?? 8787);
serve({ fetch: app.fetch, port, hostname: process.env.HOST ?? '127.0.0.1' }, () => console.log(`Pratinidhi on http://localhost:${port}`));
