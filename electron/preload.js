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

  // 手机抓包（USB / adb reverse）
  phoneStatus: () => ipcRenderer.invoke('phone:status'),
  phoneDevices: () => ipcRenderer.invoke('phone:list-devices'),
  phoneConnect: (serial) => ipcRenderer.invoke('phone:connect', { serial }),
  phoneDisconnect: () => ipcRenderer.invoke('phone:disconnect'),
  phonePushCert: () => ipcRenderer.invoke('phone:push-cert'),
  phonePushSystemCert: () => ipcRenderer.invoke('phone:push-system-cert'),
  phoneSetupAdb: () => ipcRenderer.invoke('phone:setup-adb'),
  phoneChooseAdb: () => ipcRenderer.invoke('phone:choose-adb'),

  // 局域网模式（同一 WiFi 抓手机/平板/电视/模拟器）
  lanStatus: () => ipcRenderer.invoke('lan:status'),
  lanEnable: () => ipcRenderer.invoke('lan:enable'),
  lanDisable: () => ipcRenderer.invoke('lan:disable'),
  lanPreview: () => ipcRenderer.invoke('lan:preview'),
  onPhoneProgress: (cb) => {
    const fn = (_e, p) => cb(p);
    ipcRenderer.on('phone:progress', fn);
    return () => ipcRenderer.removeListener('phone:progress', fn);
  },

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