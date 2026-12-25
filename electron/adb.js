'use strict';

/**
 * 手机（Android）抓包支持
 *
 * 思路：用 `adb reverse` 把手机本机的 127.0.0.1:PORT 反向隧道到电脑上的 whistle 端口，
 * 再用 adb 直接把手机的全局 HTTP 代理设成 127.0.0.1:PORT。
 *
 * 为什么不用「whistle 监听 0.0.0.0 + 手机填电脑局域网 IP」：
 *  - 不把代理暴露到局域网（同网段任何人都能连，风险大）；
 *  - 不受同一 WiFi 限制、不怕路由器 AP 隔离、电脑换 IP 也不用重配；
 *  - whistle 继续只监听 127.0.0.1，抓包内核无需改动。
 *
 * 本模块只负责执行 adb 命令与解析输出，不依赖 electron，便于单元测试。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const https = require('https');
const { execFile, spawnSync } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);
const certhash = require('./certhash');

const ADB_TIMEOUT = 30000;
// 官方源 + 中国大陆可访问的镜像（dl.google.com 在国内常被墙）
const PLATFORM_TOOLS_URL = 'https://dl.google.com/android/repository/platform-tools-latest-windows.zip';
const PLATFORM_TOOLS_MIRRORS = [
  'https://googledownloads.cn/android/repository/platform-tools-latest-windows.zip',
  PLATFORM_TOOLS_URL,
];

let dataDir = '';
let cachedAdbPath = '';

function configure(opts) {
  if (opts && opts.dataDir) dataDir = opts.dataDir;
}

function settingsFile() {
  return path.join(dataDir || os.tmpdir(), 'adb-settings.json');
}

function readSettings() {
  try {
    return JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) || {};
  } catch (e) {
    return {};
  }
}

function writeSettings(patch) {
  try {
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
    fs.writeFileSync(settingsFile(), JSON.stringify(Object.assign(readSettings(), patch), null, 2));
  } catch (e) { /* ignore */ }
}

function isFile(p) {
  try { return fs.statSync(p).isFile(); } catch (e) { return false; }
}

/** adb.exe 的候选位置，按优先级排列 */
function candidatePaths() {
  const list = [];
  const custom = readSettings().adbPath;
  if (custom) list.push(custom);
  try { list.push(path.join(process.resourcesPath, 'bin', 'adb.exe')); } catch (e) { /* ignore */ }
  list.push(path.join(__dirname, '..', 'bin', 'adb.exe'));
  if (dataDir) {
    // 「下载并配置 adb」解压后的位置（zip 内层还有一层 platform-tools）
    list.push(path.join(dataDir, 'platform-tools', 'adb.exe'));
    list.push(path.join(dataDir, 'platform-tools', 'platform-tools', 'adb.exe'));
  }
  const env = process.env;
  for (const k of ['ANDROID_HOME', 'ANDROID_SDK_ROOT']) {
    if (env[k]) list.push(path.join(env[k], 'platform-tools', 'adb.exe'));
  }
  if (env.LOCALAPPDATA) list.push(path.join(env.LOCALAPPDATA, 'Android', 'Sdk', 'platform-tools', 'adb.exe'));
  if (env.USERPROFILE) list.push(path.join(env.USERPROFILE, 'AppData', 'Local', 'Android', 'Sdk', 'platform-tools', 'adb.exe'));
  list.push('C:\\Android\\platform-tools\\adb.exe', 'D:\\Android\\platform-tools\\adb.exe', 'C:\\platform-tools\\adb.exe');
  return list;
}

/** 找到可用的 adb，找不到返回 ''（此时回退尝试 PATH 里的 adb） */
async function findAdb(force) {
  if (!force && cachedAdbPath && (cachedAdbPath === 'adb' || isFile(cachedAdbPath))) return cachedAdbPath;
  cachedAdbPath = '';
  for (const p of candidatePaths()) {
    if (isFile(p)) {
      try {
        await runRaw(p, ['version']);
        cachedAdbPath = p;
        return p;
      } catch (e) { /* 这个 exe 跑不起来，继续找下一个 */ }
    }
  }
  // 最后回退到 PATH 中的 adb
  try {
    await runRaw('adb', ['version']);
    cachedAdbPath = 'adb';
    return 'adb';
  } catch (e) {
    return '';
  }
}

