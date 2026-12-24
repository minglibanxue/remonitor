'use strict';

/**
 * 系统托盘（通知区域 / 角标）：
 *  - 关闭主窗口时隐藏到托盘而不是退出，抓包/转发继续在后台运行
 *  - 左键单击托盘图标重新显示主窗口，右键菜单可显示主窗口或退出
 */

const fs = require('fs');
const path = require('path');
const { Tray, Menu, nativeImage, app } = require('electron');

function iconCandidates(withIco) {
  const names = withIco ? ['icon.ico', 'icon.png'] : ['icon.png'];
  const dirs = [];
  if (app.isPackaged) dirs.push(process.resourcesPath, path.join(process.resourcesPath, 'bin'));
  dirs.push(path.join(app.getAppPath(), 'build'), path.join(__dirname, '..', 'build'));
  const out = [];
  for (const n of names) for (const d of dirs) out.push(path.join(d, n));
  return out;
}

/** 窗口 / 标题栏图标（打包后在 resources/icon.ico，开发时在 build/icon.ico） */
function getWindowIconPath() {
  for (const p of iconCandidates(true)) {
    try { if (fs.existsSync(p)) return p; } catch (e) { /* ignore */ }
  }
  return '';
}

/** 托盘图标：从大图缩出 16px / 32px 两个表示，高分屏也清晰 */
function buildTrayImage() {
  for (const p of iconCandidates(false)) {
    try {
      if (!fs.existsSync(p)) continue;
      const src = nativeImage.createFromPath(p);
      if (src.isEmpty()) continue;
      const image = nativeImage.createEmpty();
      for (const scaleFactor of [1, 2]) {
        const size = 16 * scaleFactor;
        image.addRepresentation({ scaleFactor, buffer: src.resize({ width: size, height: size, quality: 'best' }).toPNG() });
      }
      return image;
    } catch (e) { /* try next */ }
  }
  return nativeImage.createEmpty();
}

/**
 * @param {{ onShow: () => void, onQuit: () => void, tooltip?: string }} actions
 */
function createAppTray(actions) {
  const image = buildTrayImage();
  if (image.isEmpty()) return null;

  const tray = new Tray(image);
  const setTooltip = (text) => {
    try { if (!tray.isDestroyed()) tray.setToolTip(text || 'SniffKit 抓包分析工具'); } catch (e) { /* ignore */ }
  };
  setTooltip(actions.tooltip);

  const menu = Menu.buildFromTemplate([
    { label: '显示主窗口', click: () => actions.onShow() },
    { type: 'separator' },
    { label: '退出 SniffKit', click: () => actions.onQuit() },
  ]);
  tray.setContextMenu(menu);
  tray.on('click', () => actions.onShow());
  tray.on('double-click', () => actions.onShow());

  return {
    tray,
    setTooltip,
    /** 首次隐藏到托盘时冒泡提示（仅 Windows 通知区域） */
    notifyHidden() {
      try {
        if (process.platform !== 'win32' || tray.isDestroyed()) return;
        const icon = image.resize({ width: 32, height: 32 });
        tray.displayBalloon({
          icon,
          iconType: 'custom',
          title: 'SniffKit 仍在后台运行',
          content: '关闭窗口不会退出，代理抓包 / 全局抓包会继续运行。\n点击托盘图标可重新打开窗口，右键可退出。',
        });
      } catch (e) { /* ignore */ }
    },
    destroy() {
      try { if (!tray.isDestroyed()) tray.destroy(); } catch (e) { /* ignore */ }
    },
  };
}

module.exports = { createAppTray, getWindowIconPath };