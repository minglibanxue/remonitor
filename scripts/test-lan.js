'use strict';
/**
 * 局域网模式 / 证书哈希 的无头自测（不启动 Electron 窗口）
 * 运行：node scripts/test-lan.js
 *
 * 覆盖：
 *  - 本机 IPv4 地址枚举
 *  - 证书 subject_hash_old（安卓系统证书文件名）与 openssl 一致（有 openssl 时交叉校验）
 *  - 证书下载站：配置页 / DER / PEM / iOS 描述文件 / <hash>.0 都能取到且内容正确
 *  - TCP 中继：经中继端口能访问到后端（模拟 whistle）
 */
const path = require('path');
const os = require('os');
const fs = require('fs');
const net = require('net');
const http = require('http');
const cp = require('child_process');

const ROOT = path.join(__dirname, '..');
const TEST_DIR = path.join(os.tmpdir(), 'sniffkit-lan-test-' + Date.now());
process.env.WHISTLE_PATH = path.join(TEST_DIR, 'whistle');

const certhash = require(path.join(ROOT, 'electron', 'certhash'));
const lan = require(path.join(ROOT, 'electron', 'lan'));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function get(url) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    http.get({ host: u.hostname, port: u.port, path: u.pathname + u.search }, (res) => {
      const chunks = [];
      res.on('data', (d) => chunks.push(d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject);
  });
}

function findOpenssl() {
  const candidates = [
    'openssl',
    'C:\\Program Files\\Git\\usr\\bin\\openssl.exe',
    'C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe',
    '/usr/bin/openssl',
    '/usr/local/bin/openssl',
  ];
  for (const exe of candidates) {
    try {
      const r = cp.spawnSync(exe, ['version'], { encoding: 'utf8', timeout: 8000, windowsHide: true });
      if (r.status === 0) return exe;
    } catch (e) { /* 试下一个 */ }
  }
  return '';
}

/** 用一个自签临时证书做测试，避免依赖 whistle 是否已生成证书 */
function makeSelfSigned(tmpDir) {
  const key = path.join(tmpDir, 'test.key');
  const crt = path.join(tmpDir, 'test.crt');
  const exe = findOpenssl();
  if (!exe) return '';
  fs.mkdirSync(tmpDir, { recursive: true });
  const r = cp.spawnSync(exe, [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2',
    '-subj', '/C=CN/ST=Hubei/L=Shiyan/O=SniffKit Test/CN=sniffkit.test.local',
    '-keyout', key, '-out', crt,
  ], { encoding: 'utf8', timeout: 60000, windowsHide: true });
  if (r.status !== 0 || !fs.existsSync(crt)) return '';
  return crt;
}

function startBackend() {
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('backend-ok:' + req.url);
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve(srv)));
}

