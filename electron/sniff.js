'use strict';

/**
 * 资源嗅探与分类：
 *  - 图片：按扩展名 / Content-Type / 文件魔数识别
 *  - 视频：mp4 / m3u8(HLS 直播流) / flv / ts / webm / mpd 等
 *  - 电子书：pdf / epub / mobi / azw3 / chm / djvu 等
 */

const IMAGE_EXT = new Set(['jpg', 'jpeg', 'jfif', 'png', 'apng', 'gif', 'webp', 'bmp', 'svg', 'ico', 'avif', 'heic', 'heif']);
const VIDEO_EXT = new Set(['mp4', 'm3u8', 'm3u', 'flv', 'ts', 'mkv', 'webm', 'mov', 'avi', 'm4v', 'mpd', 'f4v', 'wmv', '3gp', 'mpg', 'mpeg', 'rmvb', 'm2ts']);
const EBOOK_EXT = new Set(['pdf', 'epub', 'mobi', 'azw', 'azw3', 'chm', 'djvu', 'fb2', 'cbz', 'cbr', 'lit']);

const TEXT_EXT = new Set(['json', 'html', 'htm', 'js', 'mjs', 'css', 'xml', 'txt', 'md', 'csv', 'yml', 'yaml', 'm3u8', 'm3u', 'mpd', 'svg', 'ts', 'm4s', 'map']);

const EBOOK_MIME_RE = /^(application\/pdf|application\/epub\+zip|application\/x-mobipocket-ebook|application\/vnd\.amazon\.ebook|application\/x-chm|image\/vnd\.djvu|application\/djvu)/;

