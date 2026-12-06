// "Claude Code (your Claude subscription)" provider.
// Runs the user's own, unmodified `claude` CLI in print mode. Feedloom never sees or stores Claude
// credentials: the user signs in to Claude Code themselves (`claude` once in a terminal), and usage
// counts against their own plan. Claude Code gets no built-in tools (no shell, no file access) —
// only Feedloom's designer tools, served by mcp-bridge.cjs.
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
// In a packaged app the bridge is unpacked from app.asar so an external process can run it.
const BRIDGE = path.join(here, 'mcp-bridge.cjs').replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
export const TOOL_PREFIX = 'mcp__feedloom__';

// Desktop launchers often start apps with a minimal PATH, so look in the usual install spots too.
export function findClaude(custom) {
  if (custom) return custom;
  const home = os.homedir();
  const candidates = [
    ...(process.env.PATH || '').split(path.delimiter).map(d => path.join(d, 'claude')),
    path.join(home, '.local', 'bin', 'claude'), path.join(home, '.claude', 'local', 'claude'),
    path.join(home, '.npm-global', 'bin', 'claude'), path.join(home, '.bun', 'bin', 'claude'),
    '/usr/local/bin/claude', '/usr/bin/claude', '/opt/homebrew/bin/claude',
  ];
  return candidates.find(p => { try { fs.accessSync(p, fs.constants.X_OK); return fs.statSync(p).isFile(); } catch { return false; } }) || null;
}

export function claudeStatus(custom) {
  const bin = findClaude(custom);
  if (!bin) return Promise.resolve({ installed: false, loggedIn: false, message: 'Claude Code isn\'t installed (or isn\'t on your PATH). Install it from code.claude.com, then run `claude` once to sign in.' });
  return new Promise((resolve) => {
    execFile(bin, ['auth', 'status'], { timeout: 15000, env: process.env }, (err, stdout) => {
      let j = null; try { j = JSON.parse(stdout); } catch {}
      const method = j?.authMethod;
      const loggedIn = !!method && method !== 'none';
      resolve({ installed: true, path: bin, loggedIn, authMethod: method || 'unknown',
        message: loggedIn ? `Signed in (${method === 'claude.ai' ? 'Claude subscription' : method})` : 'Not signed in. Run `claude` in a terminal once and log in with your Claude account.' });
    });
  });
}

/**
 * Runs one user turn through Claude Code. Yields the same events as the built-in agent loop.
 * state: { claudeSessionId } kept per Feedloom chat so follow-ups continue the same conversation.
 */
export async function* runClaudeCode({ bin, model, system, content, endpoint, sessionId, state, signal, cwd }) {
  const mcp = { mcpServers: { feedloom: {
    type: 'stdio', command: process.execPath, args: [BRIDGE],
    env: { ELECTRON_RUN_AS_NODE: '1', FEEDLOOM_URL: endpoint.url, FEEDLOOM_TOKEN: endpoint.token, FEEDLOOM_SESSION: sessionId },
  } } };
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    '--tools', '', '--strict-mcp-config', '--mcp-config', JSON.stringify(mcp),
    '--allowedTools', 'mcp__feedloom', '--permission-mode', 'dontAsk',
    '--system-prompt', system, '--max-turns', '40'];
  if (model) args.push('--model', model);
  if (state.claudeSessionId) args.push('--resume', state.claudeSessionId);

  fs.mkdirSync(cwd, { recursive: true }); // an empty folder, so no project CLAUDE.md or settings apply
  const child = spawn(bin, args, { cwd, env: { ...process.env }, stdio: ['pipe', 'pipe', 'pipe'] });
  const onAbort = () => child.kill('SIGTERM');
  signal?.addEventListener('abort', onAbort);

  // Images and text go in as one stream-json user message.
  const blocks = content.map(b => (b.type === 'image'
    ? { type: 'image', source: { type: 'base64', media_type: b.mediaType, data: b.data } }
    : { type: 'text', text: b.text }));
  child.stdin.end(JSON.stringify({ type: 'user', message: { role: 'user', content: blocks } }) + '\n');

  let stderr = ''; child.stderr.on('data', d => { stderr += d; if (stderr.length > 20000) stderr = stderr.slice(-20000); });
  const pendingTools = new Map(); // tool_use_id -> name
  let sawResult = false; let buf = '';
  const queue = []; let wake = null; let ended = false;
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => {
    buf += d; let i;
    while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (line) queue.push(line); }
    wake?.();
  });
  const exited = new Promise(r => child.on('close', (code) => { ended = true; wake?.(); r(code); }));
  child.on('error', (e) => { stderr += String(e.message); ended = true; wake?.(); });

  try {
    while (true) {
      if (!queue.length) {
        if (ended) break;
        await new Promise(r => { wake = r; }); wake = null; continue;
      }
      let ev; try { ev = JSON.parse(queue.shift()); } catch { continue; }
      if (ev.session_id) state.claudeSessionId = ev.session_id;
      if (ev.type === 'assistant') {
        for (const b of ev.message?.content || []) {
          if (b.type === 'text' && b.text.trim()) yield { type: 'text', text: b.text };
          if (b.type === 'tool_use') {
            const name = String(b.name || '').replace(TOOL_PREFIX, '');
            pendingTools.set(b.id, name);
            yield { type: 'tool', name, input: summarize(b.input) };
          }
        }
      } else if (ev.type === 'user') {
        for (const b of ev.message?.content || []) {
          if (b.type !== 'tool_result') continue;
          const name = pendingTools.get(b.tool_use_id) || 'tool';
          const text = typeof b.content === 'string' ? b.content : (b.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n');
          yield { type: 'tool_result', name, ok: !b.is_error, summary: (text || (b.is_error ? 'error' : 'ok')).slice(0, 300) };
        }
      } else if (ev.type === 'result') {
        sawResult = true;
        if (ev.is_error || (ev.subtype && ev.subtype !== 'success')) {
          yield { type: 'error', error: friendly(ev.result || ev.subtype || 'Claude Code reported an error', stderr) };
          if (/session|resume|not found/i.test(String(ev.result || ''))) state.claudeSessionId = null;
        } else yield { type: 'done' };
      }
    }
    const code = await exited;
    if (signal?.aborted) { yield { type: 'stopped' }; return; }
    if (!sawResult) {
      state.claudeSessionId = null;
      yield { type: 'error', error: friendly(`Claude Code exited (code ${code}) without a reply.`, stderr) };
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
    if (!ended) child.kill('SIGTERM');
  }
}

function summarize(input = {}) {
  const o = {};
  for (const [k, v] of Object.entries(input || {})) o[k] = typeof v === 'string' && v.length > 80 ? `${v.slice(0, 77)}… (${v.length} chars)` : v;
  return o;
}
function friendly(msg, stderr) {
  const all = `${msg}\n${stderr || ''}`;
  if (/not (logged|signed) in|login|authenticat|\/login|invalid api key|OAuth/i.test(all)) return 'Claude Code isn\'t signed in. Run `claude` in a terminal once, log in with your Claude account, then try again.';
  if (/usage limit|rate limit|limit reached/i.test(all)) return `Your Claude plan's usage limit was reached. ${String(msg).slice(0, 200)}`;
  const tail = String(stderr || '').trim().split('\n').slice(-3).join('\n');
  return tail ? `${msg}\n${tail}` : String(msg);
}
