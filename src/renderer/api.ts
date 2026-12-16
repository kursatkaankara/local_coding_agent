import type { CoreEvent } from '../core/types';

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void };

export interface NativeBridge {
  isElectron: boolean;
  platform: string;
  pickFolder(): Promise<string | null>;
  openExternal(url: string): Promise<void>;
  reveal(p: string): Promise<void>;
  openPath(p: string): Promise<string>;
  onMenu(cb: (action: string) => void): () => void;
}

declare global {
  interface Window { native?: NativeBridge }
}

export const native: NativeBridge | undefined = window.native;

class Api {
  private ws: WebSocket | null = null;
  private seq = 0;
  private pending = new Map<number, Pending>();
  private queue: string[] = [];
  private listeners = new Set<(ev: CoreEvent) => void>();
  private statusListeners = new Set<(s: 'connecting' | 'open' | 'closed') => void>();
  private token: string;
  private retry = 0;
  status: 'connecting' | 'open' | 'closed' = 'connecting';

  constructor() {
    const params = new URLSearchParams(location.search);
    this.token = params.get('token') ?? sessionStorage.getItem('lca-token') ?? '';
    if (this.token) sessionStorage.setItem('lca-token', this.token);
    this.connect();
  }

  private setStatus(s: 'connecting' | 'open' | 'closed') {
    this.status = s;
    this.statusListeners.forEach((l) => l(s));
  }

  private connect() {
    this.setStatus('connecting');
    const ws = new WebSocket(`ws://${location.host}/ws?token=${encodeURIComponent(this.token)}`);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.setStatus('open');
      for (const m of this.queue) ws.send(m);
      this.queue = [];
    };
    ws.onmessage = (e) => {
      let msg: any;
      try { msg = JSON.parse(e.data); } catch { return; }
      if (msg.event) {
        this.listeners.forEach((l) => l(msg.event));
        return;
      }
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error));
      else p.resolve(msg.result);
    };
    ws.onclose = () => {
      this.setStatus('closed');
      for (const p of this.pending.values()) p.reject(new Error('Bağlantı koptu'));
      this.pending.clear();
      const delay = Math.min(5000, 300 * 2 ** this.retry++);
      setTimeout(() => this.connect(), delay);
    };
  }

  call<T = any>(method: string, params?: any): Promise<T> {
    const id = ++this.seq;
    const msg = JSON.stringify({ id, method, params });
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(msg);
      else this.queue.push(msg);
    });
  }

  onEvent(l: (ev: CoreEvent) => void) {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  onStatus(l: (s: 'connecting' | 'open' | 'closed') => void) {
    this.statusListeners.add(l);
    return () => this.statusListeners.delete(l);
  }
}

export const api = new Api();

export function openExternal(url: string) {
  if (native) native.openExternal(url);
  else window.open(url, '_blank', 'noopener');
}
