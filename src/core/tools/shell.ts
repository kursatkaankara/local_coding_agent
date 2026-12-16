import { spawn, type ChildProcess } from 'node:child_process';
import os from 'node:os';
import fs from 'node:fs';
import type { ToolDef } from './types';
import { truncateMiddle } from './util';

const MAX_OUTPUT_CHARS = 14000;

export function defaultShell(): string {
  if (process.platform === 'win32') return 'cmd.exe';
  const s = process.env.SHELL;
  if (s && fs.existsSync(s)) return s;
  return fs.existsSync('/bin/zsh') ? '/bin/zsh' : '/bin/bash';
}

/** macOS sandbox profile: allow everything except writing outside the workspace and common caches. */
export function sandboxProfile(workspace: string): string {
  const home = os.homedir();
  const esc = (p: string) => p.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const realWs = (() => { try { return fs.realpathSync(workspace); } catch { return workspace; } })();
  const writable = [
    realWs, workspace, '/private/tmp', '/private/var/folders', '/tmp', '/var/folders',
    `${home}/.npm`, `${home}/.cache`, `${home}/Library/Caches`, `${home}/.cargo`, `${home}/.rustup`,
    `${home}/.pnpm-store`, `${home}/Library/pnpm`, `${home}/.yarn`, `${home}/.bun`, `${home}/go`,
    `${home}/.gradle`, `${home}/.m2`, `${home}/.local`, `${home}/.config`, `${home}/.pyenv`, `${home}/.nvm`,
    `${home}/.deno`, `${home}/.expo`, `${home}/.android`, `${home}/Library/Developer`,
  ];
  return [
    '(version 1)',
    '(allow default)',
    '(deny file-write*)',
    '(allow file-write*',
    ...writable.map((p) => `  (subpath "${esc(p)}")`),
    '  (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (literal "/dev/dtracehelper")',
    '  (regex #"^/dev/fd/") (regex #"^/dev/ttys"))',
  ].join('\n');
}

export function commandEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    CI: '1',
    TERM: 'dumb',
    NO_COLOR: '1',
    FORCE_COLOR: '0',
    PAGER: 'cat',
    GIT_PAGER: 'cat',
    GIT_TERMINAL_PROMPT: '0',
    npm_config_yes: 'true',
    HOMEBREW_NO_AUTO_UPDATE: '1',
  };
}

function buildSpawn(command: string, workspace: string, sandbox: boolean): { file: string; args: string[] } {
  const shell = defaultShell();
  if (process.platform === 'win32') return { file: shell, args: ['/d', '/s', '/c', command] };
  if (sandbox && process.platform === 'darwin' && fs.existsSync('/usr/bin/sandbox-exec')) {
    return { file: '/usr/bin/sandbox-exec', args: ['-p', sandboxProfile(workspace), shell, '-c', command] };
  }
  return { file: shell, args: ['-c', command] };
}

function killTree(proc: ChildProcess) {
  if (!proc.pid) return;
  try { process.kill(-proc.pid, 'SIGTERM'); } catch { try { proc.kill('SIGTERM'); } catch { /* ignore */ } }
  setTimeout(() => {
    try { process.kill(-proc.pid!, 'SIGKILL'); } catch { /* ignore */ }
  }, 2000).unref();
}

interface BgProcess {
  id: string;
  command: string;
  proc: ChildProcess;
  output: string;
  exitCode: number | null;
  startedAt: number;
  readOffset: number;
}

export class ProcessManager {
  private procs = new Map<string, BgProcess>();
  private counter = 0;

