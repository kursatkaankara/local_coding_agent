import { app, BrowserWindow, dialog, ipcMain, Menu, shell, nativeTheme } from 'electron';
import path from 'node:path';
import { CoreApp } from '../core/app';
import { startServer, type ServerHandle } from '../server/server';
import { loadShellEnv } from '../core/shellenv';

declare const __APP_VERSION__: string;

let core: CoreApp | null = null;
let server: ServerHandle | null = null;
let mainWindow: BrowserWindow | null = null;

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: 'appMenu' as const }] : []),
    {
      label: 'Dosya',
      submenu: [
        { label: 'Proje Aç…', accelerator: 'CmdOrCtrl+O', click: () => mainWindow?.webContents.send('menu', 'open-project') },
        { label: 'Yeni Sohbet', accelerator: 'CmdOrCtrl+N', click: () => mainWindow?.webContents.send('menu', 'new-chat') },
        { type: 'separator' },
        { label: 'Ayarlar…', accelerator: 'CmdOrCtrl+,', click: () => mainWindow?.webContents.send('menu', 'settings') },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'Görünüm',
      submenu: [
        { role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [
        { label: 'Ollama İndir', click: () => shell.openExternal('https://ollama.com/download') },
        { label: 'LM Studio İndir', click: () => shell.openExternal('https://lmstudio.ai') },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
  if (!server) return;
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 960,
    minHeight: 600,
    title: 'Local Coding Agent',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 16, y: 16 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0e0f13' : '#0e0f13',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  mainWindow.once('ready-to-show', () => mainWindow?.show());
  mainWindow.loadURL(server.url);
  const origin = `http://127.0.0.1:${server.port}`;
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(origin)) {
      e.preventDefault();
      if (/^https?:/.test(url)) shell.openExternal(url);
    }
  });
  mainWindow.on('closed', () => { mainWindow = null; });
}

ipcMain.handle('pick-folder', async () => {
  const r = await dialog.showOpenDialog(mainWindow!, {
    properties: ['openDirectory', 'createDirectory'],
    title: 'Proje klasörünü seç',
    buttonLabel: 'Aç',
  });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('open-external', (_e, url: string) => {
  if (/^https?:\/\//.test(url)) shell.openExternal(url);
});
ipcMain.handle('reveal', (_e, p: string) => { shell.showItemInFolder(p); });
ipcMain.handle('open-path', (_e, p: string) => shell.openPath(p));

app.on('second-instance', () => {
  if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.focus(); }
});

// Smoke test mode for CI: start, render the UI, report and quit.
const SMOKE = !!process.env.LCA_SMOKE_TEST;
if (SMOKE) app.setPath('userData', path.join(app.getPath('temp'), `lca-smoke-${process.pid}`));

app.whenReady().then(async () => {
  await loadShellEnv();
  core = new CoreApp(app.getPath('userData'), typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : app.getVersion());
  core.init();
  server = await startServer(core, { staticDir: path.join(__dirname, 'renderer') });
  buildMenu();
  createWindow();
  if (SMOKE && mainWindow) {
    const win = mainWindow;
    const timeout = setTimeout(() => { console.log('SMOKE_FAIL timeout'); app.exit(1); }, 30000);
    win.webContents.once('did-finish-load', async () => {
      await new Promise((r) => setTimeout(r, 3000));
      const ok = await win.webContents.executeJavaScript(
        `JSON.stringify({ app: !!document.querySelector('.app'), sidebar: !!document.querySelector('.sidebar'), composer: !!document.querySelector('.composer textarea'), modal: document.querySelector('.modal h2')?.textContent ?? null, conn: !document.querySelector('.conn-banner') })`,
      );
      console.log('SMOKE_RESULT', ok);
      const r = JSON.parse(ok);
      clearTimeout(timeout);
      console.log(r.app && r.sidebar && r.composer && r.conn ? 'SMOKE_OK' : 'SMOKE_FAIL');
      app.exit(r.app && r.sidebar && r.composer && r.conn ? 0 : 1);
    });
  }
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  core?.shutdown();
  server?.close();
});
