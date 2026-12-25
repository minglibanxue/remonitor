'use strict';

/**
 * 端到端冒烟测试（仅在设置环境变量 SNIFFKIT_SMOKE=1 时运行）
 *  - 启动本地测试站点
 *  - 通过 whistle 端口发起多种资源请求（html/json/png/m3u8/mp4/pdf/epub）
 *  - 等待主进程轮询 → 推送到渲染层
 *  - 校验记录分类、渲染层 DOM 行数，并截图保存
 */

const http = require('http');
const path = require('path');
const fs = require('fs');

const PNG_1PX = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const M3U8 = Buffer.from('#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\nseg-1.ts\n#EXT-X-ENDLIST\n');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeTarget() {
  return http.createServer((req, res) => {
    const u = req.url.split('?')[0];
    if (u === '/index.html') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end('<html><body><h1>SniffKit Demo</h1></body></html>'); }
    else if (u === '/api/data.json') {
      let body = ''; req.on('data', (d) => (body += d));
      req.on('end', () => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ ok: true, echo: body, items: [1, 2, 3] })); });
    }
    else if (u === '/img/logo.png') { res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(PNG_1PX); }
    else if (u === '/video/stream.m3u8') { res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' }); res.end(M3U8); }
    else if (u === '/video/movie.mp4') { res.writeHead(200, { 'Content-Type': 'video/mp4' }); res.end(Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypmp42'), Buffer.alloc(1800)])); }
    else if (u === '/books/demo.pdf') { res.writeHead(200, { 'Content-Type': 'application/pdf' }); res.end(Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n')); }
    else if (u === '/books/story.epub') { res.writeHead(200, { 'Content-Type': 'application/epub+zip' }); res.end(Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(800)])); }
    else { res.writeHead(404); res.end('not found'); }
  });
}

function proxyRequest(port, url, opts = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const headers = Object.assign({ Host: u.host }, opts.headers || {});
    const r = http.request({ host: '127.0.0.1', port, path: url, method: opts.method || 'GET', headers }, (res) => {
      let n = 0; res.on('data', (d) => (n += d.length)); res.on('end', () => resolve({ status: res.statusCode, bytes: n }));
    });
    r.on('error', reject);
    if (opts.body) r.write(opts.body);
    r.end();
  });
}