function setAdbPath(p) {
  cachedAdbPath = p || '';
  writeSettings({ adbPath: cachedAdbPath });
  return cachedAdbPath;
}

function getAdbPath() {
  return cachedAdbPath;
}

function runRaw(exe, args) {
  return execFileAsync(exe, args, { windowsHide: true, timeout: ADB_TIMEOUT, maxBuffer: 8 * 1024 * 1024 });
}

async function runAdb(args) {
  const exe = cachedAdbPath || (await findAdb());
  if (!exe) {
    const err = new Error('未找到 adb，请先在「手机抓包」面板里点击「下载并配置 adb」');
    err.code = 'ADB_MISSING';
    throw err;
  }
  try {
    return await runRaw(exe, args);
  } catch (e) {
    if (e && (e.code === 'ENOENT' || /ENOENT/.test(String(e.message)))) {
      cachedAdbPath = '';
      const err = new Error('未找到 adb，请先在「手机抓包」面板里点击「下载并配置 adb」');
      err.code = 'ADB_MISSING';
      throw err;
    }
    if (e && e.killed) {
      const err = new Error('adb 命令超时，请确认手机已解锁并允许 USB 调试');
      err.code = 'ADB_TIMEOUT';
      throw err;
    }
    const err = new Error(String((e && (e.stderr || e.message)) || e).trim() || 'adb 命令执行失败');
    err.code = 'ADB_FAILED';
    err.raw = e;
    throw err;
  }
}

/**
 * 解析 `adb devices -l` 输出
 * 例：
 *   List of devices attached
 *   R58M12ABCDE   device product:beyond1lte model:SM_G973N device:beyond1lte transport_id:1
 *   1234567890    unauthorized
 */
function parseDevices(text) {
  const out = [];
  const lines = String(text || '').split(/\r?\n/);
  let started = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (!started) {
      if (/^List of devices attached/i.test(line)) started = true;
      continue;
    }
    if (!line || line.startsWith('*')) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 2) continue;
    const serial = parts[0];
    const state = parts[1];
    const item = { serial, state, model: '', product: '', device: '', transportId: '' };
    for (let i = 2; i < parts.length; i++) {
      const m = /^([a-z_]+):(.*)$/i.exec(parts[i]);
      if (!m) continue;
      const k = m[1].toLowerCase();
      if (k === 'model') item.model = m[2].replace(/_/g, ' ');
      else if (k === 'product') item.product = m[2];
      else if (k === 'device') item.device = m[2];
      else if (k === 'transport_id') item.transportId = m[2];
    }
    if (!item.model) item.model = item.device || serial;
    out.push(item);
  }
  return out;
}

function deviceStateLabel(state) {
  return {
    device: '已授权',
    unauthorized: '未授权（请在手机上点「允许」）',
    offline: '离线',
    bootloader: 'bootloader',
    recovery: 'recovery',
    authorizing: '授权中',
  }[state] || state;
}

async function listDevices() {
  const r = await runAdb(['devices', '-l']);
  const devices = parseDevices(r.stdout || '');
  return devices.map((d) => Object.assign({}, d, { stateLabel: deviceStateLabel(d.state) }));
}

function pickDevice(devices, serial) {
  const usable = (devices || []).filter((d) => d.state === 'device');
  if (serial) {
    const hit = (devices || []).find((d) => d.serial === serial);
    if (!hit) {
      const err = new Error('指定的手机已断开，请重新连接数据线后刷新设备列表');
      err.code = 'DEVICE_GONE';
      throw err;
    }
    if (hit.state !== 'device') {
      const err = new Error('手机尚未授权调试（' + hit.stateLabel + '）：请解锁手机，在弹窗里点「允许」后重试');
      err.code = 'DEVICE_UNAUTHORIZED';
      throw err;
    }
    return hit;
  }
  if (!usable.length) {
    const err = new Error('未检测到可用的手机：请用数据线连接、打开「开发者选项 → USB 调试」，并在手机上点「允许」');
    err.code = 'NO_DEVICE';
    throw err;
  }
  return usable[0];
}

