import { execFile } from 'node:child_process';
import fs from 'node:fs';

/**
 * Apps started from Finder/Dock get a minimal PATH (/usr/bin:/bin...). Load the user's login shell
 * environment so commands like node, npm, brew, python, git from Homebrew/nvm are found.
 */
export function loadShellEnv(): Promise<void> {
  if (process.platform === 'win32') return Promise.resolve();
  const shell = process.env.SHELL && fs.existsSync(process.env.SHELL) ? process.env.SHELL : (fs.existsSync('/bin/zsh') ? '/bin/zsh' : '/bin/bash');
  const marker = '__LCA_ENV__';
  return new Promise((resolve) => {
    execFile(shell, ['-ilc', `echo ${marker}; env; echo ${marker}`], { timeout: 6000, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, DISABLE_AUTO_UPDATE: 'true' } }, (err, stdout) => {
      if (!err && stdout) {
        const parts = stdout.split(marker);
        const block = parts.length >= 3 ? parts[1] : '';
        for (const line of block.split('\n')) {
          const i = line.indexOf('=');
          if (i <= 0) continue;
          const k = line.slice(0, i);
          const v = line.slice(i + 1);
          if (k === 'PATH' || k === 'NVM_DIR' || k === 'PYENV_ROOT' || k === 'GOPATH' || k === 'JAVA_HOME' || k === 'ANDROID_HOME' || k === 'HOMEBREW_PREFIX' || k === 'LANG') {
            process.env[k] = v;
          }
        }
      }
      // Always make sure common locations are on PATH
      const extra = ['/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin', `${process.env.HOME}/.local/bin`, `${process.env.HOME}/.cargo/bin`, `${process.env.HOME}/.bun/bin`];
      const cur = (process.env.PATH ?? '').split(':');
      for (const e of extra) if (!cur.includes(e) && fs.existsSync(e)) cur.push(e);
      process.env.PATH = cur.filter(Boolean).join(':');
      resolve();
    });
  });
}
