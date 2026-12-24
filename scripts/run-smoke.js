'use strict';
/**
 * 以冒烟模式启动 Electron 应用并输出测试结果
 * 运行：npm run smoke
 */
const cp = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const electronExe = require('electron');
const resultFile = path.join(__dirname, 'smoke-result.json');
try { fs.unlinkSync(resultFile); } catch (e) { /* ignore */ }

const r = cp.spawnSync(electronExe, ['.'], {
  cwd: root,
  env: Object.assign({}, process.env, { SNIFFKIT_SMOKE: '1' }),
  timeout: 90000,
  stdio: 'ignore',
});

if (!fs.existsSync(resultFile)) {
  console.error('未生成测试结果，Electron 退出码:', r.status);
  process.exit(1);
}
const out = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
for (const c of out.checks) {
  console.log((c.pass ? '  PASS ' : '  FAIL ') + c.name + (c.extra ? '  → ' + c.extra : ''));
}
if (out.errors && out.errors.length) console.log('errors:', out.errors.join('\n'));
console.log('\n冒烟测试:', out.ok ? '全部通过' : '存在失败项');
process.exit(out.ok ? 0 : 1);