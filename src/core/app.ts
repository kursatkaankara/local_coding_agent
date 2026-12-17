import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {
  AgentMode, ApprovalDecision, ApprovalRequest, CoreEvent, PermissionMode, SessionData, SessionMeta, Settings,
} from './types';
import { DEFAULT_SETTINGS } from './types';
import { createProvider, type LLMProvider } from './llm';
import type { ModelCaps } from './agent';
import type { ApprovalAsk } from './tools';
import { Mutex, walk, isProbablyBinary } from './tools/util';
import { SessionRuntime, type SessionHost } from './session';
import { Semaphore, uid } from './util';
import { MODEL_CATALOG, recommend, totalRamGB } from './models';

interface AppState {
  recentWorkspaces: string[];
  lastWorkspace: string;
}

export class CoreApp implements SessionHost {
  settings: Settings = { ...DEFAULT_SETTINGS };
  provider!: LLMProvider;
  semaphore = new Semaphore(2);
  fileMutex = new Mutex();
  private state: AppState = { recentWorkspaces: [], lastWorkspace: '' };
  private index: SessionMeta[] = [];
  private runtimes = new Map<string, SessionRuntime>();
  private approvals = new Map<string, { req: ApprovalRequest; resolve: (d: ApprovalDecision) => void }>();
  private listeners = new Set<(ev: CoreEvent) => void>();
  private capsCache = new Map<string, ModelCaps>();
  private noNativeTools = new Set<string>();
  private pulls = new Map<string, AbortController>();
  /** Models this app has sent requests to (so they can be unloaded on quit). */
  private usedModels = new Map<string, { provider: LLMProvider; model: string }>();

  constructor(public dataDir: string, public version = '0.0.0') {}

  // ----------------------------------------------------------------- persistence
  private file(name: string) { return path.join(this.dataDir, name); }
  private sessionsDir() { return path.join(this.dataDir, 'sessions'); }

  init() {
    fs.mkdirSync(this.sessionsDir(), { recursive: true });
    try {
      const raw = JSON.parse(fs.readFileSync(this.file('settings.json'), 'utf8'));
      // v1.0.0 stored the old default (30m) for every user; move them to the new, lighter default.
      if (raw.unloadOnQuit === undefined && raw.keepAlive === '30m') raw.keepAlive = DEFAULT_SETTINGS.keepAlive;
      this.settings = { ...DEFAULT_SETTINGS, ...raw };
    } catch { /* defaults */ }
    try { this.state = { ...this.state, ...JSON.parse(fs.readFileSync(this.file('state.json'), 'utf8')) }; } catch { /* empty */ }
    try { this.index = JSON.parse(fs.readFileSync(path.join(this.sessionsDir(), 'index.json'), 'utf8')); } catch { this.index = []; }
    this.applySettings();
  }

