'use strict';
/**
 * 主进程核心逻辑的无头自测脚本（不启动 Electron 窗口）
 * 运行：node scripts/test-core.js
 */
const path = require('path');
const os = require('os');
const fs = require('fs');
const http = require('http');
const cp = require('child_process');

const ROOT = path.join(__dirname, '..');
// 目标站点端口可覆盖：某些环境（CI/云主机）18080 可能已被占用
const TARGET_PORT = Number(process.env.SNIFFKIT_TEST_PORT || 18080);
const TARGET = 'http://127.0.0.1:' + TARGET_PORT;
const TEST_DIR = path.join(os.tmpdir(), 'sniffkit-test-data-' + Date.now());
process.env.WHISTLE_PATH = path.join(TEST_DIR, 'whistle');

const whistleCore = require(path.join(ROOT, 'electron', 'whistle-core'));
const { buildRecord, toListItem } = require(path.join(ROOT, 'electron', 'sniff'));

const PNG_1PX = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const M3U8 = Buffer.from('#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\nseg-1.ts\n#EXT-X-ENDLIST\n');

function startTarget() {
  const srv = http.createServer((req, res) => {
    const u = req.url.split('?')[0];
    if (u === '/index.html') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end('<html><body>hello sniffkit</body></html>'); }
    else if (u === '/api/data.json') {
      let body = ''; req.on('data', d => body += d);
      req.on('end', () => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: true, echo: body })); });
    }
    else if (u === '/pic.png') { res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(PNG_1PX); }
    else if (u === '/video/stream.m3u8') { res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' }); res.end(M3U8); }
    else if (u === '/movie.mp4') { res.writeHead(200, { 'Content-Type': 'video/mp4' }); res.end(Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypmp42'), Buffer.alloc(200)])); }
    else if (u === '/books/demo.pdf') { res.writeHead(200, { 'Content-Type': 'application/pdf' }); res.end(Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n')); }
    else if (u === '/books/story.epub') { res.writeHead(200, { 'Content-Type': 'application/epub+zip' }); res.end(Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(100)])); }
    else if (u === '/download/noext') { res.writeHead(200, { 'Content-Type': 'application/octet-stream' }); res.end(PNG_1PX); }
    else { res.writeHead(404); res.end('not found'); }
  });
  return new Promise((resolve) => srv.listen(TARGET_PORT, '127.0.0.1', () => resolve(srv)));
}

function proxyGet(port, url, opts = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const headers = Object.assign({ Host: u.host }, opts.headers || {});
    const r = http.request({ host: '127.0.0.1', port, path: url, method: opts.method || 'GET', headers }, (res) => {
      let n = 0; res.on('data', d => n += d.length); res.on('end', () => resolve({ status: res.statusCode, bytes: n }));
    });
    r.on('error', reject);
    if (opts.body) r.write(opts.body);
    r.end();
  });
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

