'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('sniffkit', {
  getState: () => ipcRenderer.invoke('app:get-state'),
  startProxy: () => ipcRenderer.invoke('capture:start-proxy'),
  stopProxy: () => ipcRenderer.invoke('capture:stop-proxy'),
  startGlobal: () => ipcRenderer.invoke('capture:start-global'),
  stopGlobal: () => ipcRenderer.invoke('capture:stop-global'),
  getCaptureStatus: () => ipcRenderer.invoke('capture:status'),
  setForward: (enabled, target) => ipcRenderer.invoke('forward:set', { enabled, target }),
  installCert: () => ipcRenderer.invoke('cert:install'),
  uninstallCert: () => ipcRenderer.invoke('cert:uninstall'),
  exportCert: () => ipcRenderer.invoke('cert:export'),
  openCertFolder: () => ipcRenderer.invoke('cert:open-folder'),
  clearSessions: () => ipcRenderer.invoke('sessions:clear'),
  getDetail: (id) => ipcRenderer.invoke('session:detail', id),
  openExternal: (url) => ipcRenderer.invoke('app:open-external', url),
  copy: (text) => ipcRenderer.invoke('app:copy', text),
  restartAdmin: () => ipcRenderer.invoke('app:restart-admin'),

  onState: (cb) => {
    const fn = (_e, st) => cb(st);
    ipcRenderer.on('state:update', fn);
    return () => ipcRenderer.removeListener('state:update', fn);
  },
  onBatch: (cb) => {
    const fn = (_e, list) => cb(list);
    ipcRenderer.on('sessions:batch', fn);
    return () => ipcRenderer.removeListener('sessions:batch', fn);
  },
  onRemove: (cb) => {
    const fn = (_e, ids) => cb(ids);
    ipcRenderer.on('sessions:remove', fn);
    return () => ipcRenderer.removeListener('sessions:remove', fn);
  },
  onReset: (cb) => {
    const fn = () => cb();
    ipcRenderer.on('sessions:reset', fn);
    return () => ipcRenderer.removeListener('sessions:reset', fn);
  },
});