import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  AgentInfo, AgentMode, ApprovalDecision, ChatMessage, Checkpoint, CoreEvent, PermissionMode, SessionData,
  Settings, Todo, UIItem, ToolItemDiff,
} from './types';
import type { LLMProvider } from './llm/provider';
import { AgentRunner, AbortError, type ModelCaps } from './agent';
import { toolsForRole, type TeamRuntime } from './team';
import { systemPrompt, INIT_PROMPT, ULTRA_PLAN_REMINDER } from './prompts';
import { ALL_TOOLS, type ApprovalAsk } from './tools';
import { ProcessManager } from './tools/shell';
import { makeDiff, readTextFile, relPath, Mutex } from './tools/util';
import { uid, Semaphore } from './util';

export interface SessionHost {
  settings: Settings;
  provider: LLMProvider;
  semaphore: Semaphore;
  fileMutex: Mutex;
  emit(ev: CoreEvent): void;
  requestApproval(sessionId: string, agentId: string | null, itemId: string, ask: ApprovalAsk): Promise<ApprovalDecision>;
  cancelApprovals(sessionId: string): void;
  modelCaps(model: string): Promise<ModelCaps>;
  markNoNativeTools(model: string): void;
  saveSession(data: SessionData): void;
}

/** Ensure every assistant tool call has a matching tool result (e.g. after an interruption). */
export function repairMessages(messages: ChatMessage[]) {
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role !== 'assistant' || !m.tool_calls?.length) continue;
    const ids = new Set<string>();
    let j = i + 1;
    while (j < messages.length && messages[j].role === 'tool') { ids.add(messages[j].tool_call_id ?? ''); j++; }
    const missing = m.tool_calls.filter((tc) => !ids.has(tc.id));
    if (missing.length) {
      messages.splice(j, 0, ...missing.map((tc) => ({ role: 'tool' as const, content: 'Interrupted by the user before this tool finished.', tool_call_id: tc.id, name: tc.name })));
    }
  }
}

export class SessionRuntime implements TeamRuntime {
  data: SessionData;
  processes = new ProcessManager();
  alwaysAllowed = new Set<string>();
  running = false;
  phase = '';
  userRequest = '';
  permissionMode: PermissionMode = 'auto-edit';
  private abort = new AbortController();
  private checkpoint: Checkpoint | null = null;
  private itemIndex = new Map<string, UIItem>();
  private pendingAppends = new Map<string, { agentId: string | null; itemId: string; text: string; thinking: string }>();
  private flushTimer: NodeJS.Timeout | null = null;
  private pendingNote = '';

  constructor(private host: SessionHost, data: SessionData) {
    this.data = data;
    for (const it of data.items) this.itemIndex.set(it.id, it);
    for (const a of Object.values(data.agents)) for (const it of a.items) this.itemIndex.set(it.id, it);
  }

  get workspace() { return this.data.workspace; }
  get sessionId() { return this.data.id; }
  get settings() { return this.host.settings; }
  get provider() { return this.host.provider; }
  get semaphore() { return this.host.semaphore; }
  get signal() { return this.abort.signal; }

  // ------------------------------------------------------------ UI events
  private emit(ev: CoreEvent) { this.host.emit(ev); }

  addItem(agentId: string | null, item: UIItem) {
    this.flushAppends();
    const list = agentId ? this.data.agents[agentId]?.items : this.data.items;
    if (!list) return;
    list.push(item);
    this.itemIndex.set(item.id, item);
    this.emit({ type: 'item.add', sessionId: this.sessionId, agentId, item });
    if (agentId && item.type === 'tool') {
      const t = ALL_TOOLS[item.name];
      let label = item.name;
      try { label = `${item.name} ${t ? t.label(item.args) : ''}`.trim(); } catch { /* ignore */ }
      this.updateAgent(agentId, { activity: label.slice(0, 120) });
    }
    this.scheduleSave();
  }

