'use strict';

/**
 * Windows 系统代理设置（HKCU Internet Settings）与刷新（WinINet InternetSetOption）
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const koffi = require('koffi');

const REG_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
const V_NAMES = ['ProxyEnable', 'ProxyServer', 'ProxyOverride'];

let wininet = null;
function refreshWinInet() {
  try {
    if (!wininet) wininet = koffi.load('wininet.dll');
    if (!refreshWinInet.settings) refreshWinInet.settings = wininet.func('bool __stdcall InternetSetOptionW(void *hInternet, uint32_t dwOption, void *lpBuffer, uint32_t dwBufferLength)');
    // 39 = INTERNET_OPTION_SETTINGS_CHANGED, 37 = INTERNET_OPTION_REFRESH
    refreshWinInet.settings(null, 39, null, 0);
    refreshWinInet.settings(null, 37, null, 0);
  } catch (e) {
    // 广播 WM_SETTINGCHANGE 作为兜底可省略，模拟器/受限环境失败不影响主流程
    console.error('[system-proxy] refresh failed:', e.message);
  }
}

function regQueryValue(name) {
  let out = '';
  try {
    out = execFileSync('reg.exe', ['query', REG_KEY, '/v', name], { windowsHide: true, encoding: 'utf8' });
  } catch (e) {
    return null; // 值不存在
  }
  const re = new RegExp('^\\s*' + name + '\\s+(REG_[A-Z_]+)\\s+(.*)$', 'm');
  const m = out.match(re);
  if (!m) return null;
  return { type: m[1], raw: m[2].trim() };
}

function regAddDword(name, val) {
  execFileSync('reg.exe', ['add', REG_KEY, '/v', name, '/t', 'REG_DWORD', '/d', String(val), '/f'], { windowsHide: true, stdio: 'ignore' });
}

function regAddSz(name, val) {
  execFileSync('reg.exe', ['add', REG_KEY, '/v', name, '/t', 'REG_SZ', '/d', val, '/f'], { windowsHide: true, stdio: 'ignore' });
}

function regDelete(name) {
  try {
    execFileSync('reg.exe', ['delete', REG_KEY, '/v', name, '/f'], { windowsHide: true, stdio: 'ignore' });
  } catch (e) { /* ignore */ }
}

function readState() {
  const enable = regQueryValue('ProxyEnable');
  const server = regQueryValue('ProxyServer');
  const override = regQueryValue('ProxyOverride');
  let enabled = false;
  if (enable && enable.raw) {
    enabled = /^0x[0-9a-f]+$/i.test(enable.raw) ? parseInt(enable.raw, 16) !== 0 : enable.raw !== '0';
  }
  return {
    proxyEnable: enabled,
    proxyServer: server ? server.raw : '',
    proxyOverride: override ? override.raw : '',
  };
}

function backupToFile(file) {
  const st = readState();
  try {
    const payload = Object.assign({ ts: Date.now() }, st);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(payload, null, 2), 'utf8');
  } catch (e) { console.error('[system-proxy] backup failed', e); }
  return st;
}

function restoreFromFile(file) {
  let st = null;
  try {
    if (fs.existsSync(file)) st = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) { st = null; }
  try {
    if (st && typeof st === 'object') {
      if (st.proxyEnable) regAddDword('ProxyEnable', 1);
      else regAddDword('ProxyEnable', 0);
      if (st.proxyServer) regAddSz('ProxyServer', st.proxyServer);
      else regDelete('ProxyServer');
      if (st.proxyOverride !== undefined) {
        if (st.proxyOverride) regAddSz('ProxyOverride', st.proxyOverride);
        else regDelete('ProxyOverride');
      }
    } else {
      regAddDword('ProxyEnable', 0);
    }
  } catch (e) {
    console.error('[system-proxy] restore failed', e);
  }
  try { fs.unlinkSync(file); } catch (e) { /* ignore */ }
  refreshWinInet();
}

/** 开启系统代理：指向 127.0.0.1:port */
function enable(port, backupFile) {
  const cur = readState();
  const alreadyOurs = cur.proxyEnable && cur.proxyServer === ('127.0.0.1:' + port);
  if (!alreadyOurs) {
    // 保存原始设置（只在第一次备份时写入；若已有备份说明上次未正常恢复，保留原值）
    if (!fs.existsSync(backupFile)) {
      backupToFile(backupFile);
    }
    regAddSz('ProxyServer', '127.0.0.1:' + port);
    regAddDword('ProxyEnable', 1);
    refreshWinInet();
  }
  return readState();
}

/** 关闭系统代理并恢复原始设置 */
function disable(backupFile) {
  if (fs.existsSync(backupFile)) {
    restoreFromFile(backupFile);
  } else {
    try { regAddDword('ProxyEnable', 0); } catch (e) { /* ignore */ }
    refreshWinInet();
  }
  return readState();
}

function isOurProxyOn(port) {
  const st = readState();
  return !!(st.proxyEnable && st.proxyServer === ('127.0.0.1:' + port));
}

module.exports = { enable, disable, isOurProxyOn, readState, refreshWinInet };