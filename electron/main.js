'use strict';

const { app, BrowserWindow, ipcMain, Menu, shell, dialog, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFileSync, spawn } = require('child_process');

// ── 数据目录（必须在 require('whistle') 之前设置 WHISTLE_PATH）──────────────
const DATA_DIR = path.join(app.getPath('userData'), 'sniffkit-data');
process.env.WHISTLE_PATH = path.join(DATA_DIR, 'whistle');
const SYS_PROXY_BACKUP = path.join(DATA_DIR, 'sysproxy-backup.json');
// 手机连接状态：崩溃/强杀后下次启动要据此把手机代理恢复，否则手机会一直断网
const PHONE_STATE_FILE = path.join(DATA_DIR, 'phone-state.json');

const whistleCore = require('./whistle-core');
const systemProxy = require('./system-proxy');
const cert = require('./cert');
const globalCapture = require('./global-capture');
const adb = require('./adb');
const lan = require('./lan');
const { buildRecord, toListItem } = require('./sniff');
const { createAppTray, getWindowIconPath } = require('./tray');

adb.configure({ dataDir: DATA_DIR });

// ── 状态 ────────────────────────────────────────────────────────────────────
const state = {
  proxyPort: 0,
  proxyReady: false,
  systemProxyOn: false,
  globalCapture: { running: false, stats: null, lastError: '' },
  forwarding: { on: false, target: '' },
  cert: { installed: false, subject: '', path: '' },
  isAdmin: false,
  // 手机抓包（USB / adb reverse）
  phone: {
    connected: false,
    serial: '',
    model: '',
    port: 0,
    adbFound: false,
    adbPath: '',
    devices: [],
    lastError: '',
    warning: '',
  },
  // 局域网模式（同一 WiFi 下抓手机 / 平板 / 电视 / 模拟器）
  lan: {
    enabled: false,
    relayPort: 0,
    certPort: 0,
    ips: [],
    proxyAddress: '',
    guideUrl: '',
    certUrl: '',
    mobileconfigUrl: '',
    certHash: '',
    firewall: '',
    firewallCommands: [],
    lastError: '',
  },
};

let mainWindow = null;
let appTray = null;
let isQuitting = false;
let trayHintShown = false;
let pollTimer = null;
let stateTimer = null;
const records = new Map(); // id -> record (含 detail)
const pendingSince = new Map(); // id -> first pending ts
let lastId = '0';
let pollBusy = false;
const MAX_RECORDS = 5000;

function isAdmin() {
  try {
    const koffi = require('koffi');
    const sh = koffi.load('shell32.dll');
    const fn = sh.func('bool __stdcall IsUserAnAdmin()');
    if (fn()) return true;
  } catch (e) { /* ignore */ }
  try {
    execFileSync('net', ['session'], { windowsHide: true, stdio: 'ignore' });
    return true;
  } catch (e) {
    return false;
  }
}

function getSelfPids() {
  const set = new Set([process.pid]);
  try {
    for (const m of app.getAppMetrics()) {
      if (m && m.pid) set.add(m.pid);
      if (m && m.processId) set.add(m.processId);
    }
  } catch (e) { /* ignore */ }
  return set;
}

function currentState() {
  if (state.forwarding.on === false) {
    const t = whistleCore.getForward();
    if (t) state.forwarding = { on: true, target: t };
  }
  return JSON.parse(JSON.stringify(state));
}

function updateTrayTooltip() {
  if (!appTray) return;
  const parts = ['SniffKit'];
  if (state.systemProxyOn) parts.push('代理抓包 ● 运行中');
  if (state.globalCapture.running) parts.push('全局抓包 ● 运行中');
  if (!state.systemProxyOn && !state.globalCapture.running) parts.push('未抓包');
  appTray.setTooltip(parts.join(' · '));
}

function pushState() {
  updateTrayTooltip();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('state:update', currentState());
  }
}

// ── 主窗口显示 / 隐藏到托盘 ─────────────────────────────────────────────────
function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    if (app.isReady()) createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function hideToTray() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.hide();
  if (!trayHintShown && appTray) {
    trayHintShown = true;
    appTray.notifyHidden();
  }
}