  updateItem(agentId: string | null, itemId: string, patch: Partial<UIItem>, append?: { text?: string; thinking?: string }) {
    const item = this.itemIndex.get(itemId) as any;
    if (!item) return;
    if (append?.text || append?.thinking) {
      if (item.type === 'tool') item.result = (item.result ?? '') + (append.text ?? '');
      else {
        if (append.text) item.text = (item.text ?? '') + append.text;
        if (append.thinking) item.thinking = (item.thinking ?? '') + append.thinking;
      }
      const key = `${agentId}|${itemId}`;
      const p = this.pendingAppends.get(key) ?? { agentId, itemId, text: '', thinking: '' };
      p.text += append.text ?? '';
      p.thinking += append.thinking ?? '';
      this.pendingAppends.set(key, p);
      if (!this.flushTimer) this.flushTimer = setTimeout(() => this.flushAppends(), 60);
    }
    if (patch && Object.keys(patch).length) {
      this.flushAppends();
      Object.assign(item, patch);
      this.emit({ type: 'item.update', sessionId: this.sessionId, agentId, itemId, patch });
      this.scheduleSave();
    }
  }

  private flushAppends() {
    if (this.flushTimer) { clearTimeout(this.flushTimer); this.flushTimer = null; }
    for (const p of this.pendingAppends.values()) {
      this.emit({
        type: 'item.update', sessionId: this.sessionId, agentId: p.agentId, itemId: p.itemId, patch: {},
        append: { text: p.text || undefined, thinking: p.thinking || undefined },
      });
    }
    this.pendingAppends.clear();
  }

  addAgent(info: AgentInfo) {
    this.data.agents[info.id] = info;
    this.emit({ type: 'agent.add', sessionId: this.sessionId, agent: info });
    this.scheduleSave();
  }

  updateAgent(id: string, patch: Partial<AgentInfo>) {
    const a = this.data.agents[id];
    if (!a) return;
    Object.assign(a, patch);
    this.emit({ type: 'agent.update', sessionId: this.sessionId, agentId: id, patch });
    this.scheduleSave();
  }

  setPhase(text: string) {
    this.phase = text;
    this.emitStatus();
  }

  private emitStatus() {
    this.emit({ type: 'session.status', sessionId: this.sessionId, running: this.running, phase: this.phase, contextTokens: this.data.contextTokens });
  }

  setTodos(todos: Todo[]) {
    this.data.todos = todos;
    this.emit({ type: 'todos', sessionId: this.sessionId, todos });
    this.scheduleSave();
  }

  reportTokens(agentId: string | null, tokens: number) {
    if (agentId) this.updateAgent(agentId, { tokens });
    else { this.data.contextTokens = tokens; this.emitStatus(); }
  }

  // ------------------------------------------------------------ host passthrough
  requestApproval(agentId: string | null, itemId: string, ask: ApprovalAsk) {
    return this.host.requestApproval(this.sessionId, agentId, itemId, ask);
  }
  modelCaps(model: string) { return this.host.modelCaps(model); }
  markNoNativeTools(model: string) { this.host.markNoNativeTools(model); }
  lockFile(abs: string) { return this.host.fileMutex.lock(abs); }

  async recordOriginal(abs: string) {
    const cp = this.checkpoint;
    if (!cp || abs in cp.files) return;
    cp.files[abs] = await readTextFile(abs);
  }

  turnChangedFiles(): string[] {
    return Object.keys(this.checkpoint?.files ?? {}).map((f) => relPath(this.workspace, f));
  }

