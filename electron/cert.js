'use strict';

/**
 * whistle 根证书管理：查询、安装到当前用户「受信任的根证书颁发机构」、导出
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

let getCertPathFn = () => '';
function bind(getCertPath) { getCertPathFn = getCertPath; }

function getInfo() {
  const p = getCertPathFn();
  if (!p || !fs.existsSync(p)) return null;
  try {
    const x = new crypto.X509Certificate(fs.readFileSync(p));
    return {
      path: p,
      subject: String(x.subject).split('\n')[0].replace(/^CN=/, ''),
      subjectFull: x.subject,
      sha1: x.fingerprint,
      sha1Hex: x.fingerprint.replace(/:/g, '').toLowerCase(),
      validTo: x.validTo,
      validFrom: x.validFrom,
    };
  } catch (e) {
    return null;
  }
}

async function isInstalled() {
  const info = getInfo();
  if (!info) return false;
  try {
    await execFileAsync('certutil', ['-user', '-store', 'Root', info.sha1Hex], { windowsHide: true, timeout: 15000 });
    return true;
  } catch (e) {
    return false;
  }
}

async function install() {
  const info = getInfo();
  if (!info) throw new Error('根证书尚未生成，请先启动抓包内核');
  try {
    // 该命令会弹出 Windows「安全警告」确认框，需要用户点击“是”
    await execFileAsync('certutil', ['-user', '-addstore', '-f', 'Root', info.path], { windowsHide: true, timeout: 120000 });
  } catch (e) {
    if (e && e.killed) throw new Error('安装证书超时：请在系统弹出的安全警告中点击“是”');
    throw new Error('安装证书失败：请在弹出的安全警告中点击“是”后重试（或以管理员身份运行）');
  }
  return await isInstalled();
}

async function uninstall() {
  const info = getInfo();
  if (!info) return true;
  try {
    await execFileAsync('certutil', ['-user', '-delstore', 'Root', info.sha1Hex], { windowsHide: true, timeout: 30000 });
  } catch (e) { /* ignore */ }
  return !(await isInstalled());
}

function exportTo(dest) {
  const info = getInfo();
  if (!info) throw new Error('根证书尚未生成');
  try { fs.mkdirSync(path.dirname(dest), { recursive: true }); } catch (e) { /* ignore */ }
  fs.copyFileSync(info.path, dest);
  return dest;
}

module.exports = { bind, getInfo, isInstalled, install, uninstall, exportTo };