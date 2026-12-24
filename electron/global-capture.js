'use strict';

/**
 * WinDivert 全局抓包（透明重定向到本机 whistle 端口）
 *
 * 原理：
 *  - 用 WinDivert 在网络层捕获本机出站 TCP 80/443 流量，以及本机代理（127.0.0.1:proxyPort）回给客户端的回程包；
 *  - 对每个新连接（SYN）把目的地址重写为 127.0.0.1:proxyPort，并记录 源端口 -> 原始目的IP:端口 的映射；
 *  - 回程包（来自 127.0.0.1:proxyPort）还原源地址为原始服务器地址；
 *  - 本进程（Electron / whistle）自身发起的连接通过 GetExtendedTcpTable 查询所属 PID 后放行，避免回环；
 *  - 需要管理员权限运行（WinDivert 驱动加载）。
 */

const path = require('path');
const fs = require('fs');

let koffi = null;
let wd = null;
let handle = null;
let running = false;
let proxyPort = 0;
let getSelfPids = () => new Set([process.pid]);
let ownerResolver = null;

const connMap = new Map(); // clientSrcPort -> { dstIp:number, dstPort:number, ts:number }
let cleanupTimer = null;

let stats = { captured: 0, redirected: 0, restored: 0, passed: 0, dropped: 0, errors: 0 };
let lastError = '';

// iphlpapi (GetExtendedTcpTable)
let iphlp = null;
let GetExtendedTcpTable = null;

function initIpHelper() {
  if (GetExtendedTcpTable) return;
  iphlp = koffi.load('iphlpapi.dll');
  GetExtendedTcpTable = iphlp.func('uint32_t __stdcall GetExtendedTcpTable(_Out_ uint8_t *pTcTable, _Inout_ uint32_t *pdwSize, bool bOrder, uint32_t ulAf, int tableClass, uint32_t reserved)');
}

function getTcpOwnerPid(localPort) {
  try {
    initIpHelper();
    const size = new Uint32Array(1);
    size[0] = 0;
    const probe = Buffer.alloc(8);
    let r = GetExtendedTcpTable(probe, size, false, 2, 5, 0); // AF_INET=2, TCP_TABLE_OWNER_PID_ALL=5
    if (r !== 122 && r !== 0) return 0;
    const buf = Buffer.alloc(Math.max(size[0], 4096) + 2048);
    size[0] = buf.length;
    r = GetExtendedTcpTable(buf, size, false, 2, 5, 0);
    if (r !== 0) return 0;
    const n = buf.readUInt32LE(0);
    let listenPid = 0;
    for (let i = 0; i < n; i++) {
      const off = 4 + i * 24;
      if (off + 24 > buf.length) break;
      const state = buf.readUInt32LE(off);
      const rawPort = buf.readUInt32LE(off + 8);
      const lp = ((rawPort & 0xffff) >>> 8) | ((rawPort & 0xff) << 8);
      if (lp !== localPort) continue;
      const pid = buf.readUInt32LE(off + 20);
      if (!pid) continue;
      if (state === 2) { listenPid = listenPid || pid; continue; } // LISTEN
      return pid;
    }
    return listenPid;
  } catch (e) {
    return 0;
  }
}

function loadDll() {
  koffi = require('koffi');
  const candidates = [
    path.join(__dirname, '..', 'bin', 'WinDivert.dll'),
    path.join(process.resourcesPath || '', 'bin', 'WinDivert.dll'),
  ];
  let dllPath = '';
  for (const p of candidates) {
    try { if (p && fs.existsSync(p)) { dllPath = p; break; } } catch (e) { /* ignore */ }
  }
  if (!dllPath) throw new Error('未找到 WinDivert.dll');
  const lib = koffi.load(dllPath);
  const kernel32 = koffi.load('kernel32.dll');
  return {
    lib,
    open: lib.func('void * __stdcall WinDivertOpen(const char *filter, int layer, int16_t priority, uint64_t flags)'),
    recv: lib.func('bool __stdcall WinDivertRecv(void *handle, _Out_ uint8_t *pPacket, uint32_t packetLen, _Out_ uint32_t *pRecvLen, _Out_ uint8_t *pAddr)'),
    send: lib.func('bool __stdcall WinDivertSend(void *handle, const uint8_t *pPacket, uint32_t packetLen, _Out_ uint32_t *pSendLen, const uint8_t *pAddr)'),
    calc: lib.func('bool __stdcall WinDivertHelperCalcChecksums(uint8_t *pPacket, uint32_t packetLen, uint8_t *pAddr, uint64_t flags)'),
    close: lib.func('bool __stdcall WinDivertClose(void *handle)'),
    setParam: lib.func('bool __stdcall WinDivertSetParam(void *handle, int param, uint64_t value)'),
    getLastError: kernel32.func('uint32_t __stdcall GetLastError()'),
  };
}