async function refreshCertState() {
  const info = cert.getInfo();
  state.cert = {
    installed: info ? await cert.isInstalled() : false,
    subject: info ? info.subject : '',
    path: info ? info.path : '',
  };
}

// ── 手机（USB）抓包辅助 ─────────────────────────────────────────────────────
function readPhoneState() {
  try { return JSON.parse(fs.readFileSync(PHONE_STATE_FILE, 'utf8')) || null; } catch (e) { return null; }
}

function savePhoneState(obj) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(PHONE_STATE_FILE, JSON.stringify(obj, null, 2));
  } catch (e) { /* ignore */ }
}

function clearPhoneState() {
  try { fs.unlinkSync(PHONE_STATE_FILE); } catch (e) { /* ignore */ }
}

async function refreshAdbState() {
  const found = await adb.findAdb();
  state.phone.adbFound = !!found;
  state.phone.adbPath = found || '';
  return found;
}

/** 上次异常退出时手机可能还挂着「代理指向已关闭的电脑」，启动时先恢复，避免手机断网 */
async function cleanupStalePhone() {
  const saved = readPhoneState();
  if (!saved || !saved.serial) return;
  try {
    if (await refreshAdbState()) {
      await adb.disconnect({ port: saved.port || 0, serial: saved.serial });
      console.log('[SniffKit] 已恢复上次未清理的手机代理设置');
    }
  } catch (e) { /* 设备可能已拔掉，忽略 */ }
  clearPhoneState();
}

/** 局域网模式需要的入站放行命令（非管理员时给用户自己执行的命令） */
function firewallCommands(ports) {
  return ports.map((p) => 'netsh advfirewall firewall add rule name="SniffKit ' + p + '" dir=in action=allow protocol=TCP localport=' + p);
}

/**
 * 放行局域网入站端口：Windows 默认防火墙会拦掉手机发来的连接。
 * 需要管理员权限，非管理员时把命令返回给界面，让用户右键管理员执行。
 */
function ensureFirewall(ports) {
  const commands = firewallCommands(ports);
  if (!state.isAdmin) return { ok: false, code: 'NEED_ADMIN', commands };
  const failed = [];
  for (const p of ports) {
    try {
      execFileSync('netsh', [
        'advfirewall', 'firewall', 'add', 'rule',
        'name=SniffKit ' + p, 'dir=in', 'action=allow', 'protocol=TCP', 'localport=' + String(p),
      ], { windowsHide: true, stdio: 'ignore' });
    } catch (e) {
      failed.push(p);
    }
  }
  return { ok: failed.length === 0, failed, commands, code: failed.length ? 'FAILED' : '' };
}

function removeFirewall(ports) {
  if (!state.isAdmin) return;
  for (const p of ports) {
    try {
      execFileSync('netsh', [
        'advfirewall', 'firewall', 'delete', 'rule', 'name=SniffKit ' + p,
      ], { windowsHide: true, stdio: 'ignore' });
    } catch (e) { /* ignore */ }
  }
}

function resetLanState() {
  state.lan = {
    enabled: false,
    relayPort: 0,
    certPort: 0,
    ips: state.lan.ips || [],
    proxyAddress: '',
    guideUrl: '',
    certUrl: '',
    mobileconfigUrl: '',
    certHash: '',
    firewall: '',
    firewallCommands: [],
    lastError: '',
  };
}

function sendBatch(list) {
  if (!list.length) return;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('sessions:batch', list.map(toListItem));
  }
}

