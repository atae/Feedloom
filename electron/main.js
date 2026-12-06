// Electron shell: starts the local core and shows it in a window.
import { app, BrowserWindow, Menu, shell, safeStorage, session, nativeImage } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer } from '../core/server.js';

const here = path.dirname(fileURLToPath(import.meta.url));
app.setName('Feedloom');
if (!app.requestSingleInstanceLock()) app.quit();

let win = null;
let core = null;

async function crypt() {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) return null;
  return {
    encrypt: async (s) => 'enc:' + (await safeStorage.encryptStringAsync(s)).toString('base64'),
    decrypt: async (s) => (await safeStorage.decryptStringAsync(Buffer.from(s.slice(4), 'base64'))).result,
  };
}

// Screenshot of the Feedloom window for the designer. The control center (chat drawer, drafts, settings,
// API key fields) and toasts are hidden first, so the model only ever sees the app itself.
async function capture() {
  if (!win) throw new Error('No window');
  const js = (on) => `(() => { const r = document.documentElement; r.classList.toggle('fl-capturing', ${on});
    for (const id of ['fl-control', 'fl-toasts']) { const el = document.getElementById(id); if (el) ${on} ? el.style.setProperty('visibility', 'hidden', 'important') : el.style.removeProperty('visibility'); }
    return new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res))); })()`;
  await win.webContents.executeJavaScript(js(true));
  try {
    let img = await win.webContents.capturePage();
    const { width } = img.getSize();
    if (width > 1568) img = img.resize({ width: 1568, quality: 'good' });
    return img.toPNG();
  } finally {
    await win.webContents.executeJavaScript(js(false)).catch(() => {});
  }
}

async function createWindow() {
  const userData = app.getPath('userData');
  core = await startServer({
    dataDir: path.join(userData, 'data'),
    configDir: path.join(userData, 'config'),
    desktop: true,
    capture,
    crypt: await crypt(),
    openPath: (p) => shell.openPath(p),
  });
  const origin = new URL(core.url).origin;

  win = new BrowserWindow({
    width: 1320, height: 860, minWidth: 760, minHeight: 480,
    title: 'Feedloom', backgroundColor: '#141414', autoHideMenuBar: true, show: false,
    icon: nativeImage.createFromPath(path.join(here, '..', 'build', 'icon.png')),
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: true },
  });
  win.once('ready-to-show', () => win.show());

  // Links from articles and mods open in the system browser; the app window never navigates away.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url) && !url.startsWith(origin)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(origin)) { e.preventDefault(); if (/^https?:\/\//i.test(url)) shell.openExternal(url); }
  });
  win.webContents.on('will-frame-navigate', (e) => {
    // article iframes may not navigate themselves (links open externally via target=_blank)
    if (!e.isMainFrame && e.url && !e.url.startsWith('about:') && !/youtube(-nocookie)?\.com|vimeo\.com/.test(e.url)) e.preventDefault();
  });

  for (let attempt = 1; ; attempt++) {
    try { await win.loadURL(core.url); break; }
    catch (e) { if (attempt >= 3) throw e; await new Promise(r => setTimeout(r, 400 * attempt)); }
  }
  buildMenu(core);
}

function buildMenu(c) {
  const send = (fn) => () => win?.webContents.executeJavaScript(fn).catch(() => {});
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'File', submenu: [
      { label: 'Open Config Folder', click: () => shell.openPath(c.config.dir) },
      { type: 'separator' }, { role: 'quit' }] },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { label: 'View', submenu: [
      { role: 'reload' },
      { label: 'Safe Mode (Base look, no mods)', accelerator: 'CmdOrCtrl+Alt+S', click: send("location.search = new URLSearchParams(location.search).get('safe') === '1' ? '' : '?safe=1'") },
      { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' },
      { role: 'togglefullscreen' }, { role: 'toggleDevTools' }] },
    { label: 'Help', submenu: [{ label: 'Mod & theme reference (AGENTS.md)', click: () => shell.openPath(path.join(c.config.dir, 'AGENTS.md')) }] },
  ]));
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.whenReady().then(() => {
  // No camera/mic/location/etc. for pages; clipboard and fullscreen are fine.
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(['clipboard-sanitized-write', 'fullscreen'].includes(permission)));
  return createWindow();
}).catch((e) => { console.error(e); app.quit(); });
app.on('window-all-closed', () => { core?.close(); app.quit(); });