function isInvalidHandle(h) {
  return h == null || h === 0 || h === 0n || h === 18446744073709551615n || h === '0xffffffffffffffff';
}

function start(options) {
  if (running) return { ok: true, filter: currentFilter };
  options = options || {};
  proxyPort = Number(options.proxyPort) || 0;
  if (!proxyPort) throw new Error('无效的代理端口');
  if (typeof options.getSelfPids === 'function') getSelfPids = options.getSelfPids;
  wd = loadDll();

  const filter = `(outbound and !loopback and (tcp.DstPort == 80 or tcp.DstPort == 443)) or (inbound and loopback and tcp.SrcPort == ${proxyPort})`;
  currentFilter = filter;
  const h = wd.open(filter, 0, 0, 0);
  if (isInvalidHandle(h)) {
    let code = 0;
    try { code = wd.getLastError(); } catch (e) { /* ignore */ }
    if (code === 5) {
      const err = new Error('全局抓包需要管理员权限（WinDivert 驱动加载被拒绝）');
      err.code = 'ADMIN_REQUIRED';
      throw err;
    }
    const err = new Error('WinDivert 启动失败，错误码 ' + code);
    err.code = 'WD_OPEN_FAILED';
    throw err;
  }
  handle = h;

  try {
    wd.setParam(handle, 0, 8192); // QUEUE_LENGTH
    wd.setParam(handle, 1, 2000); // QUEUE_TIME (ms)
  } catch (e) { /* optional */ }

  connMap.clear();
  stats = { captured: 0, redirected: 0, restored: 0, passed: 0, dropped: 0, errors: 0 };
  lastError = '';
  running = true;
  recvLoop();
  cleanupTimer = setInterval(cleanup, 10000);
  if (cleanupTimer.unref) cleanupTimer.unref();
  return { ok: true, filter };
}

let currentFilter = '';

function cleanup() {
  const now = Date.now();
  for (const [k, v] of connMap) {
    if (now - v.ts > 180000) connMap.delete(k);
  }
}

function stop() {
  if (!running && !handle) return { ok: true };
  running = false;
  if (cleanupTimer) { clearInterval(cleanupTimer); cleanupTimer = null; }
  const h = handle;
  handle = null;
  try { if (h != null && wd) wd.close(h); } catch (e) { /* ignore */ }
  connMap.clear();
  return { ok: true };
}

function recvLoop() {
  if (!running || handle == null) return;
  const pkt = Buffer.allocUnsafe(65535);
  const addr = Buffer.alloc(80);
  const recvLen = new Uint32Array(1);
  try {
    wd.recv.async(handle, pkt, 65535, recvLen, addr, (err, ok) => {
      if (!running) return;
      if (err || !ok) {
        stats.errors++;
        try { lastError = err ? String(err.message || err) : 'WinDivertRecv 返回 false'; } catch (e) { /* ignore */ }
        // 句柄被关闭则退出；其余错误稍作退避后继续
        if (running) setTimeout(recvLoop, 20);
        return;
      }
      const len = recvLen[0];
      if (!len) { setImmediate(recvLoop); return; }
      stats.captured++;
      try {
        processPacket(pkt, len, addr);
      } catch (e) {
        stats.errors++;
        lastError = String(e && e.message || e);
        // 出错时原样放行，避免断网
        sendPacket(pkt.subarray(0, len), addr);
      }
      setImmediate(recvLoop);
    });
  } catch (e) {
    stats.errors++;
    lastError = String(e && e.message || e);
    if (running) setTimeout(recvLoop, 50);
  }
}

function sendPacket(pkt, addr) {
  if (!running || handle == null) return false;
  const sendLen = new Uint32Array(1);
  try {
    const ok = wd.send(handle, pkt, pkt.length, sendLen, addr);
    if (!ok) { stats.errors++; }
    return !!ok;
  } catch (e) {
    stats.errors++;
    lastError = String(e && e.message || e);
    return false;
  }
}

const IP_LOCALHOST = 0x7f000001; // 127.0.0.1

