'use strict';
/**
 * WinDivert 重定向逻辑单元测试（不加载驱动，模拟收发包）
 * 运行：node scripts/test-global-logic.js
 */
const path = require('path');
const gc = require(path.join(__dirname, '..', 'electron', 'global-capture'));

function ipToU32(ip) { return ip.split('.').reduce((a, o) => ((a << 8) | (+o)) >>> 0, 0); }
function u32ToIp(n) { return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.'); }

const SYN = 0x02, ACK = 0x10, PSH = 0x08, FIN = 0x01;

function buildTcp({ srcIp, dstIp, srcPort, dstPort, flags, len = 40 }) {
  const b = Buffer.alloc(len);
  b[0] = 0x45;
  b.writeUInt16BE(len, 2);
  b[8] = 64; b[9] = 6; // TTL, TCP
  b.writeUInt32BE(ipToU32(srcIp), 12);
  b.writeUInt32BE(ipToU32(dstIp), 16);
  const t = 20;
  b.writeUInt16BE(srcPort, t);
  b.writeUInt16BE(dstPort, t + 2);
  b[12 + t] = 0x50; // data offset 20
  b[13 + t] = flags;
  b[14 + t] = 0xff; b[15 + t] = 0xff;
  return b;
}

function makeAddr({ outbound = 0, loopback = 0, ipv6 = 0 } = {}) {
  const a = Buffer.alloc(80);
  const v = (((outbound ? 1 : 0) << 17) | ((loopback ? 1 : 0) << 18) | ((ipv6 ? 1 : 0) << 20)) >>> 0;
  a.writeUInt32LE(v, 8);
  return a;
}

let failed = 0;
const check = (name, cond, extra) => {
  console.log((cond ? '  PASS ' : '  FAIL ') + name + (extra ? '  → ' + extra : ''));
  if (!cond) failed++;
};

const PROXY_PORT = 8899;
const sent = [];
const t = gc._test.begin({
  proxyPort: PROXY_PORT,
  ownerResolver: () => 0, // 非本进程
  send: (handle, pkt, len, sendLen, addr) => { sent.push({ pkt: Buffer.from(pkt.subarray(0, len)), addr: Buffer.from(addr) }); sendLen[0] = len; return true; },
  calc: () => true,
});
const feed = (buf, addr) => { sent.length = 0; gc._test.processPacket(buf, buf.length, addr); return sent[sent.length - 1]; };

const CLIENT = { ip: '192.168.1.27', port: 55555 };
const SERVER = { ip: '93.184.216.34', port: 443 };

// 1. 出站 SYN（新连接）→ 目的地址改写为 127.0.0.1:proxyPort，并建立映射
let out = feed(buildTcp({ srcIp: CLIENT.ip, dstIp: SERVER.ip, srcPort: CLIENT.port, dstPort: SERVER.port, flags: SYN }), makeAddr({ outbound: 1 }));
check('SYN 重写目的 IP 为 127.0.0.1', u32ToIp(out.pkt.readUInt32BE(16)) === '127.0.0.1', u32ToIp(out.pkt.readUInt32BE(16)));
check('SYN 重写目的端口为代理端口', out.pkt.readUInt16BE(22) === PROXY_PORT, out.pkt.readUInt16BE(22));
check('SYN 源地址保持不变', u32ToIp(out.pkt.readUInt32BE(12)) === CLIENT.ip && out.pkt.readUInt16BE(20) === CLIENT.port);
check('建立端口映射', t.connMap.get(CLIENT.port) && t.connMap.get(CLIENT.port).dstPort === SERVER.port, JSON.stringify(t.connMap.get(CLIENT.port)));
check('addr 透传（outbound 标志不变）', ((out.addr.readUInt32LE(8) >>> 17) & 1) === 1);

// 2. 同连接后续出站数据包（ACK+PSH）→ 仍改写目的地址
out = feed(buildTcp({ srcIp: CLIENT.ip, dstIp: SERVER.ip, srcPort: CLIENT.port, dstPort: SERVER.port, flags: ACK | PSH, len: 60 }), makeAddr({ outbound: 1 }));
check('后续出站数据包仍重定向到代理', u32ToIp(out.pkt.readUInt32BE(16)) === '127.0.0.1' && out.pkt.readUInt16BE(22) === PROXY_PORT);

// 3. 回程包（来自 127.0.0.1:proxyPort，loopback inbound）→ 源地址还原为原始服务器
out = feed(buildTcp({ srcIp: '127.0.0.1', dstIp: CLIENT.ip, srcPort: PROXY_PORT, dstPort: CLIENT.port, flags: ACK | PSH, len: 100 }), makeAddr({ inbound: 0, outbound: 0, loopback: 1 }));
check('回程包源 IP 还原为原始服务器', u32ToIp(out.pkt.readUInt32BE(12)) === SERVER.ip, u32ToIp(out.pkt.readUInt32BE(12)));
check('回程包源端口还原为 443', out.pkt.readUInt16BE(20) === SERVER.port, out.pkt.readUInt16BE(20));
check('回程包目的地址保持为客户', u32ToIp(out.pkt.readUInt32BE(16)) === CLIENT.ip && out.pkt.readUInt16BE(22) === CLIENT.port);

// 4. 本进程（whistle）自己发起的连接 → 原样放行，不建立映射
gc._test.end();
const sent2 = [];
const t2 = gc._test.begin({ proxyPort: PROXY_PORT, ownerResolver: () => process.pid, send: (h, pkt, len, sl, addr) => { sent2.push({ pkt: Buffer.from(pkt.subarray(0, len)), addr: Buffer.from(addr) }); sl[0] = len; return true; }, calc: () => true });
const selfPkt = buildTcp({ srcIp: CLIENT.ip, dstIp: SERVER.ip, srcPort: 55556, dstPort: 443, flags: SYN });
gc._test.processPacket(selfPkt, selfPkt.length, makeAddr({ outbound: 1 }));
check('本进程外连 SYN 不被重定向', sent2.length === 1 && u32ToIp(sent2[0].pkt.readUInt32BE(16)) === SERVER.ip && !t2.connMap.has(55556), 'sent=' + sent2.length);
gc._test.end();

// 5. 其他边界
const sent3 = [];
gc._test.begin({ proxyPort: PROXY_PORT, ownerResolver: () => 0, send: (h, pkt, len, sl) => { sent3.push(Buffer.from(pkt.subarray(0, len))); sl[0] = len; return true; }, calc: () => true });
// 5.1 回程包但未知端口 → 原样放行
let p = buildTcp({ srcIp: '127.0.0.1', dstIp: CLIENT.ip, srcPort: PROXY_PORT, dstPort: 44444, flags: ACK });
gc._test.processPacket(p, p.length, makeAddr({ inbound: 0, loopback: 1 }));
check('未知端口的回程包原样放行', u32ToIp(sent3[0].readUInt32BE(12)) === '127.0.0.1');
// 5.2 IPv6 包 → 原样放行
let v6 = Buffer.alloc(60); v6[0] = 0x60; v6[6] = 6;
gc._test.processPacket(v6, v6.length, makeAddr({ outbound: 1, ipv6: 1 }));
check('IPv6 包原样放行不修改', sent3[1] && sent3[1][0] === 0x60);
// 5.3 非新连接且无映射的非 SYN 包（捕获开始前已建立的连接）→ 原样放行
p = buildTcp({ srcIp: CLIENT.ip, dstIp: SERVER.ip, srcPort: 44445, dstPort: 80, flags: ACK | PSH });
gc._test.processPacket(p, p.length, makeAddr({ outbound: 1 }));
check('无映射的旧连接数据包原样放行', sent3[2] && u32ToIp(sent3[2].readUInt32BE(16)) === SERVER.ip);
// 5.4 目的端口非 80/443（防御性）→ 原样放行
p = buildTcp({ srcIp: CLIENT.ip, dstIp: SERVER.ip, srcPort: 44446, dstPort: 8080, flags: SYN });
gc._test.processPacket(p, p.length, makeAddr({ outbound: 1 }));
check('非 80/443 流量原样放行', sent3[3] && sent3[3].readUInt16BE(22) === 8080);
gc._test.end();

// 6. 再次开始捕获后旧连接不影响新 SYN（端口复用）
const t6 = gc._test.begin({ proxyPort: PROXY_PORT, ownerResolver: () => 0, send: () => true, calc: () => true });
p = buildTcp({ srcIp: CLIENT.ip, dstIp: '1.2.3.4', srcPort: CLIENT.port, dstPort: 80, flags: SYN });
gc._test.processPacket(p, p.length, makeAddr({ outbound: 1 }));
check('端口复用的新 SYN 覆盖映射', t6.connMap.get(CLIENT.port).dstIp === ipToU32('1.2.3.4'));
gc._test.end();

console.log('\n结果:', failed ? failed + ' 项失败' : '全部通过');
process.exit(failed ? 1 : 0);