  start(command: string, cwd: string, sandbox: boolean): BgProcess {
    const { file, args } = buildSpawn(command, cwd, sandbox);
    const proc = spawn(file, args, { cwd, env: commandEnv(), detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const id = `p${++this.counter}`;
    const bp: BgProcess = { id, command, proc, output: '', exitCode: null, startedAt: Date.now(), readOffset: 0 };
    const onData = (d: Buffer) => {
      bp.output += d.toString('utf8');
      if (bp.output.length > 400_000) {
        const cut = bp.output.length - 200_000;
        bp.output = bp.output.slice(cut);
        bp.readOffset = Math.max(0, bp.readOffset - cut);
      }
    };
    proc.stdout?.on('data', onData);
    proc.stderr?.on('data', onData);
    proc.on('exit', (code, sig) => { bp.exitCode = code ?? (sig ? 128 : -1); });
    proc.on('error', (e) => { bp.output += `\n[hata] ${e.message}`; bp.exitCode = -1; });
    this.procs.set(id, bp);
    return bp;
  }

  get(id: string) { return this.procs.get(id); }
  list() { return [...this.procs.values()]; }

  kill(id: string): boolean {
    const p = this.procs.get(id);
    if (!p) return false;
    if (p.exitCode === null) killTree(p.proc);
    return true;
  }

  killAll() {
    for (const p of this.procs.values()) if (p.exitCode === null) killTree(p.proc);
  }
}

export interface RunResult { output: string; exitCode: number | null; timedOut: boolean; aborted: boolean }

export function runCommand(
  command: string,
  opts: { cwd: string; timeoutMs: number; sandbox: boolean; signal?: AbortSignal; onData?: (s: string) => void },
): Promise<RunResult> {
  return new Promise((resolve) => {
    const { file, args } = buildSpawn(command, opts.cwd, opts.sandbox);
    let output = '';
    let timedOut = false;
    let aborted = false;
    let proc: ChildProcess;
    try {
      proc = spawn(file, args, { cwd: opts.cwd, env: commandEnv(), detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e: any) {
      resolve({ output: `Komut başlatılamadı: ${e.message}`, exitCode: -1, timedOut: false, aborted: false });
      return;
    }
    const onData = (d: Buffer) => {
      const s = d.toString('utf8');
      output += s;
      if (output.length > 2_000_000) output = output.slice(-1_000_000);
      opts.onData?.(s);
    };
    proc.stdout?.on('data', onData);
    proc.stderr?.on('data', onData);
    const timer = setTimeout(() => { timedOut = true; killTree(proc); }, opts.timeoutMs);
    const onAbort = () => { aborted = true; killTree(proc); };
    opts.signal?.addEventListener('abort', onAbort);
    proc.on('error', (e) => { output += `\n[hata] ${e.message}`; });
    proc.on('close', (code) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      resolve({ output, exitCode: code, timedOut, aborted });
    });
  });
}

// ---- Safety classification ----

const DANGEROUS: RegExp[] = [
  /\bsudo\b/, /(^|[;&|]\s*)su(\s|$)/,
  /\brm\s+(-\S+\s+)*-[a-zA-Z]*[rR][a-zA-Z]*\s+(-\S+\s+)*(\/|~\/?|\$HOME\/?|\.\.\/?|\/\*|\.|\*|\.\/\*?)(\s|$)/,
  /\brm\s+(-\S+\s+)*-[a-zA-Z]*[rR][a-zA-Z]*\s+(-\S+\s+)*\/(Users|System|Library|Applications|bin|usr|etc|var|opt|private)\b/, /\bmkfs\b/, /\bdd\s+if=/, /\b(shutdown|reboot|halt)\b/,
  /\bdiskutil\s+(erase|partition|zero)/i, /:\(\)\s*\{.*\};\s*:/, /\bchmod\s+-R\s+777\s+\//, /\bchown\s+-R\s+\S+\s+\//,
  /(curl|wget)[^|]*\|\s*(sudo\s+)?(ba|z)?sh\b/, /\bgit\s+push\b.*(--force|-f)\b/, /\bgit\s+reset\s+--hard\b/,
  /\bgit\s+clean\s+-[a-zA-Z]*f/, /\blaunchctl\b/, /\bcsrutil\b/, /\bnvram\b/, /\bkillall\b/, /\bosascript\b/,
  />\s*\/dev\/(disk|rdisk)/, /\bsecurity\s+(delete|dump|find)-/,
];

const SAFE_SEGMENT = /^(ls|pwd|cat|head|tail|wc|echo|which|whoami|date|tree|file|stat|du|df|uname|env|printenv|sort|uniq|grep|rg|egrep|fgrep|cut|basename|dirname|realpath|true|sw_vers|node\s+(-v|--version)|npm\s+(-v|--version|ls|list|outdated|view)|pnpm\s+(-v|--version|ls|list)|yarn\s+(-v|--version)|python3?\s+(-V|--version)|pip3?\s+(list|show|--version)|go\s+(version|env)|cargo\s+(--version|-V)|rustc\s+(--version|-V)|swift\s+--version|xcodebuild\s+-version|git\s+(status|diff|log|show|branch|rev-parse|remote|ls-files|blame|describe|tag\s*$|config\s+--get))(\s|$)/;

export function isDangerousCommand(cmd: string): boolean {
  return DANGEROUS.some((r) => r.test(cmd));
}

export function isSafeCommand(cmd: string): boolean {
  const c = cmd.trim();
  if (!c || /[;&><`]|\$\(/.test(c)) return false;
  if (/\bfind\b.*\s-(delete|exec|execdir|ok)\b/.test(c)) return false;
  const segs = c.split('|').map((s) => s.trim());
  return segs.every((s) => SAFE_SEGMENT.test(s) || /^find\s/.test(s));
}

export const runCommandTool: ToolDef = {
  name: 'run_command',
  kind: 'exec',
  description:
    'Run a shell command in the project folder (zsh/bash, non-interactive, no stdin). Returns combined stdout/stderr and exit code. Use for builds, tests, installing packages, git, scaffolding (always pass non-interactive flags like --yes). For long-running servers (npm run dev, etc.) set background=true and check later with process_status.',
  parameters: {
    type: 'object',
    properties: {
      command: { type: 'string', description: 'The shell command to run' },
      timeout_sec: { type: 'integer', description: 'Timeout in seconds (default from settings, max 1800)' },
      background: { type: 'boolean', description: 'Run in background (for dev servers / watchers). Returns a process id.' },
    },
    required: ['command'],
  },
  label: (a) => String(a.command ?? ''),
  async execute(args, ctx) {
    const command = String(args.command ?? '').trim();
    if (!command) return { output: 'Hata: command gerekli.', isError: true };
    const sandbox = !!ctx.settings.sandboxCommands;
    if (args.background) {
      const bp = ctx.processes.start(command, ctx.workspace, sandbox);
      await new Promise((r) => setTimeout(r, 4000));
      const out = truncateMiddle(bp.output, 6000);
      bp.readOffset = bp.output.length;
      const status = bp.exitCode === null ? 'çalışıyor' : `çıktı (kod ${bp.exitCode})`;
      return {
        output: `Arka plan süreci başlatıldı: id=${bp.id} (${status}).\nİlk çıktı:\n${out || '(henüz çıktı yok)'}\n\nDurum/çıktı için process_status kullan.`,
        summary: `arka plan ${bp.id} · ${status}`,
        isError: bp.exitCode !== null && bp.exitCode !== 0,
      };
    }
    const timeoutSec = Math.max(5, Math.min(1800, Number(args.timeout_sec) || ctx.settings.commandTimeoutSec || 180));
    const r = await runCommand(command, {
      cwd: ctx.workspace, timeoutMs: timeoutSec * 1000, sandbox, signal: ctx.signal, onData: ctx.onProgress,
    });
    let out = truncateMiddle(r.output.trim(), MAX_OUTPUT_CHARS);
    if (r.timedOut) out += `\n[${timeoutSec} sn zaman aşımı: süreç durduruldu. Uzun süren işler için background=true kullan.]`;
    if (r.aborted) out += '\n[kullanıcı tarafından durduruldu]';
    const code = r.exitCode;
    return {
      output: `${out || '(çıktı yok)'}\n[çıkış kodu: ${code}]`,
      summary: r.timedOut ? 'zaman aşımı' : `çıkış ${code}`,
      isError: code !== 0,
    };
  },
};

export const processStatusTool: ToolDef = {
  name: 'process_status',
  kind: 'exec',
  description: 'Get new output and status of a background process started with run_command(background=true). Set kill=true to stop it.',
  parameters: {
    type: 'object',
    properties: {
      id: { type: 'string', description: 'Process id, e.g. "p1". Omit to list all processes.' },
      kill: { type: 'boolean', description: 'Stop the process' },
    },
  },
  label: (a) => (a.id ? `${a.id}${a.kill ? ' (durdur)' : ''}` : 'liste'),
  async execute(args, ctx) {
    if (!args.id) {
      const list = ctx.processes.list();
      if (!list.length) return { output: 'Arka plan süreci yok.' };
      return { output: list.map((p) => `${p.id}: ${p.command} — ${p.exitCode === null ? 'çalışıyor' : `bitti (kod ${p.exitCode})`}`).join('\n') };
    }
    const p = ctx.processes.get(String(args.id));
    if (!p) return { output: `Hata: süreç bulunamadı: ${args.id}`, isError: true };
    if (args.kill) {
      ctx.processes.kill(p.id);
      await new Promise((r) => setTimeout(r, 500));
      return { output: `Süreç ${p.id} durduruldu.`, summary: 'durduruldu' };
    }
    const fresh = p.output.slice(p.readOffset);
    p.readOffset = p.output.length;
    const status = p.exitCode === null ? 'çalışıyor' : `bitti (kod ${p.exitCode})`;
    return { output: `Durum: ${status}\nYeni çıktı:\n${truncateMiddle(fresh, 8000) || '(yeni çıktı yok)'}`, summary: status };
  },
};