// ── 轮询 whistle 抓包数据 ───────────────────────────────────────────────────
function pollOnce() {
  if (pollBusy || !whistleCore.isStarted()) return;
  pollBusy = true;
  try {
    const pendingIds = Array.from(pendingSince.keys());
    const opts = { startTime: lastId || '0', count: 300 };
    if (pendingIds.length) opts.ids = pendingIds;
    const d = whistleCore.getData(opts);
    if (!d) return;

    const batch = [];
    const newIds = d.newIds || [];
    for (const id of newIds) {
      const item = (d.data && d.data[id]) || whistleCore.getItem(id);
      if (!item) continue;
      // 跳过 CONNECT 隧道记录（如 host:443）：浏览器预连接/握手失败时只剩这类记录，不是真实 HTTP 请求
      if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(item.url || '')) { lastId = id; continue; }
      const rec = buildRecord(item);
      records.set(id, rec);
      batch.push(rec);
      if (rec.pending) {
        if (!pendingSince.has(id)) pendingSince.set(id, Date.now());
      }
      lastId = id;
    }
    if (d.lastId && !newIds.length && lastId === '0') lastId = d.lastId;

    // 更新之前 pending 的请求
    if (pendingIds.length && d.data) {
      for (const id of pendingIds) {
        const item = d.data[id];
        if (!item) continue;
        const rec = buildRecord(item);
        records.set(id, rec);
        batch.push(rec);
        if (!rec.pending) pendingSince.delete(id);
        else if (Date.now() - (pendingSince.get(id) || 0) > 60000) pendingSince.delete(id);
      }
    } else if (pendingIds.length) {
      for (const id of pendingIds) {
        if (Date.now() - (pendingSince.get(id) || 0) > 60000) pendingSince.delete(id);
      }
    }

    if (batch.length) sendBatch(batch);

    // 超出上限时移除最旧的记录
    if (records.size > MAX_RECORDS) {
      const removed = [];
      const over = records.size - MAX_RECORDS;
      let i = 0;
      for (const id of records.keys()) {
        records.delete(id);
        removed.push(id);
        if (++i >= over) break;
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('sessions:remove', removed);
      }
    }
  } catch (e) {
    console.error('[poll] error', e);
  } finally {
    pollBusy = false;
  }
}

function startPolling() {
  if (pollTimer) return;
  pollTimer = setInterval(pollOnce, 350);
}

// ── 窗口 ────────────────────────────────────────────────────────────────────
function createWindow() {
  const winIcon = getWindowIconPath();
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1080,
    minHeight: 680,
    backgroundColor: '#f0f0f3',
    title: 'SniffKit 抓包分析工具',
    ...(winIcon ? { icon: winIcon } : {}),
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });
  mainWindow.once('ready-to-show', () => mainWindow.show());
  // 点击关闭按钮：隐藏到系统托盘（角标），抓包/转发继续在后台运行；只有托盘菜单「退出」才真正退出
  mainWindow.on('close', (e) => {
    if (isQuitting) return;
    if (!appTray) return; // 托盘不可用时保持原始关闭行为
    e.preventDefault();
    hideToTray();
  });
  mainWindow.on('closed', () => { mainWindow = null; });

  const distIndex = path.join(__dirname, '..', 'dist', 'index.html');
  mainWindow.loadFile(distIndex);
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

