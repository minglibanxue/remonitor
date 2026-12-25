'use strict';
/**
 * adb 手机抓包模块的无头自测（不需要真实手机）
 * 运行：node scripts/test-adb.js
 */
const path = require('path');
const os = require('os');
const fs = require('fs');

const TMP = path.join(os.tmpdir(), 'sniffkit-adb-test-' + Date.now());
const adb = require(path.join(__dirname, '..', 'electron', 'adb'));
adb.configure({ dataDir: TMP });

let failed = 0;
const check = (name, cond, extra) => {
  console.log((cond ? '  PASS ' : '  FAIL ') + name + (extra ? '  → ' + extra : ''));
  if (!cond) failed++;
};

const SAMPLE = [
  '* daemon not running; starting now at tcp:5037',
  '* daemon started successfully',
  'List of devices attached',
  'R58M12ABCDE            device product:beyond1lte model:SM_G973N device:beyond1lte transport_id:1',
  '1234567890             unauthorized',
  '',
  'emulator-5554          offline',
].join('\r\n');

(async () => {
  const list = adb.parseDevices(SAMPLE);
  check('解析出 3 个设备', list.length === 3, 'got ' + list.length);
  check('serial 正确', list[0].serial === 'R58M12ABCDE', list[0].serial);
  check('state 正确', list[0].state === 'device', list[0].state);
  check('model 中下划线转空格', list[0].model === 'SM G973N', list[0].model);
  check('transport_id 解析', list[0].transportId === '1', list[0].transportId);
  check('未授权设备状态被识别', list[1].state === 'unauthorized', list[1].state);
  check('无 model 时回退 serial', list[2].model === 'emulator-5554', list[2].model);
  check('空输出不报错', adb.parseDevices('').length === 0, '');
  check('无设备列表头时不误判', adb.parseDevices('adb server version (41)\n').length === 0, '');
  check('状态中文文案', adb.deviceStateLabel('unauthorized').includes('未授权'), adb.deviceStateLabel('unauthorized'));

  const cands = adb.candidatePaths();
  check('候选路径包含 platform-tools', cands.some((p) => /platform-tools/i.test(p)), cands.length + ' 个候选');

  // adb 路径持久化
  adb.setAdbPath(path.join(TMP, 'fake-adb.exe'));
  const savedPath = path.join(TMP, 'adb-settings.json');
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(savedPath, 'utf8')); } catch (e) { /* ignore */ }
  check('adb 路径写入配置文件', /fake-adb\.exe$/.test(saved.adbPath || ''), JSON.stringify(saved));

  // 没有真实设备时，连接应给出可读错误（ADB_MISSING / NO_DEVICE），而不是抛未捕获异常
  adb.setAdbPath('');
  let code = '';
  let msg = '';
  try {
    await adb.connect({ port: 8899, serial: '' });
  } catch (e) {
    code = e.code || '';
    msg = String(e.message || e);
  }
  check('无设备连接失败并给出明确错误码', ['ADB_MISSING', 'NO_DEVICE', 'ADB_FAILED', 'ADB_TIMEOUT'].includes(code), code + ' / ' + msg);
  check('错误信息是中文可读文案', /adb|手机|设备/.test(msg), msg);

  // 端口非法时立即报错，不执行 adb
  let portMsg = '';
  try { await adb.connect({ port: 0, serial: 'x' }); } catch (e) { portMsg = String(e.message || e); }
  check('端口无效时提示等待内核就绪', /端口|就绪/.test(portMsg), portMsg);

  // 退出清理在 adb 路径失效时应安全返回 false（不 spawn 不存在的文件）
  adb.setAdbPath(path.join(TMP, 'not-exists-adb.exe'));
  const syncOk = adb.disconnectSync({ serial: 'x', port: 8899 });
  check('adb 路径失效时同步清理安全返回', syncOk === false, String(syncOk));

  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { /* ignore */ }

  console.log(failed ? '\n手机抓包模块测试：' + failed + ' 项失败' : '\n手机抓包模块测试：全部通过');
  process.exit(failed ? 1 : 0);
})();