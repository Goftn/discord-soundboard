const path = require('node:path');
const fs = require('node:fs');
const {
  app,
  BrowserWindow,
  ipcMain,
  screen,
  shell,
  Tray,
  Menu,
  nativeImage,
} = require('electron');
const { uIOhook, UiohookKey } = require('uiohook-napi');

// Načtení lokálního .env (pokud existuje v kořeni projektu)
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const { SoundboardBotService } = require('../bot/discordBot.cjs');

// Reverzní mapa kódů kláves pro čitelné popisky
const KEY_CODE_NAMES = {};
for (const [name, code] of Object.entries(UiohookKey)) {
  KEY_CODE_NAMES[code] = name;
}

const MODIFIER_CODES = new Set([
  UiohookKey.Ctrl,
  UiohookKey.CtrlRight,
  UiohookKey.Alt,
  UiohookKey.AltRight,
  UiohookKey.Shift,
  UiohookKey.ShiftRight,
  UiohookKey.Meta,
  UiohookKey.MetaRight,
]);

function isCtrlCode(code) {
  return code === UiohookKey.Ctrl || code === UiohookKey.CtrlRight;
}
function isAltCode(code) {
  return code === UiohookKey.Alt || code === UiohookKey.AltRight;
}
function isShiftCode(code) {
  return code === UiohookKey.Shift || code === UiohookKey.ShiftRight;
}

function formatHotkeyLabel({ ctrl, alt, shift, keycode }) {
  const parts = [];
  if (ctrl) parts.push('Ctrl');
  if (alt) parts.push('Alt');
  if (shift) parts.push('Shift');
  parts.push(KEY_CODE_NAMES[keycode] || `Key(${keycode})`);
  return parts.join(' + ');
}

const DEFAULT_SETTINGS = {
  overlayHotkey: {
    ctrl: true,
    alt: false,
    shift: false,
    keycode: UiohookKey.CapsLock,
    label: 'Ctrl + CapsLock',
  },
  stopHotkey: {
    ctrl: false,
    alt: false,
    shift: false,
    keycode: UiohookKey.F9,
    label: 'F9',
  },
  discordBotToken: process.env.DISCORD_BOT_TOKEN || '',
  pin: process.env.SOUNDBOARD_PIN || '',
  nickname: '',
};

let settings = { ...DEFAULT_SETTINGS };
let mainWindow = null;
let overlayWindow = null;
let tray = null;
let isQuitting = false;

let cachedOverlayData = { sounds: [], favoriteIds: [] };
let hoveredSound = null;
let isOverlayOpen = false;
let cursorTimer = null;
let captureResolver = null;

// Sledování držených modifikátorů
let ctrlHeld = false;
let altHeld = false;
let shiftHeld = false;

function getSettingsPath() {
  return path.join(app.getPath('userData'), 'soundboard-settings.json');
}

function loadSettings() {
  try {
    const file = getSettingsPath();
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      settings = {
        ...DEFAULT_SETTINGS,
        ...parsed,
        // Pokud uživatel vyplnil token/PIN v .env a v settings ještě není, použijeme .env
        discordBotToken: parsed.discordBotToken || process.env.DISCORD_BOT_TOKEN || '',
        pin: parsed.pin || process.env.SOUNDBOARD_PIN || '',
      };
    }
  } catch (err) {
    console.error('Chyba čtení nastavení:', err);
  }
}

function persistSettings() {
  try {
    fs.writeFileSync(getSettingsPath(), JSON.stringify(settings, null, 2), 'utf8');
  } catch (err) {
    console.error('Chyba ukládání nastavení:', err);
  }
}

// Discord Bot běžící na pozadí
const botService = new SoundboardBotService({
  onStatusChange: (info) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('bot:runtime-status', info);
    }
  },
});