// ── IPC ─────────────────────────────────────────────────────────────────────
function registerIpc() {
  ipcMain.handle('app:get-state', () => ({
    state: currentState(),
    list: Array.from(records.values()).map(toListItem),
  }));

  ipcMain.handle('capture:start-proxy', async () => {
    try {
      if (!whistleCore.isStarted()) throw new Error('抓包内核尚未就绪');
      const port = whistleCore.getPort();
      systemProxy.enable(port, SYS_PROXY_BACKUP);
      state.systemProxyOn = systemProxy.isOurProxyOn(port);
      state.proxyPort = port;
      pushState();
      return { ok: true, state: currentState() };
    } catch (e) {
      return { ok: false, message: String(e.message || e) };
    }
  });

  ipcMain.handle('capture:stop-proxy', async () => {
    try {
      const port = whistleCore.getPort();
      systemProxy.disable(SYS_PROXY_BACKUP);
      state.systemProxyOn = systemProxy.isOurProxyOn(port);
      pushState();
      return { ok: true, state: currentState() };
    } catch (e) {
      return { ok: false, message: String(e.message || e) };
    }
  });

  ipcMain.handle('capture:start-global', async () => {
    try {
      const port = whistleCore.getPort();
      if (!port) throw new Error('抓包内核尚未就绪');
      globalCapture.start({ proxyPort: port, getSelfPids });
      state.globalCapture = { running: true, stats: globalCapture.getStatus().stats, lastError: '' };
      pushState();
      return { ok: true, state: currentState() };
    } catch (e) {
      state.globalCapture = { running: false, stats: null, lastError: String(e.message || e) };
      pushState();
      return { ok: false, code: e.code || '', message: String(e.message || e) };
    }
  });

  ipcMain.handle('capture:stop-global', async () => {
    try {
      globalCapture.stop();
    } catch (e) { /* ignore */ }
    state.globalCapture = { running: false, stats: null, lastError: '' };
    pushState();
    return { ok: true, state: currentState() };
  });

  ipcMain.handle('capture:status', () => globalCapture.getStatus());

  ipcMain.handle('forward:set', async (e, payload) => {
    try {
      const enabled = !!(payload && payload.enabled);
      const target = String((payload && payload.target) || '').trim();
      if (enabled) {
        whistleCore.setForward(target);
        state.forwarding = { on: true, target };
      } else {
        whistleCore.setForward('');
        state.forwarding = { on: false, target: '' };
      }
      pushState();
      return { ok: true, state: currentState() };
    } catch (err) {
      return { ok: false, message: String(err.message || err) };
    }
  });

  ipcMain.handle('cert:install', async () => {
    try {
      const ok = await cert.install();
      await refreshCertState();
      pushState();
      return { ok, state: currentState() };
    } catch (e) {
      await refreshCertState();
      pushState();
      return { ok: false, message: String(e.message || e) };
    }
  });

  ipcMain.handle('cert:uninstall', async () => {
    try {
      await cert.uninstall();
      await refreshCertState();
      pushState();
      return { ok: true, state: currentState() };
    } catch (e) {
      return { ok: false, message: String(e.message || e) };
    }
  });

  ipcMain.handle('cert:export', async () => {
    try {
      const info = cert.getInfo();
      if (!info) throw new Error('根证书尚未生成');
      const r = await dialog.showSaveDialog(mainWindow, {
        title: '导出根证书',
        defaultPath: path.join(app.getPath('desktop'), 'sniffkit-root-ca.crt'),
        filters: [{ name: '证书文件', extensions: ['crt', 'pem', 'cer'] }],
      });
      if (r.canceled || !r.filePath) return { ok: false, canceled: true };
      cert.exportTo(r.filePath);
      return { ok: true, path: r.filePath };
    } catch (e) {
      return { ok: false, message: String(e.message || e) };
    }
  });

  ipcMain.handle('cert:open-folder', async () => {
    const info = cert.getInfo();
    if (!info) return { ok: false };
    shell.showItemInFolder(info.path);
    return { ok: true };
  });

  // ── 手机抓包（USB / adb reverse）────────────────────────────────────────
  ipcMain.handle('phone:status', async () => {
    await refreshAdbState();
    pushState();
    return { ok: true, phone: currentState().phone };
  });

  ipcMain.handle('phone:list-devices', async () => {
    try {
      const found = await refreshAdbState();
      if (!found) {
        state.phone.devices = [];
        state.phone.lastError = '';
        pushState();
        return {
          ok: false,
          code: 'ADB_MISSING',
          message: '未找到 adb：可点击「下载并配置 adb」自动获取官方 platform-tools，或手动指定 adb.exe',
          phone: currentState().phone,
        };
      }
      const devices = await adb.listDevices();
      state.phone.devices = devices;
      state.phone.lastError = '';
      pushState();
      return { ok: true, devices, phone: currentState().phone };
    } catch (e) {
      state.phone.lastError = String(e.message || e);
      pushState();
      return { ok: false, code: e.code || '', message: state.phone.lastError, phone: currentState().phone };
    }
  });

  ipcMain.handle('phone:connect', async (e, payload) => {
    try {
      if (!whistleCore.isStarted()) throw new Error('抓包内核尚未就绪，请稍候几秒后重试');
      const wanted = String((payload && payload.serial) || state.phone.serial || '');
      if (wanted) state.phone.serial = wanted;
      const port = whistleCore.getPort();
      const r = await adb.connect({ port, serial: wanted });
      state.phone = Object.assign({}, state.phone, {
        connected: true,
        serial: r.serial,
        model: r.model,
        port,
        warning: r.warning || '',
        lastError: '',
      });
      savePhoneState({ serial: r.serial, port, model: r.model });
      pushState();
      return { ok: true, phone: currentState().phone, info: r };
    } catch (e) {
      state.phone.lastError = String(e.message || e);
      pushState();
      return { ok: false, code: e.code || '', message: state.phone.lastError, phone: currentState().phone };
    }
  });

  ipcMain.handle('phone:disconnect', async () => {
    const saved = readPhoneState() || {};
    const port = state.phone.port || saved.port || whistleCore.getPort();
    const serial = state.phone.serial || saved.serial || '';
    let info = { ok: true, errors: [] };
    try {
      info = await adb.disconnect({ port, serial });
    } catch (e) {
      info = { ok: false, errors: [String(e.message || e)] };
    }
    state.phone = Object.assign({}, state.phone, {
      connected: false, serial: '', model: '', port: 0, warning: '', lastError: '',
    });
    clearPhoneState();
    pushState();
    return { ok: true, phone: currentState().phone, info };
  });

  ipcMain.handle('phone:push-cert', async () => {
    try {
      const r = await adb.pushCert({ certPath: whistleCore.getCertPath(), serial: state.phone.serial });
      return { ok: true, info: r };
    } catch (e) {
      return { ok: false, code: e.code || '', message: String(e.message || e) };
    }
  });

  ipcMain.handle('phone:setup-adb', async () => {
    const send = (p) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('phone:progress', p);
    };
    try {
      send({ stage: 'download', pct: 0, text: '正在下载官方 platform-tools…' });
      const r = await adb.downloadPlatformTools((p) => send({
        stage: 'download', pct: p.pct,
        text: '正在下载 platform-tools… ' + p.pct + '%（约 12 MB）',
      }));
      send({ stage: 'done', pct: 100, text: 'adb 已就绪' });
      await refreshAdbState();
      pushState();
      return { ok: true, path: r.path, phone: currentState().phone };
    } catch (e) {
      send({ stage: 'error', pct: 0, text: String(e.message || e) });
      return { ok: false, message: String(e.message || e) };
    }
  });

  ipcMain.handle('phone:choose-adb', async () => {
    try {
      const r = await dialog.showOpenDialog(mainWindow, {
        title: '选择 adb.exe（platform-tools 目录下）',
        properties: ['openFile'],
        filters: [{ name: 'adb', extensions: ['exe'] }, { name: '所有文件', extensions: ['*'] }],
      });
      if (r.canceled || !r.filePaths || !r.filePaths[0]) return { ok: false, canceled: true };
      adb.setAdbPath(r.filePaths[0]);
      const found = await adb.findAdb(true);
      await refreshAdbState();
      pushState();
      if (!found) return { ok: false, message: '该文件不是可用的 adb.exe，请选择 platform-tools 目录下的 adb.exe' };
      return { ok: true, path: found, phone: currentState().phone };
    } catch (e) {
      return { ok: false, message: String(e.message || e) };
    }
  });

  ipcMain.handle('phone:push-system-cert', async () => {
    try {
      const r = await adb.pushSystemCert({ certPath: whistleCore.getCertPath(), serial: state.phone.serial });
      return { ok: true, info: r };
    } catch (e) {
      return { ok: false, code: e.code || '', message: String(e.message || e) };
    }
  });

  // ── 局域网模式（同 WiFi 抓手机 / 平板 / 电视 / 模拟器）───────────────────
  ipcMain.handle('lan:status', async () => {
    const ips = lan.listIPv4();
    state.lan.ips = ips;
    return { ok: true, lan: Object.assign({}, state.lan, lan.getStatus()), ips };
  });

  ipcMain.handle('lan:enable', async () => {
    try {
      if (!whistleCore.isStarted()) throw new Error('抓包内核尚未就绪，请稍候几秒后重试');
      const targetPort = whistleCore.getPort();
      const ips = lan.listIPv4();
      state.lan.ips = ips;
      if (!ips.length) throw new Error('没有找到局域网地址：请先连上 WiFi 或插上网线');
      const ip = ips[0].address;

      const relay = await lan.startRelay({ targetPort, port: targetPort + 1 });
      const certSrv = await lan.startCertServer({
        certPath: whistleCore.getCertPath(),
        proxyHost: ip,
        proxyPort: relay.port,
        port: relay.port + 1,
      });

      const fw = ensureFirewall([relay.port, certSrv.port]);
      state.lan = {
        enabled: true,
        relayPort: relay.port,
        certPort: certSrv.port,
        ips,
        proxyAddress: ip + ':' + relay.port,
        guideUrl: 'http://' + ip + ':' + certSrv.port + '/',
        certUrl: 'http://' + ip + ':' + certSrv.port + '/cert/root.crt',
        mobileconfigUrl: 'http://' + ip + ':' + certSrv.port + '/cert/sniffkit.mobileconfig',
        certHash: (certSrv.cert && certSrv.cert.hash) || '',
        firewall: fw.ok ? 'ok' : (fw.code || 'FAILED'),
        firewallCommands: fw.commands || [],
        lastError: '',
      };
      pushState();
      return { ok: true, lan: state.lan, firewall: fw };
    } catch (e) {
      state.lan.lastError = String(e.message || e);
      try { await lan.stopAll(); } catch (err) { /* ignore */ }
      state.lan.enabled = false;
      state.lan.relayPort = 0;
      state.lan.certPort = 0;
      pushState();
      return { ok: false, message: state.lan.lastError, lan: state.lan };
    }
  });

  ipcMain.handle('lan:disable', async () => {
    const ports = [state.lan.relayPort, state.lan.certPort].filter(Boolean);
    try { await lan.stopAll(); } catch (e) { /* ignore */ }
    removeFirewall(ports);
    resetLanState();
    pushState();
    return { ok: true, lan: state.lan };
  });

  ipcMain.handle('lan:preview', async () => {
    if (!state.lan.guideUrl) return { ok: false, message: '局域网模式尚未开启' };
    const local = 'http://127.0.0.1:' + state.lan.certPort + '/';
    try {
      await shell.openExternal(local);
      return { ok: true, url: local };
    } catch (e) {
      return { ok: false, message: String(e.message || e) };
    }
  });

  ipcMain.handle('sessions:clear', async () => {
    records.clear();
    pendingSince.clear();
    try {
      // 让 whistle 返回当前末尾 id，避免旧数据被重新拉回
      const d = whistleCore.getData({ startTime: -2, count: 0 });
      if (d && d.endId) lastId = d.endId;
      else lastId = '0';
    } catch (e) { lastId = '0'; }
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('sessions:reset');
    }
    return { ok: true };
  });

  ipcMain.handle('session:detail', async (e, id) => {
    const rec = records.get(id);
    if (!rec) return null;
    return {
      id: rec.id,
      url: rec.url,
      method: rec.method,
      status: rec.status,
      statusText: rec.statusText,
      mime: rec.mime,
      ext: rec.ext,
      category: rec.category,
      kind: rec.kind,
      isStream: rec.isStream,
      size: rec.size,
      reqSize: rec.reqSize,
      startTime: rec.startTime,
      duration: rec.duration,
      remoteIp: rec.remoteIp,
      clientIp: rec.clientIp,
      httpVersion: rec.httpVersion,
      useH2: rec.useH2,
      pending: rec.pending,
      detail: rec.detail,
    };
  });

  ipcMain.handle('app:open-external', async (e, url) => {
    try {
      const u = String(url || '');
      if (!/^https?:\/\//i.test(u)) return { ok: false, message: '仅支持打开 http/https 链接' };
      await shell.openExternal(u);
      return { ok: true };
    } catch (err) {
      return { ok: false, message: String(err.message || err) };
    }
  });

  ipcMain.handle('app:copy', async (e, text) => {
    clipboard.writeText(String(text == null ? '' : text));
    return { ok: true };
  });

  ipcMain.handle('app:restart-admin', async () => {
    try {
      const exe = process.execPath;
      const appPath = app.getAppPath();
      const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";
      const argPart = app.isPackaged ? '' : ' -ArgumentList ' + q('"' + appPath + '"');
      const ps = 'Start-Process -FilePath ' + q(exe) + argPart + ' -Verb RunAs';
      spawn('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', ps], {
        detached: true, stdio: 'ignore', windowsHide: true,
      }).unref();
      setTimeout(() => app.quit(), 400);
      return { ok: true };
    } catch (err) {
      return { ok: false, message: String(err.message || err) };
    }
  });
}