(async () => {
  let failed = 0;
  const check = (name, cond, extra) => {
    console.log((cond ? '  PASS ' : '  FAIL ') + name + (extra ? '  → ' + extra : ''));
    if (!cond) failed++;
  };

  const target = await startTarget();
  const up = await whistleCore.start({ port: 18998, storage: 'upstream' });
  console.log('whistle started on', up.port, 'cert:', whistleCore.getCertPath());
  check('根证书已生成', fs.existsSync(whistleCore.getCertPath()));
  check('getForward 初始为空', whistleCore.getForward() === '');

  const reqs = [
    ['GET', TARGET + '/index.html'],
    ['POST', TARGET + '/api/data.json', '{"hello":"world"}', { 'Content-Type': 'application/json' }],
    ['GET', TARGET + '/pic.png'],
    ['GET', TARGET + '/video/stream.m3u8'],
    ['GET', TARGET + '/movie.mp4'],
    ['GET', TARGET + '/books/demo.pdf'],
    ['GET', TARGET + '/books/story.epub'],
    ['GET', TARGET + '/download/noext'],
  ];
  for (const [m, u, body, headers] of reqs) {
    const r = await proxyGet(up.port, u, { method: m, body, headers });
    check(`${m} ${u} -> ${r.status} (${r.bytes}B)`, r.status === 200);
  }
  await sleep(600);

  // 模拟主进程轮询
  let lastId = '0';
  const collected = new Map();
  for (let round = 0; round < 4; round++) {
    const d = whistleCore.getData({ startTime: lastId, count: 300 });
    if (!d) break;
    for (const id of d.newIds || []) {
      const item = (d.data && d.data[id]) || whistleCore.getItem(id);
      collected.set(id, buildRecord(item));
      lastId = id;
    }
    if (!d.newIds || !d.newIds.length) break;
  }

  console.log('\n── 嗅探分类结果 ──');
  const recs = Array.from(collected.values()).sort((a, b) => a.startTime - b.startTime);
  for (const r of recs) {
    console.log(`${String(r.status).padEnd(4)} ${r.method.padEnd(5)} ${r.url.padEnd(42)} cat=${(r.category + '/' + r.kind).padEnd(22)} size=${r.size} thumb=${r.thumb ? 'Y' : 'N'} preview=${r.previewType} text=${JSON.stringify(r.textPreview.slice(0, 30))}`);
  }
  const byPath = (p) => recs.find(r => r.url.endsWith(p));
  check('html 识别为 other', byPath('/index.html').category === 'other');
  check('json 识别为 json 分类', byPath('/api/data.json').category === 'json' && byPath('/api/data.json').kind === 'JSON');
  check('json 有文本预览', byPath('/api/data.json').previewType === 'json' && byPath('/api/data.json').textPreview.includes('hello'));
  check('POST 请求体预览', byPath('/api/data.json').detail.reqText.includes('hello'));
  check('png 识别为图片且有缩略图', byPath('/pic.png').category === 'image' && !!byPath('/pic.png').thumb && byPath('/pic.png').thumb.startsWith('data:image/png;base64,'));
  check('m3u8 识别为视频直播流', byPath('/video/stream.m3u8').category === 'video' && byPath('/video/stream.m3u8').isStream === true);
  check('m3u8 文本预览包含 #EXTM3U', byPath('/video/stream.m3u8').textPreview.includes('#EXTM3U'));
  check('mp4 识别为视频', byPath('/movie.mp4').category === 'video' && byPath('/movie.mp4').kind === 'MP4');
  check('pdf 识别为电子书', byPath('/books/demo.pdf').category === 'ebook' && byPath('/books/demo.pdf').kind === 'PDF');
  check('epub 识别为电子书', byPath('/books/story.epub').category === 'ebook' && byPath('/books/story.epub').kind === 'EPUB');
  check('无扩展名 PNG 魔数兜底识别', byPath('/download/noext').category === 'image');
  check('列表项不含详情大字段', toListItem(recs[0]).detail === undefined && toListItem(recs[0]).textPreview === undefined);

  // 流量转发：起一个独立的“上游抓包工具”（另一个 whistle 实例，端口 18997），
  // 本进程 whistle 设置规则 * proxy://127.0.0.1:18997，验证上游能收到转发的请求
  console.log('\n── 流量转发测试 ──');
  const upScript = path.join(TEST_DIR, 'upstream-whistle.js');
  fs.mkdirSync(TEST_DIR, { recursive: true });
  fs.writeFileSync(upScript, `
    const w = require(${JSON.stringify(path.join(ROOT, 'node_modules', 'whistle'))});
    w({ port: 18997, host: '127.0.0.1', mode: 'pureProxy', storage: 'up97' }, (p) => {
      process.on('message', (m) => { if (m === 'get') { const d = p.getData({ startTime: '0', count: 100 }); process.send({ ids: Object.keys(d.data || {}), urls: Object.values(d.data || {}).map(x => x.url) }); } });
      process.send && process.send('ready');
    });
  `);
  const child = cp.fork(upScript, [], { env: Object.assign({}, process.env, { WHISTLE_PATH: path.join(TEST_DIR, 'whistle-up') }), stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  await new Promise((resolve) => { child.once('message', (m) => { if (m === 'ready') resolve(); }); setTimeout(resolve, 12000); });
  whistleCore.setForward('127.0.0.1:18997');
  const fr = await proxyGet(up.port, TARGET + '/index.html?via=forward');
  await sleep(1200);
  const upData = await new Promise((resolve) => { child.once('message', resolve); child.send('get'); setTimeout(() => resolve({ urls: [] }), 2500); });
  console.log('forward resp', fr, 'upstream urls:', upData.urls);
  check('转发请求成功返回', fr.status === 200);
  check('上游抓包工具收到被转发的请求', upData.urls.some(u => u.includes('via=forward')));
  child.kill();
  whistleCore.setForward('');

  target.close();
  console.log('\n结果:', failed ? failed + ' 项失败' : '全部通过');
  setTimeout(() => process.exit(failed ? 1 : 0), 300);
})().catch((e) => { console.error('测试异常', e); process.exit(1); });