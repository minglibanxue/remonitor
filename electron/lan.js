'use strict';

/**
 * 局域网模式（抓手机 / 平板 / 电视 / 模拟器，不需要数据线）
 *
 * 做两件事，都不碰 whistle 内核：
 *  1) TCP 中继：监听 0.0.0.0:relayPort，把连接原样转给 127.0.0.1:whistlePort。
 *     手机 WiFi 里把 HTTP 代理填成「电脑IP:relayPort」即可。HTTPS 的 CONNECT 也是原样中继，
 *     所以不需要改 whistle 的监听地址，也不会因为重开内核把会话列表清掉。
 *  2) 证书下载站：监听 0.0.0.0:certPort，手机浏览器直接打开就能下载证书
 *     （iOS 描述文件 / Android 用户证书 / 安卓系统证书 <hash>.0），不用再找文件传过去。
 *
 * 为什么用中继而不是让 whistle 监听 0.0.0.0：
 *  - whistle 的监听地址只能在启动时决定，改一次就得重启内核（会话丢失、还要等十几秒）；
 *  - 中继按需开关，关掉后本机对局域网不再有任何监听端口。
 */

const fs = require('fs');
const os = require('os');
const net = require('net');
const http = require('http');
const crypto = require('crypto');
const certhash = require('./certhash');

const VIRTUAL_IFACE_RE = /(vmware|virtualbox|vethernet|hyper-v|loopback|docker|wsl|tailscale|zerotier|tap|tun)/i;

let relayServer = null;
let certServer = null;
let relayPort = 0;
let certPort = 0;
let relaySockets = new Set();
let relayStats = { connections: 0, active: 0 };
let certData = null; // { hash, pem, der, subject, validTo }

/** 列出可用于手机连接的 IPv4 地址（过滤回环、APIPA、虚拟网卡） */
function listIPv4() {
  const out = [];
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const ni of ifaces[name] || []) {
      const family = ni.family;
      if (family !== 'IPv4' && family !== 4) continue;
      if (ni.internal) continue;
      if (/^169\.254\./.test(ni.address)) continue;
      const virtual = VIRTUAL_IFACE_RE.test(name);
      // 家用/办公网段排前面，虚拟网卡（VMware/Hyper-V 等）排最后
      let score = 0;
      if (/^192\.168\./.test(ni.address)) score = 0;
      else if (/^10\./.test(ni.address)) score = 1;
      else if (/^172\.(1[6-9]|2\d|3[01])\./.test(ni.address)) score = 2;
      else score = 3;
      out.push({ name, address: ni.address, virtual, score: score + (virtual ? 10 : 0) });
    }
  }
  out.sort((a, b) => a.score - b.score);
  return out.map(({ name, address, virtual }) => ({ name, address, virtual }));
}

function isPortFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.once('listening', () => s.close(() => resolve(true)));
    s.listen(port, '0.0.0.0');
  });
}

/** 找一个从 listenPort 开始可用的端口 */
async function pickPort(preferred) {
  for (let p = preferred; p < preferred + 20; p++) {
    if (await isPortFree(p)) return p;
  }
  return await new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '0.0.0.0', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

// ── 1) TCP 中继 ─────────────────────────────────────────────────────────────
function startRelay(opts) {
  const targetPort = Number((opts && opts.targetPort) || 0);
  if (!targetPort) return Promise.reject(new Error('抓包内核端口无效'));
  const preferred = Number((opts && opts.port) || 8899);
  return pickPort(preferred).then((port) => new Promise((resolve, reject) => {
    const server = net.createServer((client) => {
      relayStats.connections++;
      relayStats.active++;
      const upstream = net.connect({ host: '127.0.0.1', port: targetPort });
      relaySockets.add(client);
      relaySockets.add(upstream);
      let done = false;
      const cleanup = () => {
        relaySockets.delete(client);
        relaySockets.delete(upstream);
        if (!done) {
          done = true;
          relayStats.active = Math.max(0, relayStats.active - 1);
        }
      };
      const kill = () => {
        try { client.destroy(); } catch (e) { /* ignore */ }
        try { upstream.destroy(); } catch (e) { /* ignore */ }
        cleanup();
      };
      client.on('error', kill);
      upstream.on('error', kill);
      client.on('close', cleanup);
      upstream.on('close', cleanup);
      client.pipe(upstream);
      upstream.pipe(client);
    });
    server.once('error', reject);
    server.listen(port, '0.0.0.0', () => {
      relayServer = server;
      relayPort = server.address().port;
      resolve({ port: relayPort });
    });
  }));
}

function stopRelay() {
  for (const s of relaySockets) {
    try { s.destroy(); } catch (e) { /* ignore */ }
  }
  relaySockets = new Set();
  relayStats = { connections: 0, active: 0 };
  const srv = relayServer;
  relayServer = null;
  relayPort = 0;
  return new Promise((resolve) => {
    if (!srv) return resolve();
    try { srv.close(() => resolve()); } catch (e) { resolve(); }
    // 兜底：close 回调偶发不触发
    setTimeout(resolve, 800);
  });
}

// ── 2) 证书下载站 ───────────────────────────────────────────────────────────
function loadCert(certPath) {
  const buf = fs.readFileSync(certPath);
  const info = certhash.inspect(buf);
  certData = info;
  return info;
}

function uuidFrom(seed) {
  const h = crypto.createHash('md5').update(String(seed)).digest('hex').toUpperCase();
  return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20, 32)].join('-');
}

