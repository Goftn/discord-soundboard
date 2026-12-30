const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('overlayAPI', {
  setHoveredSound: (sound) => ipcRenderer.send('overlay:hovered-sound', sound),
  onOpen: (cb) => ipcRenderer.on('overlay:open', (_e, payload) => cb(payload)),
  onDataSync: (cb) => ipcRenderer.on('overlay:data', (_e, payload) => cb(payload)),
  onCursorMove: (cb) => ipcRenderer.on('overlay:cursor', (_e, pos) => cb(pos)),
  onWheel: (cb) => ipcRenderer.on('overlay:wheel', (_e, payload) => cb(payload)),
});
