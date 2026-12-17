import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { WebSocketServer, type WebSocket } from 'ws';
import type { CoreApp } from '../core/app';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.woff2': 'font/woff2',
};

export interface ServerHandle {
  port: number;
  token: string;
  url: string;
  close(): Promise<void>;
}

type Handler = (params: any) => Promise<any> | any;

export function rpcHandlers(app: CoreApp): Record<string, Handler> {
  return {
    bootstrap: () => app.bootstrap(),
    saveSettings: (p) => app.saveSettings(p.settings),
    ping: (p) => app.ping(p?.override),
    loadedModels: () => app.loadedModels(),
    unloadModels: (p) => app.unloadModels(p?.models),
    listModels: (p) => app.listModels(p?.override),
    modelInfo: (p) => app.modelInfo(p.model),
    pullModel: (p) => app.pullModel(p.model),
    cancelPull: (p) => app.cancelPull(p.model),
    deleteModel: (p) => app.deleteModel(p.model),
    openWorkspace: (p) => app.openWorkspace(p.path),
    createFolder: (p) => app.createFolder(p.parent, p.name),
    browse: (p) => app.browse(p?.path),
    listFiles: (p) => app.listFiles(p.workspace, p.rel),
    readFile: (p) => app.readFile(p.workspace, p.rel),
    listSessions: (p) => app.listSessions(p?.workspace),
    createSession: (p) => app.createSession(p.workspace),
    getSession: (p) => app.getSession(p.id),
    deleteSession: (p) => app.deleteSession(p.id),
    renameSession: (p) => app.renameSession(p.id, p.title),
    send: (p) => app.send(p.id, p.text, p.mode, p.permissionMode),
    stop: (p) => app.stop(p.id),
    approve: (p) => app.approve(p.id, p.decision),
    revert: (p) => app.revert(p.id, p.turnId),
    changes: (p) => app.changes(p.id),
    processes: (p) => app.processes(p.id),
    killProcess: (p) => app.killProcess(p.id, p.pid),
  };
}

export function startServer(app: CoreApp, opts: { staticDir: string; port?: number; host?: string; token?: string }): Promise<ServerHandle> {
  const token = opts.token ?? crypto.randomBytes(18).toString('hex');
  const host = opts.host ?? '127.0.0.1';
  const handlers = rpcHandlers(app);
  const staticRoot = path.resolve(opts.staticDir);

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    const file = path.resolve(staticRoot, '.' + p);
    if (!file.startsWith(staticRoot)) { res.writeHead(403).end(); return; }
    fs.readFile(file, (err, data) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain' }).end('not found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream',
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(data);
    });
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 50 * 1024 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const origin = req.headers.origin ?? '';
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const okOrigin = !origin || origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`;
    if (url.pathname !== '/ws' || url.searchParams.get('token') !== token || !okOrigin) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  const clients = new Set<WebSocket>();
  const off = app.on((ev) => {
    const msg = JSON.stringify({ event: ev });
    for (const c of clients) if (c.readyState === c.OPEN) c.send(msg);
  });

  wss.on('connection', (ws) => {
    clients.add(ws);
    ws.on('close', () => clients.delete(ws));
    ws.on('message', async (raw) => {
      let msg: any;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      const { id, method, params } = msg ?? {};
      const h = handlers[method];
      if (!h) { ws.send(JSON.stringify({ id, error: `unknown method ${method}` })); return; }
      try {
        const result = await h(params ?? {});
        ws.send(JSON.stringify({ id, result: result ?? null }));
      } catch (e: any) {
        ws.send(JSON.stringify({ id, error: String(e?.message ?? e) }));
      }
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? 0, host, () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve({
        port,
        token,
        url: `http://${host}:${port}/?token=${token}`,
        close: () => new Promise<void>((r) => {
          off();
          for (const c of clients) c.terminate();
          wss.close();
          server.close(() => r());
        }),
      });
    });
  });
}