// ── 生命周期 ────────────────────────────────────────────────────────────────
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    showMainWindow();
  });

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    cert.bind(() => whistleCore.getCertPath());
    state.isAdmin = isAdmin();
    state.forwarding = { on: !!whistleCore.getForward(), target: whistleCore.getForward() };

    // 系统托盘：关闭窗口后隐藏到角标，仍可从托盘恢复或退出
    appTray = createAppTray({
      onShow: () => showMainWindow(),
      onQuit: () => { isQuitting = true; app.quit(); },
      tooltip: 'SniffKit 抓包分析工具',
    });
    if (!appTray) console.warn('[SniffKit] 托盘图标创建失败，关闭窗口将直接退出');

    registerIpc();
    createWindow();
    startPolling();

    try {
      const info = await whistleCore.start({
        port: 8899,
        storage: 'sniffkit',
      });
      state.proxyPort = info.port;
      state.proxyReady = true;
      await refreshCertState();
      pushState();
      console.log('[SniffKit] whistle started on 127.0.0.1:' + info.port);

      // 手机抓包：探测 adb，并清理上次异常退出可能残留的手机代理
      await refreshAdbState().catch(() => false);
      cleanupStalePhone().catch(() => {});
      pushState();
    } catch (e) {
      console.error('[SniffKit] whistle start failed', e);
      state.proxyReady = false;
      pushState();
    }

    // 全局抓包统计刷新
    stateTimer = setInterval(() => {
      if (state.globalCapture.running) {
        const st = globalCapture.getStatus();
        state.globalCapture.stats = st.stats;
        state.globalCapture.lastError = st.lastError || '';
        if (!st.running) state.globalCapture.running = false;
        pushState();
      }
    }, 1000);

    mainWindow && mainWindow.webContents.once('did-finish-load', () => {
      pushState();
      // 通知渲染层重新拉取（如果窗口刷新过）
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('sessions:batch', Array.from(records.values()).map(toListItem));
      }
    });

    if (process.env.SNIFFKIT_SMOKE) {
      require('./smoke').run({
        app, mainWindow, records, whistleCore, state, globalCapture,
        getTray: () => appTray, showMainWindow,
      }).catch((e) => {
        console.error('SMOKE_FATAL', e);
        app.exit(2);
      });
    }
  });

  app.on('activate', () => {
    showMainWindow();
  });

  app.on('before-quit', () => {
    isQuitting = true;
    try { appTray && appTray.destroy(); } catch (e) { /* ignore */ }
    appTray = null;
    try { globalCapture.stop(); } catch (e) { /* ignore */ }
    // 关闭局域网中继与证书站，避免退出后还占着端口
    try { lan.stopAll(); } catch (e) { /* ignore */ }
    // 手机代理必须同步恢复：否则退出后手机还指向已关闭的本机代理，表现为整机断网
    try {
      const saved = state.phone.connected
        ? { serial: state.phone.serial, port: state.phone.port }
        : readPhoneState();
      if (saved && saved.serial) {
        adb.disconnectSync(saved);
        clearPhoneState();
      }
    } catch (e) { /* ignore */ }
    try {
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
      if (stateTimer) { clearInterval(stateTimer); stateTimer = null; }
      if (state.systemProxyOn || fs.existsSync(SYS_PROXY_BACKUP)) {
        systemProxy.disable(SYS_PROXY_BACKUP);
      }
    } catch (e) { /* ignore */ }
  });

  app.on('window-all-closed', () => {
    // 有托盘时，窗口关闭只是隐藏到托盘，不退出；无托盘则按原行为退出
    if (isQuitting || !appTray) app.quit();
  });
}