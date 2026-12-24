'use strict';

/**
 * 内嵌 whistle 抓包内核：
 *  - 以编程方式启动 whistle（仅监听 127.0.0.1）
 *  - 暴露 getData / getItem 给主进程轮询
 *  - 通过 whistle 的默认规则设置「流量转发」（上游代理）
 */

const path = require('path');
const fs = require('fs');
const net = require('net');

let whistleMod = null;
let whistleConfig = null;
let rulesUtil = null;
let proxy = null;
let listenPort = 0;
let started = false;
let forwardingTarget = '';

function isPortFree(port, host) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.once('listening', () => s.close(() => resolve(true)));
    s.listen(port, host);
  });
}

async function pickPort(preferred) {
  const host = '127.0.0.1';
  if (preferred && (await isPortFree(preferred, host))) return preferred;
  return await new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, host, () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

function getDataDirCandidates() {
  const list = [];
  try {
    if (whistleConfig && typeof whistleConfig.getDataDir === 'function') {
      const d = whistleConfig.getDataDir();
      if (d) list.push(path.join(d, 'certs', 'root.crt'));
    }
  } catch (e) { /* ignore */ }
  if (process.env.WHISTLE_PATH) {
    list.push(path.join(process.env.WHISTLE_PATH, '.whistle', 'certs', 'root.crt'));
  }
  if (whistleMod && typeof whistleMod.getWhistlePath === 'function') {
    list.push(path.join(whistleMod.getWhistlePath(), '.whistle', 'certs', 'root.crt'));
    list.push(path.join(whistleMod.getWhistlePath(), 'certs', 'root.crt'));
  }
  return list;
}

function getCertPath() {
  for (const p of getDataDirCandidates()) {
    try { if (fs.existsSync(p)) return p; } catch (e) { /* ignore */ }
  }
  return getDataDirCandidates()[0] || '';
}

function start(opts) {
  opts = opts || {};
  if (started) return Promise.resolve({ port: listenPort, proxy });
  return new Promise(async (resolve, reject) => {
    try {
      const preferred = opts.port || 8899;
      listenPort = await pickPort(preferred);
      whistleMod = require('whistle');
      whistleConfig = require('whistle/lib/config');
      rulesUtil = require('whistle/lib/rules/util');

      const options = {
        port: listenPort,
        host: '127.0.0.1',
        // pureProxy：只关掉 WebUI；capture：必须显式开启，否则 pureProxy 下 whistle 只做盲隧道，HTTPS 只会记录成 host:443
        mode: 'pureProxy|capture',
        storage: opts.storage || 'sniffkit',
        debugMode: false,
      };

      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error('whistle 启动超时'));
        }
      }, 15000);

      proxy = whistleMod(options, function (events) {
        if (!events) events = proxy;
        try {
          // 清理上次异常退出可能残留的默认规则（流量转发），避免出现“状态显示关闭但仍在转发”
          rulesUtil.rules.setDefault(forwardingTarget ? forwardRuleText(forwardingTarget) : '');
        } catch (e) { console.error('[whistle] post-start rule error', e); }
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        started = true;
        resolve({ port: listenPort, proxy: events || proxy });
      });
    } catch (e) {
      reject(e);
    }
  });
}

function forwardRuleText(target) {
  return '* proxy://' + target;
}

function getProxy() { return proxy; }
function getPort() { return listenPort; }
function isStarted() { return started; }

function getData(options) {
  if (!proxy || typeof proxy.getData !== 'function') return null;
  return proxy.getData(options);
}

function getItem(id) {
  if (!proxy || typeof proxy.getItem !== 'function') return null;
  return proxy.getItem(id);
}

/** 设置 / 取消流量转发（上游代理），target 形如 127.0.0.1:8888 */
function setForward(target) {
  if (!rulesUtil) throw new Error('whistle 未启动');
  const t = String(target || '').trim();
  if (t) {
    if (!/^[^\s:]+:\d{1,5}$/.test(t)) throw new Error('转发地址格式应为 host:port，例如 127.0.0.1:8888');
    rulesUtil.rules.setDefault(forwardRuleText(t));
    forwardingTarget = t;
  } else {
    rulesUtil.rules.setDefault('');
    forwardingTarget = '';
  }
  return forwardingTarget;
}

function getForward() { return forwardingTarget; }

function getRuntimeInfo() {
  if (!proxy || typeof proxy.getRuntimeInfo !== 'function') return null;
  try { return proxy.getRuntimeInfo(); } catch (e) { return null; }
}

module.exports = { start, getProxy, getPort, isStarted, getData, getItem, setForward, getForward, getCertPath, getRuntimeInfo };