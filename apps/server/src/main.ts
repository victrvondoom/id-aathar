import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import type { Server } from 'node:http';
import { resolve } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { createApp } from './app';

const root = resolve(import.meta.dirname, '../../..');
// PRATINIDHI_RATE_LIMIT=0 is for API test rigs only (`npm run test:api:live`); never set it on a reachable host.
const rateLimit = process.env.PRATINIDHI_RATE_LIMIT !== '0';
if (!rateLimit) console.warn('[pratinidhi] WARNING: rate limiting is OFF (PRATINIDHI_RATE_LIMIT=0) — test rigs only');
const hostname = process.env.HOST ?? '127.0.0.1';
if (!['127.0.0.1', 'localhost', '::1'].includes(hostname) && !process.env.PUBLIC_ORIGIN && !process.env.ALLOWED_HOSTS) {
  console.warn('[pratinidhi] Listening beyond loopback without PUBLIC_ORIGIN or ALLOWED_HOSTS: requests by any other host name get 421.');
}
const { app, flush } = await createApp({ dataDir: process.env.DATA_DIR ?? resolve(root, 'data'), rateLimit });
const web = resolve(root, 'apps/web/dist');
if (existsSync(web)) {
  app.use('/*', serveStatic({ root: web }));
  app.get('*', (c) => c.html(readFileSync(resolve(web, 'index.html'), 'utf8')));
}
const port = Number(process.env.PORT ?? 8787);
const server = serve({ fetch: app.fetch, port, hostname }, () => console.log(`Pratinidhi on ${process.env.PUBLIC_ORIGIN ?? `http://localhost:${port}`}`)) as Server;
// Slow clients (slowloris): headers must arrive within 10 s and a whole request within 30 s.
server.headersTimeout = 10_000;
server.requestTimeout = 30_000;
server.keepAliveTimeout = 5_000;
// Requests Node rejects before the app sees them (oversized request line or headers, malformed HTTP) still get
// the API's JSON error shape instead of an empty body. The connection is closed: its framing cannot be trusted.
server.on('clientError', (err: NodeJS.ErrnoException, socket) => {
  if (!socket.writable) return socket.destroy();
  const tooLarge = err.code === 'HPE_HEADER_OVERFLOW';
  const body = JSON.stringify(tooLarge ? { error: 'request.headers_too_large', message: 'Request line or headers too large' } : { error: 'request.malformed', message: 'Malformed HTTP request' });
  socket.end(`HTTP/1.1 ${tooLarge ? '431 Request Header Fields Too Large' : '400 Bad Request'}\r\ncontent-type: application/json\r\ncontent-length: ${Buffer.byteLength(body)}\r\ncache-control: no-store\r\nx-content-type-options: nosniff\r\nconnection: close\r\n\r\n${body}`);
});

// Graceful shutdown: stop accepting connections, let in-flight requests finish, write the state file, exit.
let stopping = false;
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    console.log(`[pratinidhi] ${signal}: finishing requests and saving state`);
    setTimeout(() => process.exit(1), 10_000).unref();
    server.close(() => { void flush().finally(() => process.exit(0)); });
    server.closeIdleConnections();
  });
}
