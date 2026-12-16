import { useSyncExternalStore, useRef } from 'react';
import type {
  AgentInfo, AgentMode, ApprovalRequest, CoreEvent, PermissionMode, SessionData, SessionMeta, Settings, UIItem,
} from '../core/types';
import { api } from './api';

export interface SessionView extends SessionData {
  running: boolean;
  phase: string;
}

export interface PullState { status: string; completed?: number; total?: number; done?: boolean; error?: string }

export interface Boot {
  version: string;
  platform: string;
  arch: string;
  home: string;
  ramGB: number;
  recommendation: { model: string; workerModel: string; contextLength: number; maxParallelAgents: number; note: string; ramGB: number };
  catalog: { name: string; label: string; sizeGB: number; minRamGB: number; description: string }[];
}

export interface State {
  conn: 'connecting' | 'open' | 'closed';
  boot: Boot | null;
  settings: Settings | null;
  workspace: string;
  recentWorkspaces: string[];
  sessions: SessionMeta[];
  runningIds: string[];
  currentId: string | null;
  views: Record<string, SessionView>;
  approvals: Record<string, ApprovalRequest>;
  pulls: Record<string, PullState>;
  mode: AgentMode;
  permission: PermissionMode;
  rightTab: 'agents' | 'changes' | 'files' | 'tasks' | null;
  selectedAgent: string | null;
  modal: null | 'settings' | 'setup' | 'folder';
  fileView: { rel: string } | null;
  toast: { text: string; kind: 'info' | 'error' } | null;
  changesVersion: number;
}

const initial: State = {
  conn: 'connecting',
  boot: null,
  settings: null,
  workspace: '',
  recentWorkspaces: [],
  sessions: [],
  runningIds: [],
  currentId: null,
  views: {},
  approvals: {},
  pulls: {},
  mode: (localStorage.getItem('lca-mode') as AgentMode) || 'agent',
  permission: (localStorage.getItem('lca-perm') as PermissionMode) || 'auto-edit',
  rightTab: (localStorage.getItem('lca-right') as State['rightTab']) ?? 'agents',
  selectedAgent: null,
  modal: null,
  fileView: null,
  toast: null,
  changesVersion: 0,
};

let state: State = initial;
const listeners = new Set<() => void>();

export function getState() { return state; }
export function setState(patch: Partial<State> | ((s: State) => Partial<State>)) {
  const p = typeof patch === 'function' ? patch(state) : patch;
  state = { ...state, ...p };
  listeners.forEach((l) => l());
}
function subscribe(l: () => void) { listeners.add(l); return () => listeners.delete(l); }

export function useStore<T>(sel: (s: State) => T): T {
  const last = useRef<{ s: State; v: T } | null>(null);
  return useSyncExternalStore(subscribe, () => {
    if (last.current && last.current.s === state) return last.current.v;
    const v = sel(state);
    if (last.current && Object.is(last.current.v, v)) { last.current = { s: state, v: last.current.v }; return last.current.v; }
    last.current = { s: state, v };
    return v;
  });
}

let toastTimer: any;
export function toast(text: string, kind: 'info' | 'error' = 'info') {
  setState({ toast: { text, kind } });
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => setState({ toast: null }), kind === 'error' ? 6000 : 3000);
}

// ------------------------------------------------------------------ event reducer

function patchList(list: UIItem[], itemId: string, fn: (it: any) => any): UIItem[] {
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i].id === itemId) {
      const copy = list.slice();
      copy[i] = fn(list[i]);
      return copy;
    }
  }
  return list;
}

function updateView(id: string, fn: (v: SessionView) => SessionView | null) {
  const v = state.views[id];
  if (!v) return;
  const nv = fn(v);
  if (nv) setState({ views: { ...state.views, [id]: nv } });
}