function createTrayIcon() {
  // Jednoduchá vestavěná 16x16 PNG ikona reproduktoru (bez závislosti na externím .ico)
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">
      <rect width="32" height="32" rx="8" fill="#5865F2"/>
      <path d="M7 12h5l6-5v18l-6-5H7z" fill="#fff"/>
      <path d="M22 10c2.5 2.5 2.5 9.5 0 12" stroke="#fff" stroke-width="2.5" fill="none" stroke-linecap="round"/>
    </svg>`;
  const img = nativeImage.createFromDataURL(
    `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`
  );
  tray = new Tray(img);
  tray.setToolTip('Discord Soundboard + Herní Overlay');

  const menu = Menu.buildFromTemplate([
    {
      label: 'Otevřít Soundboard',
      click: () => {
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
        }
      },
    },
    {
      label: '⏹ STOP všech zvuků',
      click: () => triggerStopAll(),
    },
    { type: 'separator' },
    {
      label: 'Ukončit aplikaci i Bota',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
  tray.on('double-click', () => {
    if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 820,
    minHeight: 600,
    title: 'Discord Soundboard',
    backgroundColor: '#111214',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  const indexFile = path.join(__dirname, '..', 'dist-web', 'index.html');
  mainWindow.loadFile(indexFile);

  mainWindow.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      mainWindow.hide();
    }
  });
}

function createOverlayWindow() {
  overlayWindow = new BrowserWindow({
    width: 680,
    height: 680,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    show: false,
    alwaysOnTop: true,
    hasShadow: false,
    webPreferences: {
      preload: path.join(__dirname, 'overlay-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  overlayWindow.setAlwaysOnTop(true, 'screen-saver');
  overlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

  const overlayFile = path.join(__dirname, '..', 'dist-web', 'overlay.html');
  overlayWindow.loadFile(overlayFile);
}

function openRadialOverlay() {
  if (isOverlayOpen || !overlayWindow || overlayWindow.isDestroyed()) return;
  isOverlayOpen = true;
  hoveredSound = null;

  // Vystředění na monitor, kde je zrovna kurzor (nebo primární monitor, kde běží hra)
  const cursorPt = screen.getCursorScreenPoint();
  const activeDisplay = screen.getDisplayNearestPoint(cursorPt) || screen.getPrimaryDisplay();
  const { x, y, width, height } = activeDisplay.bounds;
  const winW = 680;
  const winH = 680;
  const wx = Math.round(x + (width - winW) / 2);
  const wy = Math.round(y + (height - winH) / 2);

  overlayWindow.setBounds({ x: wx, y: wy, width: winW, height: winH });
  overlayWindow.setAlwaysOnTop(true, 'screen-saver');
  overlayWindow.show();
  overlayWindow.focus();

  const relX = cursorPt.x - wx;
  const relY = cursorPt.y - wy;
  overlayWindow.webContents.send('overlay:open', {
    ...cachedOverlayData,
    cursorX: relX,
    cursorY: relY,
  });

  // 60 FPS sledování globální pozice myši pro okamžitou odezvu bez nutnosti kliknutí
  if (cursorTimer) clearInterval(cursorTimer);
  cursorTimer = setInterval(() => {
    if (!isOverlayOpen || !overlayWindow || overlayWindow.isDestroyed()) return;
    const pt = screen.getCursorScreenPoint();
    const bounds = overlayWindow.getBounds();
    overlayWindow.webContents.send('overlay:cursor', {
      x: pt.x - bounds.x,
      y: pt.y - bounds.y,
    });
  }, 16);
}

function closeRadialOverlayAndConfirm() {
  if (!isOverlayOpen) return;
  isOverlayOpen = false;
  if (cursorTimer) {
    clearInterval(cursorTimer);
    cursorTimer = null;
  }

  const chosen = hoveredSound;
  hoveredSound = null;

  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.hide();
  }

  if (chosen && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('overlay:trigger-sound', chosen);
  }
}

function triggerStopAll() {
  botService.stopAudio();
  botService.publishBotState().catch(() => {});
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('overlay:trigger-stop');
  }
}

function matchesHotkey(hk, e) {
  if (!hk || e.keycode !== hk.keycode) return false;
  const c = Boolean(e.ctrlKey || ctrlHeld);
  const a = Boolean(e.altKey || altHeld);
  const s = Boolean(e.shiftKey || shiftHeld);
  return c === Boolean(hk.ctrl) && a === Boolean(hk.alt) && s === Boolean(hk.shift);
}

function setupGlobalHooks() {
  uIOhook.on('keydown', (e) => {
    if (isCtrlCode(e.keycode)) ctrlHeld = true;
    if (isAltCode(e.keycode)) altHeld = true;
    if (isShiftCode(e.keycode)) shiftHeld = true;

    // Režim nahrávání vlastní klávesové zkratky v Nastavení
    if (captureResolver) {
      if (MODIFIER_CODES.has(e.keycode)) return; // Čekáme na hlavní klávesu
      if (e.keycode === UiohookKey.Escape) {
        const res = captureResolver;
        captureResolver = null;
        res(null);
        return;
      }
      const hk = {
        ctrl: Boolean(e.ctrlKey || ctrlHeld),
        alt: Boolean(e.altKey || altHeld),
        shift: Boolean(e.shiftKey || shiftHeld),
        keycode: e.keycode,
      };
      hk.label = formatHotkeyLabel(hk);
      const res = captureResolver;
      captureResolver = null;
      res(hk);
      return;
    }

    if (matchesHotkey(settings.stopHotkey, e)) {
      triggerStopAll();
      return;
    }

    if (!isOverlayOpen && matchesHotkey(settings.overlayHotkey, e)) {
      openRadialOverlay();
    }
  });

  uIOhook.on('keyup', (e) => {
    if (isCtrlCode(e.keycode)) ctrlHeld = false;
    if (isAltCode(e.keycode)) altHeld = false;
    if (isShiftCode(e.keycode)) shiftHeld = false;

    if (isOverlayOpen && settings.overlayHotkey) {
      const hk = settings.overlayHotkey;
      const releasedMain = e.keycode === hk.keycode;
      const releasedMod =
        (hk.ctrl && isCtrlCode(e.keycode)) ||
        (hk.alt && isAltCode(e.keycode)) ||
        (hk.shift && isShiftCode(e.keycode));

      if (releasedMain || releasedMod) {
        closeRadialOverlayAndConfirm();
      }
    }
  });

  uIOhook.on('wheel', (e) => {
    if (isOverlayOpen && overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.webContents.send('overlay:wheel', { delta: e.rotation });
    }
  });

  uIOhook.start();
}

// IPC handlery
ipcMain.handle('settings:get', () => ({
  ...settings,
  botRuntime: botService.getRuntimeInfo(),
}));

ipcMain.handle('settings:save', async (_e, patch) => {
  const prevToken = settings.discordBotToken;
  const prevPin = settings.pin;

  settings = {
    ...settings,
    ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)),
  };
  persistSettings();

  if (settings.discordBotToken !== prevToken || settings.pin !== prevPin) {
    await botService.start({
      discordBotToken: settings.discordBotToken,
      pin: settings.pin,
    });
  }

  return {
    ...settings,
    botRuntime: botService.getRuntimeInfo(),
  };
});

ipcMain.handle('hotkey:capture', () => {
  return new Promise((resolve) => {
    captureResolver = resolve;
  });
});

ipcMain.on('overlay:sync-data', (_e, data) => {
  cachedOverlayData = {
    sounds: Array.isArray(data?.sounds) ? data.sounds : [],
    favoriteIds: Array.isArray(data?.favoriteIds) ? data.favoriteIds : [],
  };
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.webContents.send('overlay:data', cachedOverlayData);
  }
});

ipcMain.on('overlay:hovered-sound', (_e, sound) => {
  hoveredSound = sound || null;
});

ipcMain.on('shell:open-external', (_e, url) => {
  if (typeof url === 'string' && url.startsWith('https://')) {
    shell.openExternal(url);
  }
});

// Single-instance zámek, aby neběželi dva boti najednou na jednom PC
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    loadSettings();
    createTrayIcon();
    createMainWindow();
    createOverlayWindow();
    setupGlobalHooks();

    await botService.start({
      discordBotToken: settings.discordBotToken,
      pin: settings.pin,
    });
  });
}

app.on('before-quit', async () => {
  isQuitting = true;
  try {
    uIOhook.stop();
  } catch {}
  await botService.stop();
});