function buildMobileconfig(info) {
  const b64 = info.der.toString('base64');
  const id = uuidFrom(info.hash + '-leaf');
  const pid = uuidFrom(info.hash + '-profile');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>PayloadContent</key>',
    '  <array>',
    '    <dict>',
    '      <key>PayloadCertificateFileName</key><string>sniffkit-root.cer</string>',
    '      <key>PayloadContent</key>',
    '      <data>' + b64 + '</data>',
    '      <key>PayloadDescription</key><string>安装后 iOS 才会信任 SniffKit 抓到的 HTTPS 流量</string>',
    '      <key>PayloadDisplayName</key><string>SniffKit 根证书</string>',
    '      <key>PayloadIdentifier</key><string>com.sniffkit.rootca.' + info.hash + '</string>',
    '      <key>PayloadType</key><string>com.apple.security.root</string>',
    '      <key>PayloadUUID</key><string>' + id + '</string>',
    '      <key>PayloadVersion</key><integer>1</integer>',
    '    </dict>',
    '  </array>',
    '  <key>PayloadDescription</key><string>SniffKit 抓包根证书（仅本机自用）</string>',
    '  <key>PayloadDisplayName</key><string>SniffKit 抓包证书</string>',
    '  <key>PayloadIdentifier</key><string>com.sniffkit.profile.' + info.hash + '</string>',
    '  <key>PayloadRemovalDisallowed</key><false/>',
    '  <key>PayloadType</key><string>Configuration</string>',
    '  <key>PayloadUUID</key><string>' + pid + '</string>',
    '  <key>PayloadVersion</key><integer>1</integer>',
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function guidePage({ proxyHost, proxyPort, info, requestHost }) {
  const host = esc(requestHost || proxyHost || '电脑IP');
  const certBase = 'http://' + host;
  return `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>SniffKit 手机抓包</title>
<style>
:root{color-scheme:light}
*{box-sizing:border-box}
body{margin:0;padding:18px 16px 40px;font:15px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;background:#f6f7f9;color:#1d2125}
h1{margin:0 0 4px;font-size:19px}
.sub{color:#6b7280;font-size:13px;margin-bottom:18px}
.card{background:#fff;border:1px solid #e3e6ea;border-radius:14px;padding:14px 15px;margin-bottom:14px;box-shadow:0 1px 2px rgba(16,24,40,.04)}
.card h2{margin:0 0 10px;font-size:14px;letter-spacing:.2px;color:#111827}
code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;background:#f1f3f5;border:1px solid #e3e6ea;border-radius:6px;padding:1px 6px;font-size:13px}
.kv{display:flex;justify-content:space-between;gap:10px;padding:7px 0;border-bottom:1px dashed #eceef1;font-size:14px}
.kv:last-child{border-bottom:none}
.kv b{font-family:ui-monospace,Menlo,monospace}
ol{padding-left:20px;margin:8px 0 0}
ol li{margin-bottom:6px}
a.btn{display:block;text-align:center;text-decoration:none;padding:12px;border-radius:11px;background:#2563eb;color:#fff;font-weight:600;margin-top:10px}
a.btn.ghost{background:#fff;color:#2563eb;border:1px solid #c7d2fe}
.tip{background:#fff8e6;border:1px solid #f5d98a;color:#7a5b00;border-radius:10px;padding:10px 12px;font-size:13px}
.foot{color:#9aa1a9;font-size:12px;text-align:center;margin-top:22px}
</style></head><body>
<h1>SniffKit 手机抓包</h1>
<div class="sub">同一 WiFi 下用手机浏览器打开本页即可完成配置</div>

<div class="card">
<h2>第一步 · 在手机上设置代理</h2>
<div class="kv"><span>代理类型</span><b>手动 / Manual</b></div>
<div class="kv"><span>服务器</span><b>${esc(proxyHost)}</b></div>
<div class="kv"><span>端口</span><b>${esc(proxyPort)}</b></div>
<ol>
<li>iPhone：设置 → 无线局域网 → 点当前 WiFi 右侧 ⓘ → 配置代理 → 手动</li>
<li>安卓：WiFi → 长按当前网络 → 修改网络 → 高级 → 代理 → 手动</li>
<li>填上面的服务器和端口，保存</li>
</ol>
</div>

<div class="card">
<h2>第二步 · 安装根证书</h2>
<a class="btn" href="/cert/sniffkit.mobileconfig">iPhone / iPad 安装描述文件</a>
<a class="btn ghost" href="/cert/root.crt">安卓安装用户证书</a>
<a class="btn ghost" href="/cert/${esc(info.hash)}.0">下载系统证书文件 ${esc(info.hash)}.0</a>
<div class="tip" style="margin-top:12px">
iPhone 装完描述文件后，还要去「设置 → 通用 → 关于本机 → 证书信任设置」把 <b>SniffKit 根证书</b> 打开，否则 HTTPS 仍然是锁着的。<br>
安卓装完用户证书后，浏览器能抓了；<b>App 的 HTTPS 还要系统证书</b>（Android 7 起 App 默认不信任用户证书）：root 机用桌面端「装进系统证书区」，没 root 只能用 App 自己的 debug 包或 LSPosed 模块。
</div>
</div>

<div class="card">
<h2>证书信息</h2>
<div class="kv"><span>Subject</span><b style="font-size:12px">${esc(String(info.subject || '').split('\n')[0])}</b></div>
<div class="kv"><span>系统证书文件名</span><b>${esc(info.hash)}.0</b></div>
<div class="kv"><span>有效期至</span><b style="font-size:12px">${esc(info.validTo)}</b></div>
</div>

<div class="foot">SniffKit · 仅用于本机自用抓包调试</div>
</body></html>`;
}

function startCertServer(opts) {
  const certPath = (opts && opts.certPath) || '';
  const proxyHost = (opts && opts.proxyHost) || '';
  const proxyPort = Number((opts && opts.proxyPort) || 0);
  const preferred = Number((opts && opts.port) || 8900);
  if (!certPath || !fs.existsSync(certPath)) return Promise.reject(new Error('根证书尚未生成，请等待抓包内核就绪'));
  const info = loadCert(certPath);

  return pickPort(preferred).then((port) => new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const url = String(req.url || '/').split('?')[0];
      const hostHeader = String(req.headers.host || '').replace(/:\d+$/, '');
      const send = (code, headers, body) => {
        res.writeHead(code, Object.assign({ 'Cache-Control': 'no-store' }, headers));
        res.end(body);
      };
      if (url === '/' || url === '/index.html') {
        return send(200, { 'Content-Type': 'text/html; charset=utf-8' }, guidePage({
          proxyHost: hostHeader || proxyHost, proxyPort, info, requestHost: hostHeader || proxyHost,
        }));
      }
      if (url === '/cert/root.crt' || url === '/root.crt') {
        return send(200, {
          'Content-Type': 'application/x-x509-ca-cert',
          'Content-Disposition': 'attachment; filename="sniffkit-root.crt"',
        }, info.der);
      }
      if (url === '/cert/root.pem' || url === '/root.pem') {
        return send(200, { 'Content-Type': 'application/x-pem-file' }, info.pem);
      }
      if (url === '/cert/sniffkit.mobileconfig' || url === '/sniffkit.mobileconfig') {
        return send(200, {
          'Content-Type': 'application/x-apple-aspen-config',
          'Content-Disposition': 'attachment; filename="sniffkit.mobileconfig"',
        }, buildMobileconfig(info));
      }
      if (url === '/cert/' + info.hash + '.0' || url === '/' + info.hash + '.0') {
        return send(200, {
          'Content-Type': 'application/x-x509-ca-cert',
          'Content-Disposition': 'attachment; filename="' + info.hash + '.0"',
        }, info.pem);
      }
      if (url === '/favicon.ico') return send(204, {}, '');
      send(404, { 'Content-Type': 'text/plain; charset=utf-8' }, 'SniffKit: 404');
    });
    server.once('error', reject);
    server.listen(port, '0.0.0.0', () => {
      certServer = server;
      certPort = server.address().port;
      resolve({ port: certPort, cert: { hash: info.hash, subject: info.subject, validTo: info.validTo } });
    });
  }));
}

function stopCertServer() {
  const srv = certServer;
  certServer = null;
  certPort = 0;
  return new Promise((resolve) => {
    if (!srv) return resolve();
    try { srv.close(() => resolve()); } catch (e) { resolve(); }
    setTimeout(resolve, 800);
  });
}

function getStatus() {
  return { relayPort, certPort, relayStats: Object.assign({}, relayStats), cert: certData ? { hash: certData.hash } : null };
}

async function stopAll() {
  await stopCertServer();
  await stopRelay();
}

module.exports = {
  listIPv4,
  isPortFree,
  startRelay,
  stopRelay,
  startCertServer,
  stopCertServer,
  stopAll,
  getStatus,
  buildMobileconfig,
};