function applyEvent(ev: CoreEvent) {
  switch (ev.type) {
    case 'item.add':
      updateView(ev.sessionId, (v) => {
        if (ev.agentId) {
          const a = v.agents[ev.agentId];
          if (!a) return null;
          return { ...v, agents: { ...v.agents, [a.id]: { ...a, items: [...a.items, ev.item] } } };
        }
        return { ...v, items: [...v.items, ev.item] };
      });
      if (ev.item.type === 'tool' && ev.item.diff) bumpChanges();
      break;
    case 'item.update': {
      const fn = (it: any) => {
        const n = { ...it, ...ev.patch };
        if (ev.append?.text) {
          if (n.type === 'tool') n.result = (n.result ?? '') + ev.append.text;
          else n.text = (n.text ?? '') + ev.append.text;
        }
        if (ev.append?.thinking) n.thinking = (n.thinking ?? '') + ev.append.thinking;
        return n;
      };
      updateView(ev.sessionId, (v) => {
        if (ev.agentId) {
          const a = v.agents[ev.agentId];
          if (!a) return null;
          return { ...v, agents: { ...v.agents, [a.id]: { ...a, items: patchList(a.items, ev.itemId, fn) } } };
        }
        return { ...v, items: patchList(v.items, ev.itemId, fn) };
      });
      if ((ev.patch as any)?.diff || (ev.patch as any)?.reverted) bumpChanges();
      break;
    }
    case 'agent.add':
      updateView(ev.sessionId, (v) => ({ ...v, agents: { ...v.agents, [ev.agent.id]: ev.agent } }));
      break;
    case 'agent.update':
      updateView(ev.sessionId, (v) => {
        const a = v.agents[ev.agentId];
        if (!a) return null;
        return { ...v, agents: { ...v.agents, [a.id]: { ...a, ...ev.patch } as AgentInfo } };
      });
      break;
    case 'session.status': {
      const ids = new Set(state.runningIds);
      if (ev.running) ids.add(ev.sessionId); else ids.delete(ev.sessionId);
      setState({ runningIds: [...ids] });
      updateView(ev.sessionId, (v) => ({ ...v, running: ev.running, phase: ev.phase ?? '', contextTokens: ev.contextTokens ?? v.contextTokens }));
      if (!ev.running) bumpChanges();
      break;
    }
    case 'session.meta': {
      const list = state.sessions.slice();
      const i = list.findIndex((s) => s.id === ev.meta.id);
      if (i >= 0) list[i] = ev.meta; else list.unshift(ev.meta);
      setState({ sessions: list });
      updateView(ev.meta.id, (v) => ({ ...v, title: ev.meta.title }));
      break;
    }
    case 'todos':
      updateView(ev.sessionId, (v) => ({ ...v, todos: ev.todos }));
      break;
    case 'approval.request':
      setState({ approvals: { ...state.approvals, [ev.request.id]: ev.request } });
      break;
    case 'approval.resolved': {
      const a = { ...state.approvals };
      delete a[ev.id];
      setState({ approvals: a });
      break;
    }
    case 'pull.progress':
      setState({ pulls: { ...state.pulls, [ev.model]: { status: ev.status, completed: ev.completed, total: ev.total, done: ev.done, error: ev.error } } });
      break;
    case 'settings':
      setState({ settings: ev.settings });
      break;
  }
}

let changesTimer: any;
function bumpChanges() {
  clearTimeout(changesTimer);
  changesTimer = setTimeout(() => setState({ changesVersion: state.changesVersion + 1 }), 400);
}

// ------------------------------------------------------------------ actions

let creating: Promise<any> | null = null;

