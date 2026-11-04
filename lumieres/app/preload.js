'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('lum', {
  cfg: () => ipcRenderer.invoke('cfg'),
  sources: () => ipcRenderer.invoke('sources'),
  set: (p) => ipcRenderer.invoke('set', p),
  reloadConsole: () => ipcRenderer.invoke('reloadConsole'),
  quit: () => ipcRenderer.invoke('quit'),
  onState: (cb) => ipcRenderer.on('state', (e, s) => cb(s)),
});