  private saveTimer: NodeJS.Timeout | null = null;
  scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => { this.saveTimer = null; this.saveNow(); }, 800);
  }
  saveNow() {
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null; }
    this.data.updatedAt = Date.now();
    this.host.saveSession(this.data);
  }

  // ------------------------------------------------------------ turns
  async send(text: string, mode: AgentMode, permissionMode: PermissionMode) {
    if (this.running) throw new Error('Bu oturum zaten çalışıyor.');
    let content = text.trim();
    if (!content) return;
    let display = content;
    if (content === '/init') { display = '/init'; content = INIT_PROMPT; }

    this.permissionMode = permissionMode;
    this.abort = new AbortController();
    const turnId = uid();
    this.checkpoint = { turnId, files: {} };
    this.data.checkpoints.push(this.checkpoint);
    this.userRequest = content;
    this.addItem(null, { type: 'user', id: uid(), text: display, turnId, mode, ts: Date.now() });
    if (!this.data.title || this.data.title === 'Yeni sohbet') {
      this.data.title = display.replace(/\s+/g, ' ').slice(0, 60);
      this.emit({ type: 'session.meta', meta: this.meta() });
    }
    this.running = true;
    this.phase = mode === 'ultra' ? 'Planlama' : '';
    this.emitStatus();
    const started = Date.now();
    try {
      if (!this.settings.model) throw new Error('Model seçilmedi. Ayarlar → Model bölümünden bir model seç.');
      const role = mode === 'ultra' ? 'planner' : 'main';
      repairMessages(this.data.rootMessages);
      const turnStart = this.data.rootMessages.length;
      this.data.rootMessages.push({ role: 'user', content: this.pendingNote + content });
      this.pendingNote = '';
      if (mode === 'ultra') {
        this.addItem(null, { type: 'phase', id: uid(), phase: 'plan', label: 'Keşif ve planlama', ts: Date.now() });
      }
      const runner = new AgentRunner({
        rt: this,
        agentId: null,
        role,
        model: this.settings.model,
        system: systemPrompt(role, this.workspace),
        tools: toolsForRole(role, this),
        messages: this.data.rootMessages,
        maxSteps: role === 'main' ? Math.max(this.settings.maxSteps, 60) : this.settings.maxSteps,
        signal: this.abort.signal,
        permissionMode,
        // Small models in Ultra mode sometimes "promise" to write files and stop without a plan.
        beforeFinish: role !== 'planner' ? undefined : () => (planned() ? null : ULTRA_PLAN_REMINDER),
      });
      const turnMsgs = () => this.data.rootMessages.slice(turnStart);
      const planned = () => turnMsgs().some((m) => m.tool_calls?.some((c) => c.name === 'submit_plan'));
      let out = await runner.run();
      if (role === 'planner' && !planned() && ((out.reason === 'done' && out.finalEmpty) || out.reason === 'max_steps')) {
        // The planner went silent without a plan (e.g. it kept calling tools it does not have),
        // or used up its steps exploring.
        // Drop the empty replies and nudges, then run the request as a single coder task.
        const msgs = this.data.rootMessages;
        while (msgs.length > turnStart + 1) {
          const m = msgs[msgs.length - 1];
          const emptyReply = m.role === 'assistant' && !m.content?.trim() && !m.tool_calls?.length;
          const nudge = m.role === 'user' && (m.content === ULTRA_PLAN_REMINDER || m.content.startsWith('Continue:') || m.content.startsWith('Your last reply was empty'));
          if (!emptyReply && !nudge) break;
          msgs.pop();
        }
        this.addItem(null, { type: 'notice', id: uid(), text: 'Model bir plan üretemedi; istek tek bir kodlayıcı görevi olarak yürütülüyor.', ts: Date.now() });
        await runner.injectCall('submit_plan', {
          summary: 'İstek tek bir görev olarak yürütülüyor.',
          tasks: [{ id: 't1', title: display.replace(/\s+/g, ' ').slice(0, 60), agent: 'coder', instructions: `Implement this request completely:\n\n${content}` }],
        });
        out = await runner.run();
      }
      const turnHasOutput = turnMsgs().some((m) => m.role === 'tool' || (m.role === 'assistant' && m.content?.trim()));
      if (out.reason === 'done' && !turnHasOutput) {
        this.addItem(null, { type: 'notice', id: uid(), text: 'Model boş yanıt döndü. Tekrar dene; sürerse Ayarlar\'dan daha büyük bir model seç veya Ajan → Araç çağırma ayarını değiştir.', ts: Date.now() });
      }
      if (out.reason === 'max_steps') {
        this.addItem(null, { type: 'notice', id: uid(), text: 'Adım sınırına ulaşıldı. Devam etmesi için "devam et" yazabilirsin.', ts: Date.now() });
      }
    } catch (e: any) {
      if (e instanceof AbortError || this.abort.signal.aborted) {
        this.addItem(null, { type: 'notice', id: uid(), text: 'Durduruldu.', ts: Date.now() });
      } else {
        this.addItem(null, { type: 'error', id: uid(), text: String(e?.message ?? e), ts: Date.now() });
      }
    } finally {
      repairMessages(this.data.rootMessages);
      // stop sub-agents that might still be queued
      for (const a of Object.values(this.data.agents)) {
        if (a.status === 'queued' || a.status === 'running') this.updateAgent(a.id, { status: 'stopped', endedAt: Date.now() });
      }
      this.running = false;
      this.phase = '';
      const changed = this.turnChangedFiles();
      this.addItem(null, { type: 'turn-end', id: uid(), turnId, changedFiles: changed, durationMs: Date.now() - started, ts: Date.now() });
      this.checkpoint = null;
      this.emitStatus();
      this.saveNow();
    }
  }

  stop() {
    if (!this.running) return;
    this.abort.abort();
    this.host.cancelApprovals(this.sessionId);
  }

  async revertTurn(turnId: string): Promise<{ ok: boolean; error?: string; files?: string[] }> {
    const idx = this.data.checkpoints.findIndex((c) => c.turnId === turnId);
    const cp = this.data.checkpoints[idx];
    if (!cp) return { ok: false, error: 'Bu tur için kayıt bulunamadı.' };
    if (cp.reverted) return { ok: false, error: 'Zaten geri alındı.' };
    if (this.running) return { ok: false, error: 'Ajan çalışırken geri alınamaz.' };
    const later = this.data.checkpoints.slice(idx + 1).filter((c) => !c.reverted);
    const conflict = Object.keys(cp.files).filter((f) => later.some((c) => f in c.files));
    if (conflict.length) {
      return { ok: false, error: `Sonraki turlar da bu dosyaları değiştirdi (${conflict.map((f) => relPath(this.workspace, f)).join(', ')}). Önce sonraki turları geri al.` };
    }
    const restored: string[] = [];
    for (const [abs, original] of Object.entries(cp.files)) {
      try {
        if (original === null) await fs.rm(abs, { force: true });
        else { await fs.mkdir(path.dirname(abs), { recursive: true }); await fs.writeFile(abs, original, 'utf8'); }
        restored.push(relPath(this.workspace, abs));
      } catch { /* ignore */ }
    }
    cp.reverted = true;
    const endItem = this.data.items.find((i) => i.type === 'turn-end' && i.turnId === turnId);
    if (endItem) this.updateItem(null, endItem.id, { reverted: true } as any);
    this.pendingNote = `[Note: the user reverted (undid) the file changes of an earlier turn: ${restored.join(', ')}. Those files are back to their previous state.]\n\n`;
    this.saveNow();
    return { ok: true, files: restored };
  }

  async getChanges(): Promise<ToolItemDiff[]> {
    const originals = new Map<string, string | null>();
    for (const cp of this.data.checkpoints) {
      if (cp.reverted) continue;
      for (const [abs, orig] of Object.entries(cp.files)) if (!originals.has(abs)) originals.set(abs, orig);
    }
    const diffs: ToolItemDiff[] = [];
    for (const [abs, orig] of originals) {
      const cur = await readTextFile(abs);
      if (cur === orig) continue;
      diffs.push(makeDiff(relPath(this.workspace, abs), orig, cur));
    }
    return diffs;
  }

  meta() {
    const { id, title, workspace, createdAt, updatedAt } = this.data;
    return { id, title, workspace, createdAt, updatedAt };
  }

  dispose() {
    this.stop();
    this.processes.killAll();
  }
}