/** 连接：建立反向隧道 + 设置手机全局代理 */
async function connect(opts) {
  const port = Number((opts && opts.port) || 0);
  if (!port) throw new Error('抓包内核端口无效，请等待抓包内核就绪后重试');
  const devices = await listDevices();
  const dev = pickDevice(devices, opts && opts.serial);
  const serial = dev.serial;
  const steps = [];

  await runAdb(['-s', serial, 'reverse', 'tcp:' + port, 'tcp:' + port]);
  steps.push('反向隧道 tcp:' + port + ' → 本机 ' + port);

  await runAdb(['-s', serial, 'shell', 'settings', 'put', 'global', 'http_proxy', '127.0.0.1:' + port]);
  steps.push('手机代理 → 127.0.0.1:' + port);

  // 校验代理是否真的写进去了（个别 ROM 会忽略该设置）
  let proxyValue = '';
  try {
    const g = await runAdb(['-s', serial, 'shell', 'settings', 'get', 'global', 'http_proxy']);
    proxyValue = String(g.stdout || '').trim();
  } catch (e) { /* ignore */ }
  const proxyOk = proxyValue === '127.0.0.1:' + port;

  // 校验反向隧道
  let reverseOk = false;
  try {
    const rl = await runAdb(['-s', serial, 'reverse', '--list']);
    reverseOk = String(rl.stdout || '').includes('tcp:' + port);
  } catch (e) { /* ignore */ }

  if (!reverseOk) throw new Error('反向隧道建立失败，请确认数据线连接稳定后重试');

  return {
    serial,
    model: dev.model,
    port,
    proxy: '127.0.0.1:' + port,
    proxyOk,
    reverseOk,
    steps,
    warning: proxyOk ? '' : '手机可能未应用代理设置（部分定制系统会忽略）：请手动在手机 WiFi 设置里把代理填成 127.0.0.1:' + port,
  };
}

/** 断开：恢复手机代理 + 移除反向隧道（尽量做，失败不抛错） */
async function disconnect(opts) {
  const port = Number((opts && opts.port) || 0);
  const serial = (opts && opts.serial) || '';
  const devices = serial ? [{ serial }] : await listDevices();
  const targets = devices.map((d) => d.serial).filter(Boolean);
  const errors = [];
  for (const s of targets) {
    try { await runAdb(['-s', s, 'shell', 'settings', 'put', 'global', 'http_proxy', ':0']); } catch (e) { errors.push(String(e.message || e)); }
    if (port) {
      try { await runAdb(['-s', s, 'reverse', '--remove', 'tcp:' + port]); } catch (e) { errors.push(String(e.message || e)); }
    }
  }
  return { ok: errors.length === 0, errors };
}

/**
 * 退出应用时的同步清理：必须同步执行，否则进程先退、手机停留在「代理指向已关闭的电脑」
 * 表现就是手机突然全部断网，用户会以为坏了。
 */
function disconnectSync(opts) {
  const port = Number((opts && opts.port) || 0);
  const serial = (opts && opts.serial) || '';
  const exe = cachedAdbPath || '';
  if (!exe) return false;
  // 记录过的 adb 路径可能已被删除/卸载；此时直接放弃，避免 spawn 一个不存在的文件
  if (exe !== 'adb' && !isFile(exe)) return false;
  const tryRun = (args) => {
    try {
      spawnSync(exe, args, { windowsHide: true, timeout: 4000, stdio: 'ignore' });
      return true;
    } catch (e) { return false; }
  };
  let ok = false;
  if (serial) {
    ok = tryRun(['-s', serial, 'shell', 'settings', 'put', 'global', 'http_proxy', ':0']) || ok;
    if (port) ok = tryRun(['-s', serial, 'reverse', '--remove', 'tcp:' + port]) || ok;
  }
  return ok;
}

/**
 * 是否已获得 root：先试 `su -c id`，再试 `adb root`（模拟器 / userdebug 系统）
 * 返回 { rooted, method, detail }
 */
async function isRooted(serial) {
  const probe = async () => {
    try {
      const r = await runAdb(['-s', serial, 'shell', 'su', '-c', 'id']);
      const out = String(r.stdout || '').trim();
      if (/uid=0/.test(out)) return out;
    } catch (e) { /* 没有 su */ }
    return '';
  };
  let out = await probe();
  if (out) return { rooted: true, method: 'su', detail: out };
  try {
    const r = await runAdb(['-s', serial, 'root']);
    const msg = (String(r.stdout || '') + String(r.stderr || '')).trim();
    if (/restarting adb as root|cannot run as root|already running as root/i.test(msg)) {
      await new Promise((res) => setTimeout(res, 1500));
      out = await probe();
      if (out) return { rooted: true, method: 'adb root', detail: out };
      return { rooted: false, method: 'adb root', detail: msg };
    }
    return { rooted: false, method: '', detail: msg };
  } catch (e) {
    return { rooted: false, method: '', detail: String(e.message || e) };
  }
}