exports.run = async function ({ app, mainWindow, records, whistleCore, state, globalCapture, getTray, showMainWindow }) {
  const out = { ok: false, checks: [], errors: [] };
  const check = (name, cond, extra) => {
    out.checks.push({ name, pass: !!cond, extra: extra == null ? '' : String(extra) });
  };
  const srv = makeTarget();
  await new Promise((resolve) => srv.listen(18081, '127.0.0.1', resolve));

  try {
    // 等待渲染层 & whistle 就绪
    for (let i = 0; i < 40 && !(state.proxyReady && mainWindow && !mainWindow.isDestroyed()); i++) await sleep(250);
    check('whistle 已就绪', state.proxyReady, 'port=' + state.proxyPort);
    check('页面已加载', await mainWindow.webContents.executeJavaScript('!!document.querySelector(".app")'), '');

    const port = whistleCore.getPort();
    const base = 'http://127.0.0.1:18081';
    const results = [];
    results.push(await proxyRequest(port, base + '/index.html'));
    results.push(await proxyRequest(port, base + '/api/data.json', { method: 'POST', body: '{"hello":"sniffkit"}', headers: { 'Content-Type': 'application/json' } }));
    results.push(await proxyRequest(port, base + '/img/logo.png'));
    results.push(await proxyRequest(port, base + '/video/stream.m3u8'));
    results.push(await proxyRequest(port, base + '/video/movie.mp4'));
    results.push(await proxyRequest(port, base + '/books/demo.pdf'));
    results.push(await proxyRequest(port, base + '/books/story.epub'));
    check('7 个测试请求全部 200', results.every((r) => r.status === 200), JSON.stringify(results));

    // 等待轮询与渲染
    await sleep(2600);

    const recs = Array.from(records.values());
    const cnt = { image: 0, video: 0, ebook: 0, json: 0, other: 0 };
    recs.forEach((r) => { cnt[r.category] = (cnt[r.category] || 0) + 1; });
    out.counts = cnt;
    check('主进程收到 7 条记录', recs.length >= 7, 'got ' + recs.length);
    check('图片嗅探 ≥1', cnt.image >= 1, cnt.image);
    check('视频嗅探 ≥2', cnt.video >= 2, cnt.video);
    check('电子书嗅探 ≥2', cnt.ebook >= 2, cnt.ebook);
    check('JSON 嗅探 ≥1', cnt.json >= 1, cnt.json);

    // 渲染层 DOM 检查
    const dom = await mainWindow.webContents.executeJavaScript(`(function(){
      const rows = document.querySelectorAll('.row').length;
      const tabs = Array.from(document.querySelectorAll('.tab')).map(t => t.textContent.replace(/\\s+/g,' ').trim());
      const chips = Array.from(document.querySelectorAll('.chip')).map(t => t.textContent.trim());
      return { rows, tabs, chips, title: document.querySelector('.brand-title') && document.querySelector('.brand-title').textContent };
    })()`);
    out.dom = dom;
    check('渲染层列表有数据行', dom.rows >= 7, 'rows=' + dom.rows);

    // 模拟点击「图片」分类标签，验证筛选生效
    await mainWindow.webContents.executeJavaScript(`(function(){
      const tabs = Array.from(document.querySelectorAll('.tab'));
      const t = tabs.find(x => x.textContent.includes('图片'));
      t && t.click();
      return true;
    })()`);
    await sleep(300);
    const imgRows = await mainWindow.webContents.executeJavaScript(`document.querySelectorAll('.row').length`);
    check('点击「图片」标签后仅显示图片行', imgRows === cnt.image || imgRows >= 1 && imgRows < dom.rows, 'imgRows=' + imgRows);
    // 鼠标悬浮到图片行，验证出现放大缩略图浮层
    const hoverInfo = await mainWindow.webContents.executeJavaScript(`new Promise(function(resolve){
      const row = document.querySelector('.row');
      if (!row) return resolve({ ok: false, reason: 'no row' });
      const r = row.getBoundingClientRect();
      row.dispatchEvent(new MouseEvent('mouseenter', { clientX: r.left + 20, clientY: r.top + 10 }));
      row.dispatchEvent(new MouseEvent('mousemove', { clientX: r.left + 30, clientY: r.top + 12 }));
      setTimeout(function(){
        const pop = document.querySelector('.hover-thumb');
        const img = pop && pop.querySelector('img');
        const pr = pop ? pop.getBoundingClientRect() : null;
        const out = { ok: !!pop, hasImg: !!img, natural: img ? img.naturalWidth : 0, label: pop ? pop.textContent.replace(/\\s+/g, ' ').trim() : '', box: pr ? [Math.round(pr.width), Math.round(pr.height)] : null };
        row.dispatchEvent(new MouseEvent('mouseleave'));
        setTimeout(function(){
          out.closedAfterLeave = !document.querySelector('.hover-thumb');
          resolve(out);
        }, 120);
      }, 200);
    })`);
    out.hover = hoverInfo;
    check('图片行悬浮出现缩略图浮层', hoverInfo.ok && hoverInfo.hasImg && hoverInfo.natural > 0 && hoverInfo.closedAfterLeave, JSON.stringify(hoverInfo));
    // 点击第一条图片行，验证详情渲染
    await mainWindow.webContents.executeJavaScript(`(function(){ const r = document.querySelector('.row'); r && r.click(); return true; })()`);
    await sleep(500);
    // 切到「响应内容」tab 查看图片预览
    await mainWindow.webContents.executeJavaScript(`(function(){ const t = Array.from(document.querySelectorAll('.dtab')).find(x => x.textContent.includes('响应内容')); t && t.click(); return true; })()`);
    await sleep(400);
    const detailInfo = await mainWindow.webContents.executeJavaScript(`(function(){
      const img = document.querySelector('.detail-pane .img-preview img');
      const url = document.querySelector('.detail-url');
      const tabs = Array.from(document.querySelectorAll('.dtab')).map(t => t.textContent.trim());
      const box = img ? img.getBoundingClientRect() : null;
      return { hasImg: !!img, url: url && url.textContent, tabs, imgBox: img ? [img.naturalWidth, img.naturalHeight, Math.round(box.width), Math.round(box.height)] : null };
    })()`);
    out.detail = detailInfo;
    check('点击图片行后详情展示缩略图', detailInfo.hasImg, JSON.stringify(detailInfo).slice(0, 120));

    // 切回全部标签以便截图
    await mainWindow.webContents.executeJavaScript(`(function(){ const t = Array.from(document.querySelectorAll('.tab')).find(x => x.textContent.includes('全部')); t && t.click(); return true; })()`);
    await sleep(300);

    // 截图
    const png = await mainWindow.webContents.capturePage();
    const shot = path.join(__dirname, '..', 'scripts', 'smoke.png');
    fs.writeFileSync(shot, png.toPNG());
    out.screenshot = shot;
    check('截图已保存', fs.existsSync(shot), shot);

    // ── 系统代理按钮端到端测试 ──
    const systemProxy = require('./system-proxy');
    const sysBefore = systemProxy.readState();
    const clickByText = (sel, text) => mainWindow.webContents.executeJavaScript(`(function(){
      const el = Array.from(document.querySelectorAll(${JSON.stringify(sel)})).find(x => x.textContent.includes(${JSON.stringify(text)}));
      if (el) el.click();
      return !!el;
    })()`);
    check('页面存在「开始代理抓包」按钮', await clickByText('.toolbar .btn', '开始代理抓包'));
    await sleep(900);
    const sysDuring = systemProxy.readState();
    check('开始代理抓包后系统代理指向 127.0.0.1:' + port, sysDuring.proxyEnable && sysDuring.proxyServer === '127.0.0.1:' + port, JSON.stringify(sysDuring));
    const chipText = await mainWindow.webContents.executeJavaScript(`Array.from(document.querySelectorAll('.chip')).map(x=>x.textContent.trim()).join(' | ')`);
    check('界面状态条显示系统代理已开启', /系统代理 开启/.test(chipText), chipText);
    await clickByText('.toolbar .btn', '停止代理抓包');
    await sleep(900);
    const sysAfter = systemProxy.readState();
    check('停止代理抓包后系统代理恢复原状', JSON.stringify(sysAfter) === JSON.stringify(sysBefore), JSON.stringify(sysAfter));

    // ── 流量转发按钮端到端测试 ──
    await mainWindow.webContents.executeJavaScript(`(function(){
      const inp = document.querySelector('.tool-group.forward .input');
      inp.value = '127.0.0.1:18888';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    await sleep(150);
    await clickByText('.tool-group.forward .btn', '开启转发');
    await sleep(600);
    check('开启转发后 whistle 规则已生效', whistleCore.getForward() === '127.0.0.1:18888', whistleCore.getForward());
    const chipText2 = await mainWindow.webContents.executeJavaScript(`Array.from(document.querySelectorAll('.chip')).map(x=>x.textContent.trim()).join(' | ')`);
    check('界面状态条显示流量转发目标', /流量转发 → 127\.0\.0\.1:18888/.test(chipText2), chipText2);
    await clickByText('.tool-group.forward .btn', '关闭转发');
    await sleep(600);
    check('关闭转发后规则已清除', whistleCore.getForward() === '', whistleCore.getForward());

    // ── 手机抓包面板（USB / adb reverse）──
    const hasPhoneChip = await mainWindow.webContents.executeJavaScript(`!!document.querySelector('.chip.chip-act')`);
    check('顶栏存在「手机」入口', hasPhoneChip, '');
    await mainWindow.webContents.executeJavaScript(`(function(){ var b = document.querySelector('.chip.chip-act'); b && b.click(); return !!b; })()`);
    await sleep(900);
    const modalInfo = await mainWindow.webContents.executeJavaScript(`(function(){
      const card = document.querySelector('.modal-card');
      const title = card ? card.querySelector('.modal-title').textContent.trim() : '';
      const status = card ? card.querySelector('.phone-status').textContent.replace(/\\s+/g,' ').trim() : '';
      return { open: !!card, title, status };
    })()`);
    out.phonePanel = modalInfo;
    check('点击后打开手机抓包面板', modalInfo.open && /手机抓包/.test(modalInfo.title), JSON.stringify(modalInfo));

    // 无手机/无 adb 时点击「连接手机」，应给出可读提示而不是崩溃
    await mainWindow.webContents.executeJavaScript(`(function(){
      const b = Array.from(document.querySelectorAll('.modal-card .btn')).find(x => x.textContent.includes('连接手机'));
      b && b.click();
      return !!b;
    })()`);
    await sleep(6000);
    const phoneWarn = await mainWindow.webContents.executeJavaScript(`(function(){
      const w = document.querySelector('.phone-warn');
      return { text: w ? w.textContent.replace(/\\s+/g,' ').trim() : '', stillOpen: !!document.querySelector('.modal-card') };
    })()`);
    out.phoneWarn = phoneWarn;
    check('无设备时连接手机给出明确提示', phoneWarn.stillOpen && /adb|手机|设备|抓包内核/.test(phoneWarn.text), JSON.stringify(phoneWarn).slice(0, 200));

    // ── 局域网模式（同一 WiFi 抓手机/平板/电视/模拟器）──
    await mainWindow.webContents.executeJavaScript(`(function(){
      const t = Array.from(document.querySelectorAll('.mode-tab')).find(x => x.textContent.includes('局域网'));
      t && t.click();
      return !!t;
    })()`);
    await sleep(900);
    const lanTab = await mainWindow.webContents.executeJavaScript(`(function(){
      const t = document.querySelector('.mode-tab.active');
      const s = document.querySelector('.modal-card .phone-status');
      return { tab: t ? t.textContent.trim() : '', status: s ? s.textContent.replace(/\\s+/g,' ').trim() : '' };
    })()`);
    out.lanTab = lanTab;
    check('手机面板可切到「局域网」页签', /局域网/.test(lanTab.tab), JSON.stringify(lanTab));

    await mainWindow.webContents.executeJavaScript(`(function(){
      const b = Array.from(document.querySelectorAll('.modal-card .btn')).find(x => x.textContent.includes('开启局域网抓包'));
      b && b.click();
      return !!b;
    })()`);
    await sleep(2500);
    check('开启局域网抓包后主进程状态为已开启', state.lan.enabled === true, JSON.stringify({ enabled: state.lan.enabled, err: state.lan.lastError }));
    check('给出了手机可填的代理地址', /^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(state.lan.proxyAddress || ''), state.lan.proxyAddress);
    check('证书站端口与中继端口不同', state.lan.certPort > 0 && state.lan.certPort !== state.lan.relayPort, state.lan.relayPort + '/' + state.lan.certPort);
    if (state.lan.firewall && state.lan.firewall !== 'ok') {
      check('非管理员时给出防火墙放行命令', Array.isArray(state.lan.firewallCommands) && state.lan.firewallCommands.length >= 2, state.lan.firewall);
    }
    const lanUi = await mainWindow.webContents.executeJavaScript(`(function(){
      const rows = Array.from(document.querySelectorAll('.lan-row .lan-val')).map(x => x.textContent.trim());
      return { rows, hasCopy: !!document.querySelector('.lan-row .btn') };
    })()`);
    out.lanUi = lanUi;
    check('界面上展示了代理地址和证书地址', lanUi.rows.length >= 2 && lanUi.rows.some((r) => /^\d+\./.test(r)), JSON.stringify(lanUi));

    const lanShot = path.join(__dirname, '..', 'scripts', 'smoke-lan.png');
    const lanPng = await mainWindow.webContents.capturePage();
    fs.writeFileSync(lanShot, lanPng.toPNG());
    check('局域网面板截图已保存', fs.existsSync(lanShot), lanShot);

    await mainWindow.webContents.executeJavaScript(`(function(){
      const b = Array.from(document.querySelectorAll('.modal-card .btn')).find(x => x.textContent.includes('关闭局域网抓包'));
      b && b.click();
      return !!b;
    })()`);
    await sleep(2000);
    check('关闭局域网抓包后端口已释放', state.lan.enabled === false && !state.lan.relayPort, JSON.stringify({ enabled: state.lan.enabled, relay: state.lan.relayPort }));

    // 面板截图（用于文档）：切回 USB 页签再截
    await mainWindow.webContents.executeJavaScript(`(function(){
      const t = Array.from(document.querySelectorAll('.mode-tab')).find(x => x.textContent.includes('USB'));
      t && t.click();
      return !!t;
    })()`);
    await sleep(500);
    const phoneShot = path.join(__dirname, '..', 'scripts', 'smoke-phone.png');
    const phonePng = await mainWindow.webContents.capturePage();
    fs.writeFileSync(phoneShot, phonePng.toPNG());
    check('手机面板截图已保存', fs.existsSync(phoneShot), phoneShot);

    // 关闭面板
    await mainWindow.webContents.executeJavaScript(`(function(){ var c = document.querySelector('.modal-close'); c && c.click(); return !!c; })()`);
    await sleep(300);
    const modalClosed = await mainWindow.webContents.executeJavaScript(`!document.querySelector('.modal-card')`);
    check('关闭后手机面板消失', modalClosed, '');

    // 非管理员下尝试开启全局抓包，应返回 ADMIN_REQUIRED
    try {
      globalCapture.start({ proxyPort: port, getSelfPids: () => new Set([process.pid]) });
      out.globalCapture = 'started';
      globalCapture.stop();
    } catch (e) {
      out.globalCapture = 'error:' + (e.code || '') + ':' + e.message;
    }
    check('全局抓包无管理员权限时给出明确错误', /ADMIN_REQUIRED|WinDivert/.test(out.globalCapture), out.globalCapture);

    // ── 系统托盘：关闭窗口 → 隐藏到托盘（不退出）；点击托盘 → 恢复显示 ──
    const trayHandle = typeof getTray === 'function' ? getTray() : null;
    out.tray = { exists: !!trayHandle, destroyed: !!(trayHandle && trayHandle.tray && trayHandle.tray.isDestroyed()) };
    check('系统托盘图标已创建', !!(trayHandle && trayHandle.tray && !trayHandle.tray.isDestroyed()), JSON.stringify(out.tray));

    mainWindow.close();
    await sleep(400);
    const hiddenState = { destroyed: mainWindow.isDestroyed(), visible: mainWindow.isDestroyed() ? false : mainWindow.isVisible() };
    out.trayHidden = hiddenState;
    check('点击关闭后窗口隐藏到托盘而不退出', !hiddenState.destroyed && !hiddenState.visible, JSON.stringify(hiddenState));

    if (typeof showMainWindow === 'function') showMainWindow();
    await sleep(400);
    const shownState = { destroyed: mainWindow.isDestroyed(), visible: mainWindow.isDestroyed() ? false : mainWindow.isVisible() };
    out.trayShown = shownState;
    check('点击托盘后主窗口恢复显示', !shownState.destroyed && shownState.visible, JSON.stringify(shownState));

    out.ok = out.checks.every((c) => c.pass);
  } catch (e) {
    out.errors.push(String((e && e.stack) || e));
  } finally {
    try { srv.close(); } catch (e) { /* ignore */ }
  }

  try { fs.writeFileSync(path.join(__dirname, '..', 'scripts', 'smoke-result.json'), JSON.stringify(out, null, 2)); } catch (e) { /* ignore */ }
  console.log('SMOKE_RESULT ' + JSON.stringify(out, null, 2));
  setTimeout(() => { try { app.exit(out.ok ? 0 : 1); } catch (e) { process.exit(out.ok ? 0 : 1); } }, 500);
};