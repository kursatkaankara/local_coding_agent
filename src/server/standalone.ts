// Web mode: run the agent server without Electron and use it from a browser.
//   node dist/server.cjs [--port 4317] [--data ~/.local-coding-agent] [--no-open]
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { CoreApp } from '../core/app';
import { startServer } from './server';
import { loadShellEnv } from '../core/shellenv';

declare const __APP_VERSION__: string;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  await loadShellEnv();
  const dataDir = arg('--data') ?? process.env.LCA_DATA_DIR ?? path.join(os.homedir(), '.local-coding-agent');
  const app = new CoreApp(dataDir, typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : 'dev');
  app.init();
  const staticDir = arg('--static') ?? path.join(__dirname, 'renderer');
  const port = Number(arg('--port') ?? process.env.PORT ?? 4317);
  const srv = await startServer(app, { staticDir, port, token: process.env.LCA_TOKEN });
  console.log(`Local Coding Agent (web modu) çalışıyor:\n  ${srv.url}\nVeri klasörü: ${dataDir}`);
  if (!process.argv.includes('--no-open')) {
    const opener = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open';
    try { spawn(opener, [srv.url], { stdio: 'ignore', detached: true }).unref(); } catch { /* ignore */ }
  }
  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    app.shutdown();
    const freed = await app.releaseModels(4000);
    if (freed.length) console.log(`Bellekten çıkarıldı: ${freed.join(', ')}`);
    await srv.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((e) => { console.error(e); process.exit(1); });
