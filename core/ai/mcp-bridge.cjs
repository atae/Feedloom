#!/usr/bin/env node
// Minimal MCP stdio server that exposes Feedloom's designer tools to Claude Code.
// Claude Code starts this process (via --mcp-config); every tool call is forwarded to the running
// Feedloom core over its local token-protected API, so validation, guards and undo all still apply.
// No dependencies on purpose: it runs from inside the packaged app with Electron's built-in Node.
'use strict';

const BASE = process.env.FEEDLOOM_URL;
const TOKEN = process.env.FEEDLOOM_TOKEN;
const SESSION = process.env.FEEDLOOM_SESSION || 'default';

async function core(method, path, body) {
  const res = await fetch(BASE + path, {
    method, headers: { 'x-feedloom-token': TOKEN, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
  return json;
}

function send(msg) { process.stdout.write(JSON.stringify(msg) + '\n'); }

async function handle(msg) {
  const { id, method, params } = msg;
  if (id === undefined) return; // notifications (e.g. notifications/initialized) need no reply
  try {
    if (method === 'initialize') {
      return send({ jsonrpc: '2.0', id, result: {
        protocolVersion: params?.protocolVersion || '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'feedloom', version: '1.0.0' },
      } });
    }
    if (method === 'ping') return send({ jsonrpc: '2.0', id, result: {} });
    if (method === 'tools/list') {
      const { tools } = await core('GET', '/api/ai/tools');
      return send({ jsonrpc: '2.0', id, result: { tools: tools.map(t => ({ name: t.name, description: t.description, inputSchema: t.schema })) } });
    }
    if (method === 'tools/call') {
      try {
        const r = await core('POST', '/api/ai/tool', { sessionId: SESSION, name: params.name, input: params.arguments || {} });
        const content = r.content.map(b => (b.type === 'image' ? { type: 'image', data: b.data, mimeType: b.mediaType } : { type: 'text', text: b.text }));
        return send({ jsonrpc: '2.0', id, result: { content, isError: !!r.isError } });
      } catch (e) {
        return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: String(e.message || e) }], isError: true } });
      }
    }
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
  } catch (e) {
    send({ jsonrpc: '2.0', id, error: { code: -32603, message: String(e.message || e) } });
  }
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (!line) continue;
    let msg; try { msg = JSON.parse(line); } catch { continue; }
    handle(msg);
  }
});
process.stdin.on('end', () => process.exit(0));
