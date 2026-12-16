import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
export const core = require('../dist/test-core.cjs');

export function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export async function makeApp(mockUrl, settings = {}) {
  const dataDir = tmpDir('lca-data-');
  const workspace = tmpDir('lca-ws-');
  const app = new core.CoreApp(dataDir, 'test');
  app.init();
  await app.saveSettings({ baseUrl: mockUrl, model: 'mock', setupDone: true, maxParallelAgents: 3, ...settings });
  const events = [];
  app.on((ev) => events.push(ev));
  return { app, dataDir, workspace, events };
}

export function waitFor(app, pred, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => { off(); reject(new Error('waitFor timeout')); }, timeoutMs);
    const off = app.on((ev) => {
      if (pred(ev)) { clearTimeout(t); off(); resolve(ev); }
    });
  });
}

export async function runTurn(app, sessionId, text, mode = 'agent', permissionMode = 'yolo', onEvent) {
  let off = () => {};
  if (onEvent) off = app.on(onEvent);
  const done = waitFor(app, (ev) => ev.type === 'session.status' && ev.sessionId === sessionId && ev.running === false, 30000);
  await app.send(sessionId, text, mode, permissionMode);
  await done;
  off();
  return app.getSession(sessionId);
}

export function itemsOfType(session, type) {
  return session.items.filter((i) => i.type === type);
}