/**
 * 把根证书装进安卓「系统证书区」（/system/etc/security/cacerts/<hash>.0）
 *
 * Android 7 起 App 默认只信任系统证书，用户证书对 App 无效，所以要写系统区（需要 root）。
 * 文件名必须是 OpenSSL subject_hash_old，名字错了系统会直接忽略这个证书。
 */
async function pushSystemCert(opts) {
  const certPath = (opts && opts.certPath) || '';
  if (!certPath || !isFile(certPath)) throw new Error('根证书尚未生成，请等待抓包内核就绪');
  const devices = await listDevices();
  const dev = pickDevice(devices, opts && opts.serial);
  const serial = dev.serial;

  const info = certhash.inspect(fs.readFileSync(certPath));
  const name = info.fileName; // <hash>.0
  const tmpRemote = '/data/local/tmp/' + name;
  const sysDir = '/system/etc/security/cacerts';
  const steps = [];

  const root = await isRooted(serial);
  if (!root.rooted) {
    const err = new Error(
      '这台手机没有 root（su 不可用）：Android 7 起 App 只信任系统证书，没有 root 无法写入系统证书区。'
      + '可以改用「浏览器 / App 自带 WebView」这类信任用户证书的场景，或使用 App 的 debug 包、LSPosed 模块。'
    );
    err.code = 'NO_ROOT';
    throw err;
  }
  steps.push('已获得 root（' + (root.method || 'su') + '）');

  await runAdb(['-s', serial, 'push', certPath, tmpRemote]);
  steps.push('证书已推送到 ' + tmpRemote);

  const su = async (cmd) => {
    const r = await runAdb(['-s', serial, 'shell', "su -c '" + String(cmd).replace(/'/g, "'\\''") + "'"]);
    return (String(r.stdout || '') + String(r.stderr || '')).trim();
  };

  // 重新挂载成可写：不同 Android 版本挂载点不同，逐个试
  let remounted = false;
  for (const target of ['/system', '/']) {
    try {
      const out = await su('mount -o rw,remount ' + target + ' 2>&1');
      if (!/denied|read-only|No such|not permitted|failed/i.test(out)) {
        remounted = true;
        steps.push('已重新挂载 ' + target + ' 为可写');
        break;
      }
    } catch (e) { /* 试下一个 */ }
  }
  if (!remounted) {
    // 有的系统用 mount -o remount,rw / 才生效，再试一次，失败也继续（可能本来就是可写）
    try { await su('mount -o remount,rw / 2>&1'); } catch (e) { /* ignore */ }
    steps.push('重新挂载未确认成功，继续尝试写入（Android 10+ 动态分区常见）');
  }

  const copyOut = await su(
    'mkdir -p ' + sysDir + ' && cp ' + tmpRemote + ' ' + sysDir + '/' + name
    + ' && chmod 644 ' + sysDir + '/' + name
    + ' && chown root:root ' + sysDir + '/' + name
    + ' && ls -l ' + sysDir + '/' + name
  );
  if (!new RegExp(name.replace('.', '\\.')).test(copyOut)) {
    const err = new Error(
      '写入系统证书区失败：' + (copyOut || '无输出')
      + '。Android 10+ 的系统分区只读（动态分区），需要 Magisk 模块把证书挂进去。'
    );
    err.code = 'SYSTEM_WRITE_FAILED';
    throw err;
  }
  steps.push('已写入 ' + sysDir + '/' + name);

  // 尽量恢复只读，避免影响系统 OTA
  try { await su('mount -o ro,remount /system 2>&1'); } catch (e) { /* ignore */ }
  try { await runAdb(['-s', serial, 'shell', 'rm', '-f', tmpRemote]); } catch (e) { /* ignore */ }

  return { serial, name, hash: info.hash, path: sysDir + '/' + name, steps, detail: copyOut };
}

/** 把根证书推到手机下载目录，并打开手机的「安全设置」页引导安装 */
async function pushCert(opts) {
  const certPath = (opts && opts.certPath) || '';
  if (!certPath || !isFile(certPath)) throw new Error('根证书尚未生成，请等待抓包内核就绪');
  const devices = await listDevices();
  const dev = pickDevice(devices, opts && opts.serial);
  const remote = '/sdcard/Download/sniffkit-root-' + crypto.createHash('sha1').update(String(Date.now())).digest('hex').slice(0, 6) + '.crt';
  await runAdb(['-s', dev.serial, 'push', certPath, remote]);
  let opened = false;
  try {
    await runAdb(['-s', dev.serial, 'shell', 'am', 'start', '-a', 'android.settings.SECURITY_SETTINGS']);
    opened = true;
  } catch (e) { /* 部分机型没有这个 Activity，忽略 */ }
  return { serial: dev.serial, remote, opened };
}

/** 下载官方 platform-tools（用户点击后才执行，不预置二进制；失败自动换镜像） */
async function downloadPlatformTools(onProgress) {
  const dir = path.join(dataDir || os.tmpdir(), 'platform-tools');
  const errors = [];
  for (const url of PLATFORM_TOOLS_MIRRORS) {
    const zipPath = path.join(os.tmpdir(), 'sniffkit-platform-tools-' + Date.now() + '.zip');
    try {
      await downloadTo(url, zipPath, onProgress);
      unzip(zipPath, dir);
      try { fs.unlinkSync(zipPath); } catch (e) { /* ignore */ }
      const found = [
        path.join(dir, 'adb.exe'),
        path.join(dir, 'platform-tools', 'adb.exe'),
      ].find(isFile);
      if (!found) throw new Error('解压后未找到 adb.exe，请手动指定');
      setAdbPath(found);
      return { path: found, dir, source: url };
    } catch (e) {
      errors.push(url + ' → ' + String(e.message || e));
      try { fs.unlinkSync(zipPath); } catch (err) { /* ignore */ }
    }
  }
  throw new Error('下载 platform-tools 失败（' + errors.join('；') + '）。可在面板里「手动指定 adb.exe」，或手动下载后选择。');
}

function downloadTo(url, zipPath, onProgress) {
  return new Promise((resolve, reject) => {
    const get = (u, depth) => {
      const req = https.get(u, { headers: { 'User-Agent': 'SniffKit' }, timeout: 30000 }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && depth < 3) {
          res.resume();
          const next = /^https?:\/\//i.test(res.headers.location)
            ? res.headers.location
            : new URL(res.headers.location, u).toString();
          get(next, depth + 1);
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error('HTTP ' + res.statusCode));
          return;
        }
        const total = Number(res.headers['content-length'] || 0);
        let received = 0;
        let lastTick = 0;
        const ws = fs.createWriteStream(zipPath);
        res.on('data', (chunk) => {
          received += chunk.length;
          const now = Date.now();
          if (onProgress && now - lastTick > 200) {
            lastTick = now;
            onProgress({ received, total, pct: total ? Math.round((received / total) * 100) : 0 });
          }
        });
        res.pipe(ws);
        ws.on('error', reject);
        ws.on('finish', () => resolve({ bytes: received }));
      });
      req.on('timeout', () => req.destroy(new Error('下载超时')));
      req.on('error', reject);
    };
    get(url, 0);
  });
}

function unzip(zipPath, dest) {
  fs.mkdirSync(dest, { recursive: true });
  const r = spawnSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command',
    'Expand-Archive -LiteralPath \'' + zipPath + '\' -DestinationPath \'' + dest + '\' -Force',
  ], { windowsHide: true, timeout: 120000, stdio: 'ignore' });
  if (r.status !== 0) throw new Error('解压 platform-tools 失败，可手动下载后在面板里指定 adb.exe');
}

module.exports = {
  configure,
  findAdb,
  getAdbPath,
  setAdbPath,
  parseDevices,
  deviceStateLabel,
  listDevices,
  connect,
  disconnect,
  disconnectSync,
  pushCert,
  isRooted,
  pushSystemCert,
  downloadPlatformTools,
  candidatePaths,
  PLATFORM_TOOLS_URL,
  PLATFORM_TOOLS_MIRRORS,
};