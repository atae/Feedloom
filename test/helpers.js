// Shared test helpers: temp folders, a local feed server and a started Feedloom core.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { startServer } from '../core/server.js';

export function tmpDir(prefix = 'feedloom-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export const RSS = (n = 3, { title = 'Fixture Feed', prefix = 'Post' } = {}) => `<?xml version="1.0"?>
<rss version="2.0"><channel><title>${title}</title><link>http://127.0.0.1/</link>
${Array.from({ length: n }, (_, i) => `<item><title>${prefix} ${i + 1}</title><link>http://127.0.0.1/p/${i + 1}</link>
<guid>${prefix}-${i + 1}</guid><pubDate>${new Date(Date.UTC(2026, 0, 1 + i)).toUTCString()}</pubDate>
<description>&lt;p&gt;Body of ${prefix.toLowerCase()} ${i + 1} about lanterns&lt;/p&gt;&lt;img src="/img/${i + 1}.png"&gt;</description></item>`).join('\n')}
</channel></rss>`;

/** A tiny HTTP server for feeds and pages. routes: { '/path': string | (req, res) => void } */
export async function fixtureServer(routes) {
  const server = http.createServer((req, res) => {
    const r = routes[new URL(req.url, 'http://x').pathname];
    if (typeof r === 'function') return r(req, res);
    if (r == null) { res.writeHead(404); return res.end('nope'); }
    res.writeHead(200, { 'content-type': r.trimStart().startsWith('<?xml') ? 'application/rss+xml' : 'text/html' });
    res.end(r);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, url: (p) => base + p, close: () => new Promise(r => { server.closeAllConnections?.(); server.close(r); }) };
}

/** Start a Feedloom core in temp folders and return a small API client for it. */
export async function startCore(opts = {}) {
  const root = tmpDir();
  const core = await startServer({ dataDir: path.join(root, 'data'), configDir: path.join(root, 'config'), token: 'testtoken', ...opts });
  const base = `http://127.0.0.1:${core.port}`;
  const call = async (method, p, body, headers = {}) => {
    const res = await fetch(base + p, { method, headers: { 'x-feedloom-token': 'testtoken', ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    if (!res.ok) throw Object.assign(new Error(data?.error || `${res.status}`), { status: res.status });
    return data;
  };
  return {
    core, root, base,
    get: (p, h) => call('GET', p, undefined, h), post: (p, b = {}) => call('POST', p, b), patch: (p, b = {}) => call('PATCH', p, b),
    put: (p, b = {}) => call('PUT', p, b), del: (p) => call('DELETE', p), raw: (p, init) => fetch(base + p, init),
    close: () => { core.close(); fs.rmSync(root, { recursive: true, force: true }); },
  };
}
