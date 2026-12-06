#!/usr/bin/env node
// Feedloom as a server for your other devices (the phone web app).
//
//   node bin/feedloom-server.js set-password        set or change the login password
//   node bin/feedloom-server.js [--port 8787] [--host 127.0.0.1] [--data DIR] [--config DIR] [--allow-host name]
//
// Listens on 127.0.0.1 by default: put HTTPS in front of it, e.g. `tailscale serve --bg 8787`.
// See docs/server.md.
import path from 'node:path';
import os from 'node:os';
import readline from 'node:readline';
import { Writable } from 'node:stream';
import { startServer } from '../core/server.js';
import { Auth } from '../core/auth.js';

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : def; };
const all = (name) => args.flatMap((a, i) => (a === `--${name}` ? [args[i + 1]] : []));
const home = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
const root = path.join(home, 'feedloom-server');
const dataDir = path.resolve(opt('data', process.env.FEEDLOOM_DATA || path.join(root, 'data')));
const configDir = path.resolve(opt('config', process.env.FEEDLOOM_CONFIG || path.join(root, 'config')));

if (args[0] === 'set-password') {
  const auth = new Auth(dataDir);
  const pw = process.env.FEEDLOOM_PASSWORD || await ask('New password: ');
  try { auth.setPassword(pw); } catch (e) { console.error(e.message); process.exit(1); }
  console.log(`Password saved in ${dataDir}. Every device has been signed out.`);
  process.exit(0);
}

const auth = new Auth(dataDir);
if (!auth.hasPassword()) {
  if (process.env.FEEDLOOM_PASSWORD) auth.setPassword(process.env.FEEDLOOM_PASSWORD);
  else { console.error('No password yet. Run: node bin/feedloom-server.js set-password'); process.exit(1); }
}
const s = await startServer({
  dataDir, configDir, serverMode: true,
  host: opt('host', process.env.FEEDLOOM_HOST || '127.0.0.1'),
  port: Number(opt('port', process.env.FEEDLOOM_PORT || 8787)),
  allowedHosts: all('allow-host').length ? all('allow-host') : null,
});
console.log(`Feedloom server on http://${opt('host', '127.0.0.1')}:${s.port}  (data: ${dataDir}, config: ${configDir})`);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { s.close(); process.exit(0); });

function ask(q) {
  // read a line without echoing it
  let muted = false;
  const out = new Writable({ write(chunk, enc, cb) { if (!muted) process.stdout.write(chunk, enc); cb(); } });
  const rl = readline.createInterface({ input: process.stdin, output: out, terminal: true });
  return new Promise((resolve) => { rl.question(q, (a) => { rl.close(); process.stdout.write('\n'); resolve(a); }); muted = true; });
}