function processPacket(pkt, len, addr) {
  if (len < 40) { stats.passed++; sendPacket(pkt.subarray(0, len), addr); return; }
  const ver = pkt[0] >> 4;
  if (ver !== 4) { stats.passed++; sendPacket(pkt.subarray(0, len), addr); return; } // IPv6 暂不处理，原样放行
  const ihl = (pkt[0] & 0x0f) * 4;
  if (ihl < 20 || len < ihl + 20 || pkt[9] !== 6) { stats.passed++; sendPacket(pkt.subarray(0, len), addr); return; } // 非 TCP
  const totalLen = Math.min(pkt.readUInt16BE(2) || len, len);
  const t = ihl;
  const srcPort = pkt.readUInt16BE(t);
  const dstPort = pkt.readUInt16BE(t + 2);
  const tcpHdrLen = (pkt[t + 12] >> 4) * 4;
  if (tcpHdrLen < 20) { stats.passed++; sendPacket(pkt.subarray(0, len), addr); return; }
  const flags = pkt[t + 13];
  const FIN = 0x01, SYN = 0x02, RST = 0x04, ACK = 0x10;

  const af = addr.readUInt32LE(8);
  const outbound = (af >>> 17) & 1;
  const loopback = (af >>> 18) & 1;

  // 场景一：出站、非回环、发往 80/443 的 TCP 包
  if (outbound && !loopback) {
    if (dstPort !== 80 && dstPort !== 443) { stats.passed++; sendPacket(pkt.subarray(0, len), addr); return; }
    let m = connMap.get(srcPort);
    if (!m) {
      if ((flags & SYN) && !(flags & ACK)) {
        // 新连接：先判断是否本进程（whistle/Electron）自己发起的连接
        const pid = (ownerResolver || getTcpOwnerPid)(srcPort);
        const self = getSelfPids();
        if (pid && self && (self.has(pid) || pid === process.pid)) {
          stats.passed++;
          sendPacket(pkt.subarray(0, len), addr);
          return;
        }
        const dstIp = pkt.readUInt32BE(16);
        if (dstIp === IP_LOCALHOST) { stats.passed++; sendPacket(pkt.subarray(0, len), addr); return; }
        m = { dstIp, dstPort, ts: Date.now() };
        connMap.set(srcPort, m);
      } else {
        stats.passed++;
        sendPacket(pkt.subarray(0, len), addr);
        return;
      }
    }
    // 重写目的地址为 127.0.0.1:proxyPort
    m.ts = Date.now();
    pkt.writeUInt32BE(IP_LOCALHOST, 16);
    pkt.writeUInt16BE(proxyPort, t + 2);
    // 清零校验和并让 WinDivert 重算
    pkt[10] = 0; pkt[11] = 0;
    pkt[t + 16] = 0; pkt[t + 17] = 0;
    try { wd.calc(pkt, totalLen, addr, 0); } catch (e) { /* ignore */ }
    stats.redirected++;
    if (flags & RST) connMap.delete(srcPort);
    sendPacket(pkt.subarray(0, totalLen), addr);
    return;
  }

  // 场景二：回程包（来自 127.0.0.1:proxyPort，loopback、inbound）
  if (!outbound && loopback && srcPort === proxyPort) {
    const m = connMap.get(dstPort);
    if (m) {
      m.ts = Date.now();
      pkt.writeUInt32BE(m.dstIp, 12);
      pkt.writeUInt16BE(m.dstPort, t);
      pkt[10] = 0; pkt[11] = 0;
      pkt[t + 16] = 0; pkt[t + 17] = 0;
      try { wd.calc(pkt, totalLen, addr, 0); } catch (e) { /* ignore */ }
      stats.restored++;
      sendPacket(pkt.subarray(0, totalLen), addr);
      return;
    }
    stats.passed++;
    sendPacket(pkt.subarray(0, totalLen), addr);
    return;
  }

  stats.passed++;
  sendPacket(pkt.subarray(0, len), addr);
}

function getStatus() {
  return {
    running,
    proxyPort,
    activeConnections: connMap.size,
    stats: Object.assign({}, stats),
    lastError,
  };
}

module.exports = { start, stop, getStatus };

// 仅供单元测试使用：向 processPacket 注入模拟的 WinDivert 后端
module.exports._test = {
  begin(opts) {
    proxyPort = opts.proxyPort;
    getSelfPids = opts.getSelfPids || (() => new Set([process.pid]));
    ownerResolver = opts.ownerResolver || (() => 0);
    connMap.clear();
    stats = { captured: 0, redirected: 0, restored: 0, passed: 0, dropped: 0, errors: 0 };
    running = true;
    handle = 1n;
    currentFilter = '';
    wd = { send: opts.send || (() => true), calc: opts.calc || (() => true) };
    return { connMap, stats };
  },
  end() {
    running = false;
    handle = null;
    wd = null;
    ownerResolver = null;
    connMap.clear();
  },
  processPacket,
};