  private writeJson(file: string, data: unknown) {
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, file);
  }

  private applySettings() {
    this.provider = this.tracked(createProvider(this.settings));
    this.semaphore.limit = Math.max(1, Math.min(8, this.settings.maxParallelAgents || 1));
  }

  /** Wraps a provider so that every model it is asked to run is remembered for unloading. */
  private tracked(p: LLMProvider): LLMProvider {
    const chat = p.chat.bind(p);
    const key = `${p.kind}|${this.settings.baseUrl}`;
    p.chat = (req, handlers) => {
      if (req.model) this.usedModels.set(`${key}|${req.model}`, { provider: p, model: req.model });
      return chat(req, handlers);
    };
    return p;
  }

  saveSession(data: SessionData) {
    try {
      this.writeJson(path.join(this.sessionsDir(), `${data.id}.json`), data);
      const meta = { id: data.id, title: data.title, workspace: data.workspace, createdAt: data.createdAt, updatedAt: data.updatedAt };
      const i = this.index.findIndex((m) => m.id === data.id);
      if (i >= 0) this.index[i] = meta; else this.index.unshift(meta);
      this.writeJson(path.join(this.sessionsDir(), 'index.json'), this.index);
    } catch (e) {
      console.error('saveSession failed', e);
    }
  }

  // ----------------------------------------------------------------- events
  on(listener: (ev: CoreEvent) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  emit(ev: CoreEvent) {
    for (const l of this.listeners) {
      try { l(ev); } catch (e) { console.error(e); }
    }
  }

  // ----------------------------------------------------------------- approvals
  requestApproval(sessionId: string, agentId: string | null, itemId: string, ask: ApprovalAsk): Promise<ApprovalDecision> {
    const req: ApprovalRequest = { id: uid(), sessionId, agentId, itemId, ...ask };
    return new Promise((resolve) => {
      this.approvals.set(req.id, { req, resolve });
      this.emit({ type: 'approval.request', request: req });
    });
  }

  cancelApprovals(sessionId: string) {
    for (const [id, a] of this.approvals) {
      if (a.req.sessionId === sessionId) {
        this.approvals.delete(id);
        a.resolve({ allow: false, feedback: 'stopped' });
        this.emit({ type: 'approval.resolved', id });
      }
    }
  }

  // ----------------------------------------------------------------- models
  async modelCaps(model: string): Promise<ModelCaps> {
    const key = `${this.settings.provider}|${this.settings.baseUrl}|${model}`;
    const cached = this.capsCache.get(key);
    if (cached) return { ...cached, tools: cached.tools && !this.noNativeTools.has(model) };
    let caps: ModelCaps = { tools: true, thinking: false };
    try {
      const d = await this.provider.modelDetails(model);
      caps = { tools: d.capabilities.includes('tools'), thinking: d.capabilities.includes('thinking'), contextLength: d.contextLength };
      if (this.settings.provider !== 'ollama') caps.tools = true;
    } catch { /* assume defaults */ }
    this.capsCache.set(key, caps);
    return { ...caps, tools: caps.tools && !this.noNativeTools.has(model) };
  }

  markNoNativeTools(model: string) { this.noNativeTools.add(model); }

  // ----------------------------------------------------------------- runtime
  private async runtime(id: string): Promise<SessionRuntime> {
    let rt = this.runtimes.get(id);
    if (rt) return rt;
    const raw = await fsp.readFile(path.join(this.sessionsDir(), `${id}.json`), 'utf8').catch(() => null);
    if (!raw) throw new Error('Oturum bulunamadı');
    const data: SessionData = JSON.parse(raw);
    // agents that were running when the app quit
    for (const a of Object.values(data.agents ?? {})) if (a.status === 'running' || a.status === 'queued') a.status = 'stopped';
    data.items ??= []; data.agents ??= {}; data.todos ??= []; data.checkpoints ??= []; data.rootMessages ??= [];
    for (const it of data.items) if (it.type === 'tool' && (it.status === 'running' || it.status === 'approval')) it.status = 'error';
    rt = new SessionRuntime(this, data);
    this.runtimes.set(id, rt);
    return rt;
  }

  // ================================================================= RPC API
  async bootstrap() {
    const pending = [...this.approvals.values()].map((a) => a.req);
    return {
      version: this.version,
      settings: this.settings,
      state: this.state,
      sessions: this.index,
      platform: process.platform,
      arch: os.arch(),
      home: os.homedir(),
      ramGB: totalRamGB(),
      recommendation: recommend(),
      catalog: MODEL_CATALOG,
      pendingApprovals: pending,
      running: [...this.runtimes.values()].filter((r) => r.running).map((r) => r.sessionId),
    };
  }

  async saveSettings(patch: Partial<Settings>) {
    const prev = this.settings;
    this.settings = { ...this.settings, ...patch };
    if (prev.provider !== this.settings.provider || prev.baseUrl !== this.settings.baseUrl) {
      this.capsCache.clear();
      this.noNativeTools.clear();
    }
    this.writeJson(this.file('settings.json'), this.settings);
    this.applySettings();
    this.emit({ type: 'settings', settings: this.settings });
    return this.settings;
  }

  async ping(override?: Partial<Settings>) {
    const p = override ? createProvider({ ...this.settings, ...override }) : this.provider;
    return p.ping();
  }

  async listModels(override?: Partial<Settings>) {
    const p = override ? createProvider({ ...this.settings, ...override }) : this.provider;
    return p.listModels();
  }

  async modelInfo(model: string) {
    const caps = await this.modelCaps(model);
    return caps;
  }

  async pullModel(model: string) {
    if (!this.provider.pull) throw new Error('Bu sağlayıcı model indirmeyi desteklemiyor (LM Studio içinden indir).');
    if (this.pulls.has(model)) return { started: false };
    const ctrl = new AbortController();
    this.pulls.set(model, ctrl);
    (async () => {
      try {
        let last = 0;
        await this.provider.pull!(model, (p) => {
          const now = Date.now();
          if (now - last > 250 || p.status === 'success') {
            last = now;
            this.emit({ type: 'pull.progress', model, status: p.status, completed: p.completed, total: p.total });
          }
        }, ctrl.signal);
        this.emit({ type: 'pull.progress', model, status: 'success', done: true });
      } catch (e: any) {
        this.emit({ type: 'pull.progress', model, status: 'error', done: true, error: ctrl.signal.aborted ? 'İptal edildi' : String(e?.message ?? e) });
      } finally {
        this.pulls.delete(model);
      }
    })();
    return { started: true };
  }

  cancelPull(model: string) {
    this.pulls.get(model)?.abort();
    return true;
  }

  async deleteModel(model: string) {
    await this.provider.deleteModel?.(model);
    return true;
  }

  // ----------------------------------------------------------------- workspace & files
  async openWorkspace(dir: string) {
    const abs = path.resolve(dir.replace(/^~(?=$|\/)/, os.homedir()));
    const st = await fsp.stat(abs).catch(() => null);
    if (!st || !st.isDirectory()) throw new Error(`Klasör bulunamadı: ${abs}`);
    this.state.lastWorkspace = abs;
    this.state.recentWorkspaces = [abs, ...this.state.recentWorkspaces.filter((w) => w !== abs)].slice(0, 12);
    this.writeJson(this.file('state.json'), this.state);
    return { path: abs, name: path.basename(abs), state: this.state };
  }

  async createFolder(parent: string, name: string) {
    const abs = path.join(path.resolve(parent.replace(/^~(?=$|\/)/, os.homedir())), name.replace(/[/\\]/g, '-'));
    await fsp.mkdir(abs, { recursive: true });
    return { path: abs };
  }

  /** Folder browser for the "open project" dialog (absolute paths, directories only). */
  async browse(dir?: string) {
    const abs = path.resolve((dir || os.homedir()).replace(/^~(?=$|\/)/, os.homedir()));
    const list = await fsp.readdir(abs, { withFileTypes: true }).catch(() => []);
    const dirs = list.filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => d.name).sort((a, b) => a.localeCompare(b));
    return { path: abs, parent: path.dirname(abs), dirs };
  }

  /** File tree listing inside a workspace (one level). */
  async listFiles(workspace: string, rel = '') {
    const root = path.resolve(workspace);
    const abs = path.resolve(root, rel);
    if (!abs.startsWith(root)) throw new Error('Geçersiz yol');
    const { entries } = await walk(root, abs, { maxDepth: 1, maxEntries: 2000 });
    return entries
      .map((e) => ({ name: path.basename(e.abs), rel: e.rel, isDir: e.isDir, size: e.size }))
      .sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1));
  }

  async readFile(workspace: string, rel: string) {
    const root = path.resolve(workspace);
    const abs = path.resolve(root, rel);
    if (!abs.startsWith(root)) throw new Error('Geçersiz yol');
    const st = await fsp.stat(abs);
    if (st.size > 2_000_000) return { content: null, size: st.size, binary: false, tooLarge: true };
    const buf = await fsp.readFile(abs);
    if (isProbablyBinary(buf)) return { content: null, size: st.size, binary: true };
    return { content: buf.toString('utf8'), size: st.size, binary: false };
  }

  // ----------------------------------------------------------------- sessions
  listSessions(workspace?: string) {
    const list = workspace ? this.index.filter((s) => s.workspace === workspace) : this.index;
    return [...list].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async createSession(workspace: string) {
    const now = Date.now();
    const data: SessionData = {
      id: uid() + uid(), title: 'Yeni sohbet', workspace, createdAt: now, updatedAt: now,
      rootMessages: [], items: [], agents: {}, todos: [], checkpoints: [],
    };
    const rt = new SessionRuntime(this, data);
    this.runtimes.set(data.id, rt);
    this.saveSession(data);
    return data;
  }

  async getSession(id: string) {
    const rt = await this.runtime(id);
    return { ...rt.data, running: rt.running, phase: rt.phase };
  }

  async deleteSession(id: string) {
    const rt = this.runtimes.get(id);
    rt?.dispose();
    this.runtimes.delete(id);
    await fsp.rm(path.join(this.sessionsDir(), `${id}.json`), { force: true });
    this.index = this.index.filter((m) => m.id !== id);
    this.writeJson(path.join(this.sessionsDir(), 'index.json'), this.index);
    return true;
  }

  async renameSession(id: string, title: string) {
    const rt = await this.runtime(id);
    rt.data.title = title.slice(0, 120);
    rt.saveNow();
    this.emit({ type: 'session.meta', meta: rt.meta() });
    return true;
  }

  async send(id: string, text: string, mode: AgentMode, permissionMode?: PermissionMode) {
    const rt = await this.runtime(id);
    if (rt.running) throw new Error('Bu oturum zaten çalışıyor.');
    // fire and forget; progress is streamed via events
    rt.send(text, mode, permissionMode ?? this.settings.permissionMode).catch((e) => console.error(e));
    return true;
  }

  async stop(id: string) {
    const rt = this.runtimes.get(id);
    rt?.stop();
    return true;
  }

  approve(approvalId: string, decision: ApprovalDecision) {
    const a = this.approvals.get(approvalId);
    if (!a) return false;
    this.approvals.delete(approvalId);
    a.resolve(decision);
    this.emit({ type: 'approval.resolved', id: approvalId });
    return true;
  }

  async revert(id: string, turnId: string) {
    const rt = await this.runtime(id);
    return rt.revertTurn(turnId);
  }

  async changes(id: string) {
    const rt = await this.runtime(id);
    return rt.getChanges();
  }

  async processes(id: string) {
    const rt = await this.runtime(id);
    return rt.processes.list().map((p) => ({ id: p.id, command: p.command, exitCode: p.exitCode, startedAt: p.startedAt, tail: p.output.slice(-4000) }));
  }

  async killProcess(id: string, pid: string) {
    const rt = await this.runtime(id);
    return rt.processes.kill(pid);
  }

  isBusy() {
    return [...this.runtimes.values()].some((r) => r.running);
  }

  /** Models loaded in the LLM server's memory right now (Ollama only). */
  async loadedModels() {
    if (!this.provider.loadedModels) return { supported: false, models: [] };
    try {
      return { supported: true, models: await this.provider.loadedModels() };
    } catch {
      return { supported: true, models: [] };
    }
  }

  /** Removes models from memory now: the given names, or everything currently loaded. */
  async unloadModels(names?: string[]) {
    if (!this.provider.unload) return { unloaded: [] as string[] };
    const targets = names?.length ? names : (await this.provider.loadedModels?.().catch(() => []) ?? []).map((m) => m.name);
    const unloaded: string[] = [];
    for (const m of targets) {
      try { await this.provider.unload(m); unloaded.push(m); } catch { /* ignore */ }
    }
    return { unloaded };
  }

  /**
   * On quit: unload the models this app used (only those still loaded), within timeoutMs.
   * Models loaded by other programs are left alone.
   */
  async releaseModels(timeoutMs = 4000): Promise<string[]> {
    if (!this.settings.unloadOnQuit || !this.usedModels.size) return [];
    const work = (async () => {
      const done: string[] = [];
      for (const { provider, model } of this.usedModels.values()) {
        if (!provider.unload) continue;
        let loaded = true;
        if (provider.loadedModels) {
          try { loaded = (await provider.loadedModels()).some((m) => m.name === model); } catch { /* try anyway */ }
        }
        if (!loaded) continue;
        try { await provider.unload(model); done.push(model); } catch { /* ignore */ }
      }
      this.usedModels.clear();
      return done;
    })();
    return Promise.race([work, new Promise<string[]>((r) => setTimeout(() => r([]), timeoutMs))]);
  }

  shutdown() {
    for (const rt of this.runtimes.values()) {
      rt.dispose();
      rt.saveNow();
    }
    for (const c of this.pulls.values()) c.abort();
  }
}
