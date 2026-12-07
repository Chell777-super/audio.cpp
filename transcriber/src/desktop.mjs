import { app, BrowserWindow, dialog, Menu, nativeTheme } from 'electron';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { startTranscriber } from './server.mjs';

let window;
let service;
const mac = process.platform === 'darwin';
const exe = process.platform === 'win32' ? '.exe' : '';

async function initialize() {
  nativeTheme.themeSource = 'light';

  const runtime = app.isPackaged ? join(process.resourcesPath, 'runtime') : join(app.getAppPath(), 'build', 'runtime');
  const binary = (dir, name) => {
    const path = join(runtime, dir, name + exe);
    return existsSync(path) ? path : name;
  };
  service = await startTranscriber({
    dataDir: app.getPath('userData'),
    audioCli: process.env.AUDIOCPP_CLI || binary('audio', 'audiocpp_cli'),
    whisperCli: process.env.WHISPER_CLI || binary('whisper', 'whisper-cli'),
    ffmpeg: process.env.FFMPEG_PATH || binary('media', 'ffmpeg'),
    demoMedia: app.isPackaged ? join(process.resourcesPath, 'app.asar.unpacked', 'public', 'lecture.mp4') : undefined,
    backend: mac ? 'metal' : 'cpu'
  });

  function open() {
    window = new BrowserWindow({
      width: 1440, height: 900, minWidth: 375, minHeight: 575, backgroundColor: '#f5f6f9',
      autoHideMenuBar: !mac, title: 'Транскрибатор · audio.cpp',
      ...(mac ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 28, y: 29 } } : {}),
      webPreferences: { contextIsolation: true, sandbox: true }
    });
    if (!mac) window.setMenu(null);
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (event, url) => {
      if (new URL(url).origin !== new URL(service.url).origin) event.preventDefault();
    });
    window.on('closed', () => { window = undefined; });
    window.loadURL(mac ? service.url + '?window=mac' : service.url);
  }
  if (mac) Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: 'appMenu' }, { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' }
  ]));
  open();
  app.on('activate', () => { if (!window) open(); });
  app.on('window-all-closed', () => { if (!mac) app.quit(); });
  app.on('before-quit', () => { service.abort(); service.server.close(); });
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.whenReady().then(initialize).catch(error => {
    dialog.showErrorBox('Не удалось запустить транскрибатор', error.message);
    app.quit();
  });
}