export const actions = {
  async bootstrap() {
    const b = await api.call('bootstrap');
    const approvals: Record<string, ApprovalRequest> = {};
    for (const a of b.pendingApprovals ?? []) approvals[a.id] = a;
    setState({
      boot: b,
      settings: b.settings,
      recentWorkspaces: b.state.recentWorkspaces ?? [],
      sessions: b.sessions ?? [],
      runningIds: b.running ?? [],
      approvals,
    });
    const ws = state.workspace || b.state.lastWorkspace;
    if (!b.settings.setupDone) setState({ modal: 'setup' });
    if (ws) {
      try { await actions.openWorkspace(ws, true); } catch { /* folder removed */ }
    }
  },

  async openWorkspace(path: string, restore = false) {
    const r = await api.call('openWorkspace', { path });
    localStorage.setItem('lca-ws', r.path);
    setState({ workspace: r.path, recentWorkspaces: r.state.recentWorkspaces, modal: state.modal === 'folder' ? null : state.modal, fileView: null });
    const list = state.sessions.filter((s) => s.workspace === r.path).sort((a, b) => b.updatedAt - a.updatedAt);
    const lastId = localStorage.getItem(`lca-last-${r.path}`);
    const pick = list.find((s) => s.id === lastId) ?? list[0];
    if (pick) await actions.selectSession(pick.id);
    else setState({ currentId: null });
    if (!restore) toast(`Proje açıldı: ${r.name}`);
  },

  async selectSession(id: string | null) {
    if (!id) { setState({ currentId: null }); return; }
    const data = await api.call('getSession', { id });
    setState({ views: { ...state.views, [id]: data }, currentId: id, selectedAgent: null });
    localStorage.setItem(`lca-last-${data.workspace}`, id);
  },

  async newSession() {
    if (!state.workspace) { setState({ modal: 'folder' }); return null; }
    const p = api.call('createSession', { workspace: state.workspace });
    creating = p;
    let data: any;
    try { data = await p; } finally { if (creating === p) creating = null; }
    setState({
      sessions: [{ id: data.id, title: data.title, workspace: data.workspace, createdAt: data.createdAt, updatedAt: data.updatedAt }, ...state.sessions],
      views: { ...state.views, [data.id]: { ...data, running: false, phase: '' } },
      currentId: data.id,
      selectedAgent: null,
    });
    localStorage.setItem(`lca-last-${data.workspace}`, data.id);
    return data.id as string;
  },

  async send(text: string) {
    if (creating) await creating.catch(() => null);
    let id = state.currentId;
    if (!id) id = await actions.newSession();
    if (!id) return;
    if (!state.settings?.model) {
      toast('Önce bir model seçmelisin (Ayarlar).', 'error');
      setState({ modal: 'settings' });
      return;
    }
    try {
      await api.call('send', { id, text, mode: state.mode, permissionMode: state.permission });
    } catch (e: any) { toast(e.message, 'error'); }
  },

  async stop() {
    if (state.currentId) await api.call('stop', { id: state.currentId });
  },

  async deleteSession(id: string) {
    await api.call('deleteSession', { id });
    const sessions = state.sessions.filter((s) => s.id !== id);
    const views = { ...state.views };
    delete views[id];
    setState({ sessions, views, currentId: state.currentId === id ? null : state.currentId });
  },

  async saveSettings(patch: Partial<Settings>) {
    const s = await api.call('saveSettings', { settings: patch });
    setState({ settings: s });
    return s as Settings;
  },

  setMode(mode: AgentMode) { localStorage.setItem('lca-mode', mode); setState({ mode }); },
  setPermission(permission: PermissionMode) { localStorage.setItem('lca-perm', permission); setState({ permission }); },
  setRightTab(tab: State['rightTab']) {
    const next = state.rightTab === tab ? null : tab;
    localStorage.setItem('lca-right', next ?? '');
    setState({ rightTab: next });
  },
  openAgent(id: string) {
    localStorage.setItem('lca-right', 'agents');
    setState({ rightTab: 'agents', selectedAgent: id });
  },
};

api.onEvent(applyEvent);
api.onStatus((s) => {
  const was = state.conn;
  setState({ conn: s });
  if (s === 'open' && was !== 'open') {
    actions.bootstrap().catch((e) => toast(e.message, 'error'));
  }
});
