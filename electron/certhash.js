'use strict';

/**
 * 计算证书的 Android 系统证书文件名（= OpenSSL 的 `x509 -subject_hash_old`）
 *
 * Android 的 /system/etc/security/cacerts/ 里每个文件都必须叫 `<hash>.0`，
 * 其中 hash 是「证书 subject 的 DER 编码做 MD5，取前 4 字节按小端解释」得到的 8 位十六进制。
 * 名字不对，系统就直接忽略这个证书（表现为「装了但还是抓不到 HTTPS」）。
 *
 * 这里只用 Node 自带的 crypto + 一点点 DER 解析，不依赖 openssl 命令。
 */

const crypto = require('crypto');

/** 读一个 DER TLV（只支持证书里会出现的定长/不定长基本形式） */
function readTLV(buf, off) {
  const tag = buf[off];
  let len = buf[off + 1];
  let p = off + 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + buf[p + i];
    p += n;
  }
  if (!Number.isFinite(len) || p + len > buf.length) throw new Error('证书 DER 结构解析失败');
  return { tag, start: off, valueStart: p, len, end: p + len };
}

/** PEM → DER；本来就是 DER 就原样返回 */
function toDer(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input));
  const text = buf.toString('latin1');
  if (text.indexOf('-----BEGIN') === -1) return buf;
  const m = /-----BEGIN [^-]+-----([\s\S]*?)-----END [^-]+-----/.exec(text);
  if (!m) throw new Error('PEM 证书格式无效');
  return Buffer.from(m[1].replace(/[^A-Za-z0-9+/=]/g, ''), 'base64');
}

/** 取出 tbsCertificate 里 subject 字段的完整 DER（含 tag + 长度） */
function subjectDer(derBuf) {
  const cert = readTLV(derBuf, 0); // Certificate ::= SEQUENCE
  const tbs = readTLV(derBuf, cert.valueStart); // TBSCertificate ::= SEQUENCE
  let pos = tbs.valueStart;
  let hasVersion = false;
  const first = readTLV(derBuf, pos);
  if (first.tag === 0xa0) {
    // [0] EXPLICIT version
    hasVersion = true;
    pos = first.end;
  }
  // 跳过 version 之后字段顺序固定为：serialNumber(0) signature(1) issuer(2) validity(3) subject(4)
  const wantIndex = 4;
  let subject = null;
  for (let i = 0; i <= wantIndex; i++) {
    const tlv = readTLV(derBuf, pos);
    if (i === wantIndex) subject = tlv;
    pos = tlv.end;
  }
  if (!subject) throw new Error('未能从证书中定位 subject');
  return derBuf.slice(subject.start, subject.end);
}

/** 返回 8 位小写十六进制，例如 "a1b2c3d4" */
function subjectHashOld(input) {
  const der = toDer(input);
  const sub = subjectDer(der);
  const md5 = crypto.createHash('md5').update(sub).digest();
  return md5.readUInt32LE(0).toString(16).padStart(8, '0');
}

/** 读证书文件并返回 { hash, fileName, pem, der, subject, validTo } */
function inspect(certText) {
  const pemBuf = Buffer.isBuffer(certText) ? certText : Buffer.from(String(certText));
  const der = toDer(pemBuf);
  const hash = subjectHashOld(der);
  let subject = '';
  let validTo = '';
  try {
    const x = new crypto.X509Certificate(der);
    subject = x.subject;
    validTo = x.validTo;
  } catch (e) { /* 忽略：仅做展示用 */ }
  return { hash, fileName: hash + '.0', pem: toPem(der), der, subject, validTo };
}

function toPem(der) {
  const b64 = der.toString('base64').replace(/(.{64})/g, '$1\n').replace(/\n$/, '');
  return '-----BEGIN CERTIFICATE-----\n' + b64 + '\n-----END CERTIFICATE-----\n';
}

module.exports = { subjectHashOld, inspect, toDer, toPem };