(async () => {
  let failed = 0;
  const check = (name, cond, extra) => {
    console.log((cond ? '  PASS ' : '  FAIL ') + name + (extra ? '  → ' + extra : ''));
    if (!cond) failed++;
  };

  console.log('\n== 本机网卡 ==');
  const ips = lan.listIPv4();
  check('listIPv4 返回数组', Array.isArray(ips));
  check('地址都是合法 IPv4', ips.every((i) => /^\d{1,3}(\.\d{1,3}){3}$/.test(i.address)), JSON.stringify(ips.map((i) => i.address)));
  check('过滤掉回环地址', !ips.some((i) => i.address.startsWith('127.')), JSON.stringify(ips.map((i) => i.address)));

  console.log('\n== 证书哈希 ==');
  const certPath = makeSelfSigned(path.join(TEST_DIR, 'ca')) || (process.env.SNIFFKIT_TEST_CERT || '');
  if (!certPath || !fs.existsSync(certPath)) {
    console.log('  SKIP 本机没有 openssl，跳过证书哈希/证书站检查（可用 SNIFFKIT_TEST_CERT 指定一个 .crt/.pem）');
  } else {
    const buf = fs.readFileSync(certPath);
    const info = certhash.inspect(buf);
    check('哈希是 8 位十六进制', /^[0-9a-f]{8}$/.test(info.hash), info.hash);
    check('证书文件名是 <hash>.0', info.fileName === info.hash + '.0', info.fileName);
    check('转出的 PEM 可被 X509Certificate 解析', !!new (require('crypto').X509Certificate)(info.pem));
    const exe = findOpenssl();
    if (exe) {
      const r = cp.spawnSync(exe, ['x509', '-in', certPath, '-noout', '-subject_hash_old'], { encoding: 'utf8', timeout: 20000, windowsHide: true });
      const expect = String(r.stdout || '').trim();
      check('与 openssl subject_hash_old 一致', expect === info.hash, 'openssl=' + expect + ' ours=' + info.hash);
    } else {
      console.log('  SKIP 本机没有 openssl，跳过交叉校验');
    }

    console.log('\n== 证书下载站 ==');
    const backend = await startBackend();
    const targetPort = backend.address().port;
    const relay = await lan.startRelay({ targetPort, port: targetPort + 1 });
    const certSrv = await lan.startCertServer({ certPath, proxyHost: '192.168.1.10', proxyPort: relay.port, port: relay.port + 1 });
    check('中继端口已监听', relay.port > 0 && relay.port !== targetPort, 'relay=' + relay.port);
    check('证书站端口已监听', certSrv.port > 0 && certSrv.port !== relay.port, 'cert=' + certSrv.port);
    check('证书站返回的哈希与本地计算一致', certSrv.cert.hash === info.hash, certSrv.cert.hash);

    const page = await get('http://127.0.0.1:' + certSrv.port + '/');
    const html = page.body.toString('utf8');
    check('配置页 200', page.status === 200);
    check('配置页含代理端口', html.includes(String(relay.port)), 'relay=' + relay.port);
    check('配置页是移动端适配页面', /name="viewport"/.test(html));

    const crt = await get('http://127.0.0.1:' + certSrv.port + '/cert/root.crt');
    check('root.crt 200 + DER 内容', crt.status === 200 && crt.body[0] === 0x30, 'ctype=' + crt.headers['content-type']);
    check('root.crt 内容与源证书一致', crt.body.equals(info.der));

    const pem = await get('http://127.0.0.1:' + certSrv.port + '/cert/root.pem');
    check('root.pem 是 PEM 文本', pem.status === 200 && pem.body.toString('utf8').includes('BEGIN CERTIFICATE'));

    const sys = await get('http://127.0.0.1:' + certSrv.port + '/cert/' + info.hash + '.0');
    check('系统证书 <hash>.0 可下载', sys.status === 200 && sys.body.toString('utf8').includes('BEGIN CERTIFICATE'));
    check('系统证书带正确文件名', /filename="[0-9a-f]{8}\.0"/.test(String(sys.headers['content-disposition'] || '')), String(sys.headers['content-disposition']));

    const mc = await get('http://127.0.0.1:' + certSrv.port + '/cert/sniffkit.mobileconfig');
    const mcText = mc.body.toString('utf8');
    check('iOS 描述文件 200', mc.status === 200, 'ctype=' + mc.headers['content-type']);
    check('描述文件带 com.apple.security.root', mcText.includes('com.apple.security.root'));
    const b64 = (/<data>([A-Za-z0-9+/=]+)<\/data>/.exec(mcText) || [])[1] || '';
    check('描述文件内嵌证书与源证书一致', Buffer.from(b64, 'base64').equals(info.der), 'len=' + b64.length);

    console.log('\n== TCP 中继 ==');
    const through = await get('http://127.0.0.1:' + relay.port + '/hello');
    check('经中继能访问后端', through.status === 200 && through.body.toString('utf8').includes('backend-ok'), through.body.toString('utf8'));
    const st = lan.getStatus();
    check('中继统计有连接记录', st.relayStats.connections >= 1, JSON.stringify(st.relayStats));

    await lan.stopAll();
    await new Promise((r) => backend.close(r));
    check('停止后端口释放', await lan.isPortFree(certSrv.port), 'cert=' + certSrv.port);
  }

  console.log('\n' + (failed ? 'FAILED: ' + failed + ' 项' : 'ALL PASS'));
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error('FATAL', e);
  process.exit(2);
});