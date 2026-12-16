// macOS only: verifies that sandboxed commands can write inside the workspace but not outside.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { sandboxProfile } = require('../dist/test-core.cjs');
const { execFileSync } = await import('node:child_process');

if (process.platform !== 'darwin') { console.log('skip: not macOS'); process.exit(0); }
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-sb-'));
const outside = path.join(os.homedir(), `lca-sandbox-should-not-exist-${process.pid}.txt`);
const profile = sandboxProfile(ws);
const run = (cmd) => {
  try { execFileSync('/usr/bin/sandbox-exec', ['-p', profile, '/bin/zsh', '-c', cmd], { cwd: ws, stdio: 'pipe' }); return true; } catch { return false; }
};
const inside = run('echo ok > inside.txt && cat inside.txt');
const out = run(`echo bad > "${outside}"`);
const npm = run('npm --version && node -e "require(\'fs\').writeFileSync(\'x.json\',\'{}\')"');
console.log({ inside, outsideBlocked: !out, npm });
if (fs.existsSync(outside)) fs.unlinkSync(outside);
if (!inside || out || !npm) { console.error('sandbox check FAILED'); process.exit(1); }
console.log('sandbox check OK');
