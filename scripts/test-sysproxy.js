const path = require('path');
const os = require('os');
const fs = require('fs');
const sp = require(path.join(__dirname, '..', 'electron', 'system-proxy'));
const backup = path.join(os.tmpdir(), 'sniffkit-sysproxy-test.json');
try { fs.unlinkSync(backup); } catch (e) {}

const before = sp.readState();
console.log('before:', before);
sp.enable(19999, backup);
const during = sp.readState();
console.log('during:', during, 'isOurs:', sp.isOurProxyOn(19999));
console.log('backup file:', fs.readFileSync(backup, 'utf8'));
sp.disable(backup);
const after = sp.readState();
console.log('after:', after);
const same = JSON.stringify(before) === JSON.stringify(after);
console.log(same ? 'PASS 系统代理已完整恢复' : 'FAIL 系统代理状态与原始不一致');
console.log('backup exists after disable:', fs.existsSync(backup));
process.exit(same && during.proxyEnable && during.proxyServer === '127.0.0.1:19999' ? 0 : 1);