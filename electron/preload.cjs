const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  isDesktop: true,
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (patch) => ipcRenderer.invoke('settings:save', patch),
  captureHotkey: () => ipcRenderer.invoke('hotkey:capture'),
  syncOverlayData: (data) => ipcRenderer.send('overlay:sync-data', data),
  openExternal: (url) => ipcRenderer.send('shell:open-external', url),
  onOverlayTriggerSound: (cb) => {
    ipcRenderer.removeAllListeners('overlay:trigger-sound');
    ipcRenderer.on('overlay:trigger-sound', (_e, sound) => cb(sound));
  },
  onOverlayTriggerStop: (cb) => {
    ipcRenderer.removeAllListeners('overlay:trigger-stop');
    ipcRenderer.on('overlay:trigger-stop', () => cb());
  },
  onBotRuntimeStatus: (cb) => {
    ipcRenderer.removeAllListeners('bot:runtime-status');
    ipcRenderer.on('bot:runtime-status', (_e, info) => cb(info));
  },
});