function getExt(url) {
  try {
    const u = new URL(url);
    const seg = u.pathname.split('/').filter(Boolean).pop() || '';
    const i = seg.lastIndexOf('.');
    if (i <= 0) return '';
    return seg.slice(i + 1).toLowerCase();
  } catch (e) {
    const clean = String(url || '').split(/[?#]/)[0];
    const seg = clean.split('/').filter(Boolean).pop() || '';
    const i = seg.lastIndexOf('.');
    return i > 0 ? seg.slice(i + 1).toLowerCase() : '';
  }
}

function sniffMagic(buf) {
  if (!buf || buf.length < 4) return null;
  if (buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46) return { category: 'ebook', kind: 'PDF' }; // %PDF
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return { category: 'image', kind: 'PNG' };
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { category: 'image', kind: 'JPEG' };
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return { category: 'image', kind: 'GIF' };
  if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return { category: 'image', kind: 'WEBP' };
  if (buf[0] === 0x42 && buf[1] === 0x4d) return { category: 'image', kind: 'BMP' };
  return null;
}

function classify(url, mime, headBuf, extIn) {
  const ext = extIn != null ? extIn : getExt(url);
  const m = String(mime || '').toLowerCase();
  const u = String(url || '').toLowerCase();

  // 电子书
  if (EBOOK_MIME_RE.test(m) || EBOOK_EXT.has(ext)) {
    let kind = ext ? ext.toUpperCase() : '';
    if (/pdf/.test(m)) kind = 'PDF';
    else if (/epub/.test(m)) kind = 'EPUB';
    else if (/mobipocket/.test(m)) kind = 'MOBI';
    else if (/amazon\.ebook/.test(m)) kind = 'AZW';
    else if (/chm/.test(m)) kind = 'CHM';
    else if (/djvu/.test(m)) kind = 'DJVU';
    if (!kind) kind = '电子书';
    return { category: 'ebook', kind, isStream: false };
  }

  // JSON 接口（application/json、application/xxx+json、.json）
  if (ext === 'json' || /json/.test(m)) {
    return { category: 'json', kind: 'JSON', isStream: false };
  }

  // 视频 / 流媒体
  if (m.startsWith('video/') || /mpegurl|dash\+xml/.test(m) || VIDEO_EXT.has(ext)) {
    if (ext === 'm3u8' || ext === 'm3u' || /mpegurl/.test(m)) {
      return { category: 'video', kind: 'M3U8 直播流', isStream: true };
    }
    if (ext === 'mpd' || /dash\+xml/.test(m)) return { category: 'video', kind: 'MPD 流', isStream: true };
    if (ext === 'ts' || ext === 'm2ts' || /mp2t/.test(m)) return { category: 'video', kind: 'TS 切片', isStream: false };
    return { category: 'video', kind: (ext || 'VIDEO').toUpperCase(), isStream: false };
  }

  // 图片
  if (m.startsWith('image/') || IMAGE_EXT.has(ext)) {
    if (ext === 'svg' || m === 'image/svg+xml') return { category: 'image', kind: 'SVG' };
    return { category: 'image', kind: (ext || m.replace('image/', '')).toUpperCase() || 'IMAGE' };
  }

  // 魔数兜底（有些资源 URL 无扩展名 / 返回 octet-stream）
  const magic = sniffMagic(headBuf);
  if (magic) return { category: magic.category, kind: magic.kind, isStream: false };

  // m3u8 内容兜底
  if (headBuf && headBuf.length > 8 && headBuf.toString('utf8', 0, 64).trimStart().startsWith('#EXTM3U')) {
    return { category: 'video', kind: 'M3U8 直播流', isStream: true };
  }

  return { category: 'other', kind: ext ? ext.toUpperCase() : '', isStream: false };
}

function isTextMime(mime, ext) {
  const m = String(mime || '').toLowerCase();
  if (!m) return TEXT_EXT.has(ext);
  if (m.startsWith('text/')) return true;
  if (/json|javascript|xml|html|x-www-form-urlencoded|mpegurl|dash\+xml|graphql|csv|yaml/.test(m)) return true;
  return false;
}

function isTextual(ext) {
  return TEXT_EXT.has(ext);
}

function parseUrl(url) {
  try {
    const u = new URL(url);
    return { protocol: u.protocol.replace(':', ''), host: u.host, hostname: u.hostname, path: (u.pathname || '/') + (u.search || '') };
  } catch (e) {
    return { protocol: '', host: '', hostname: '', path: url || '' };
  }
}

function tryPretty(text) {
  return text;
}

const MAX_PREVIEW_TEXT = 200 * 1024;
const MAX_THUMB_BYTES = 1024 * 1024;
const MAX_REQ_PREVIEW = 100 * 1024;

/**
 * 将 whistle 的 session item 转成 SniffKit 的记录
 */
function buildRecord(item, opts) {
  opts = opts || {};
  const url = item.url || '';
  const u = parseUrl(url);
  const req = item.req || {};
  const res = item.res || {};
  const headers = res.headers || {};
  const mime = String(headers['content-type'] || headers['Content-Type'] || '').split(';')[0].trim().toLowerCase();
  const ext = getExt(url);

  let resBuf = null;
  if (res.base64 && typeof res.base64 === 'string') {
    try { resBuf = Buffer.from(res.base64, 'base64'); } catch (e) { resBuf = null; }
  } else if (Buffer.isBuffer(res.body)) {
    resBuf = res.body;
  } else if (typeof res.body === 'string' && res.body) {
    resBuf = Buffer.from(res.body, 'utf8');
  }

  const head = resBuf ? resBuf.subarray(0, 64) : null;
  const cls = classify(url, mime, head, ext);
  const textual = isTextMime(mime, ext) || isTextual(ext);

  let textPreview = '';
  let previewType = 'binary';
  if (resBuf && resBuf.length && textual && cls.category !== 'image') {
    let s = resBuf.subarray(0, MAX_PREVIEW_TEXT).toString('utf8');
    textPreview = s;
    previewType = /json/.test(mime) || ext === 'json' ? 'json' : 'text';
  }

  let thumb = null;
  if (cls.category === 'image' && resBuf && resBuf.length && resBuf.length <= MAX_THUMB_BYTES && !/svg/.test(mime) && ext !== 'svg') {
    let imgMime = mime && mime.startsWith('image/') ? mime : '';
    if (!imgMime) {
      const k = cls.kind;
      imgMime = k === 'PNG' ? 'image/png' : k === 'JPG' || k === 'JPEG' ? 'image/jpeg' : k === 'GIF' ? 'image/gif' : k === 'WEBP' ? 'image/webp' : k === 'BMP' ? 'image/bmp' : /^image\//.test(mime) ? mime : '';
    }
    if (imgMime) { thumb = 'data:' + imgMime + ';base64,' + resBuf.toString('base64'); previewType = 'image'; }
  }

  let reqText = '';
  let reqBuf = null;
  if (req.base64 && typeof req.base64 === 'string') {
    try { reqBuf = Buffer.from(req.base64, 'base64'); } catch (e) { reqBuf = null; }
  } else if (Buffer.isBuffer(req.body)) {
    reqBuf = req.body;
  } else if (typeof req.body === 'string' && req.body) {
    reqBuf = Buffer.from(req.body, 'utf8');
  }
  const reqMime = String((req.headers && (req.headers['content-type'] || req.headers['Content-Type'])) || '').toLowerCase();
  if (reqBuf && reqBuf.length && (/json|text|xml|javascript|x-www-form-urlencoded/.test(reqMime))) {
    reqText = reqBuf.subarray(0, MAX_REQ_PREVIEW).toString('utf8');
  }

  const startTime = item.startTime || Date.now();
  const endTime = item.endTime || item.responseTime || 0;
  const duration = endTime ? Math.max(0, endTime - startTime) : 0;
  const size = typeof res.size === 'number' ? res.size : (resBuf ? resBuf.length : 0);
  const reqSize = typeof req.size === 'number' ? req.size : (reqBuf ? reqBuf.length : 0);
  const rawStatus = res.statusCode;
  const statusNum = rawStatus != null ? Number(rawStatus) : NaN;
  const status = Number.isFinite(statusNum) && statusNum > 0 ? statusNum : null;
  // whistle 异常会话的 statusCode 是字符串（captureError / aborted 等），单独保留用于展示
  const statusText = res.statusMessage || (rawStatus != null && status == null ? String(rawStatus) : '');
  const pending = rawStatus == null;

  return {
    id: item.id,
    url,
    host: u.host,
    hostname: u.hostname,
    path: u.path,
    protocol: u.protocol || (item.isHttps ? 'https' : 'http'),
    isHttps: u.protocol === 'https' || !!item.isHttps,
    method: (req.method || 'GET').toUpperCase(),
    status,
    statusText,
    mime,
    ext,
    category: cls.category,
    kind: cls.kind,
    isStream: !!cls.isStream,
    size,
    reqSize,
    startTime,
    duration,
    pending,
    remoteIp: res.ip || req.ip || '',
    clientIp: item._clientIp || '',
    httpVersion: req.httpVersion || '',
    useH2: !!item.useH2,
    // 列表用
    thumb,
    previewType,
    textPreview: textPreview.length > 30000 ? textPreview.slice(0, 30000) : textPreview,
    // 详情用
    detail: {
      reqHeaders: req.headers || {},
      resHeaders: res.headers || {},
      reqText,
      text: textPreview,
      thumb,
      previewType,
      rawUrl: item.realUrl || url,
      rules: item.rules || null,
    },
  };
}

/** 生成给渲染进程的轻量列表项（不含详情大字段） */
function toListItem(rec) {
  return {
    id: rec.id,
    url: rec.url,
    host: rec.host,
    path: rec.path,
    protocol: rec.protocol,
    isHttps: rec.isHttps,
    method: rec.method,
    status: rec.status,
    statusText: rec.statusText,
    mime: rec.mime,
    ext: rec.ext,
    category: rec.category,
    kind: rec.kind,
    isStream: rec.isStream,
    size: rec.size,
    reqSize: rec.reqSize,
    startTime: rec.startTime,
    duration: rec.duration,
    pending: rec.pending,
    remoteIp: rec.remoteIp,
    thumb: rec.thumb,
    previewType: rec.previewType,
  };
}

module.exports = { classify, buildRecord, toListItem, getExt, parseUrl, IMAGE_EXT, VIDEO_EXT, EBOOK_EXT };