import type { ChatMessage, ToolCall } from '../types';
import {
  ChatRequest, ChatResult, LLMError, LLMProvider, LoadedModel, ModelDetails, ModelInfo, PullProgress,
  StreamHandlers, newToolCallId, readLines,
} from './provider';

/** Ollama accepts durations ("10m") or seconds as a number; "-1" keeps the model loaded indefinitely. */
export function keepAliveValue(v: string | undefined): string | number {
  const s = String(v ?? '').trim();
  if (!s) return '10m';
  return /^-?\d+$/.test(s) ? Number(s) : s;
}

function trimSlash(u: string) {
  return u.replace(/\/+$/, '').replace(/\/v1$/, '');
}

export class OllamaProvider implements LLMProvider {
  readonly kind = 'ollama';
  private base: string;
  constructor(baseUrl: string, private keepAlive: string = '10m') {
    this.base = trimSlash(baseUrl || 'http://127.0.0.1:11434');
  }

  private toOllamaMessages(messages: ChatMessage[]) {
    return messages.map((m) => {
      const out: Record<string, any> = { role: m.role, content: m.content ?? '' };
      if (m.role === 'assistant' && m.tool_calls?.length) {
        out.tool_calls = m.tool_calls.map((tc) => ({ function: { name: tc.name, arguments: tc.arguments ?? {} } }));
      }
      if (m.role === 'tool') {
        out.tool_name = m.name;
      }
      return out;
    });
  }

  async chat(req: ChatRequest, handlers: StreamHandlers = {}): Promise<ChatResult> {
    const body: Record<string, any> = {
      model: req.model,
      messages: this.toOllamaMessages(req.messages),
      stream: true,
      keep_alive: keepAliveValue(this.keepAlive),
      options: {
        temperature: req.temperature ?? 0.3,
        ...(req.numCtx ? { num_ctx: req.numCtx } : {}),
        ...(req.maxTokens ? { num_predict: req.maxTokens } : {}),
      },
    };
    if (req.tools?.length) {
      body.tools = req.tools.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.parameters },
      }));
    }
    if (req.think !== undefined) body.think = req.think;
    if (req.format) body.format = req.format;

    let res: Response;
    try {
      res = await fetch(`${this.base}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: req.signal,
      });
    } catch (e: any) {
      if (req.signal?.aborted) throw e;
      throw new LLMError(`Ollama'ya bağlanılamadı (${this.base}). Ollama çalışıyor mu? ${e?.cause?.code ?? e?.message ?? ''}`);
    }
    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => '');
      let msg = text;
      try { msg = JSON.parse(text).error ?? text; } catch { /* ignore */ }
      throw new LLMError(`Ollama hatası (${res.status}): ${msg}`, res.status);
    }

    const result: ChatResult = { content: '', thinking: '', toolCalls: [], promptTokens: 0, completionTokens: 0, doneReason: '' };
    for await (const line of readLines(res.body, req.signal)) {
      if (!line.trim()) continue;
      let chunk: any;
      try { chunk = JSON.parse(line); } catch { continue; }
      if (chunk.error) throw new LLMError(`Ollama hatası: ${chunk.error}`);
      const msg = chunk.message;
      if (msg) {
        if (msg.thinking) {
          result.thinking += msg.thinking;
          handlers.onThinking?.(msg.thinking);
        }
        if (msg.content) {
          result.content += msg.content;
          handlers.onText?.(msg.content);
        }
        if (Array.isArray(msg.tool_calls)) {
          for (const tc of msg.tool_calls) {
            const fn = tc.function ?? tc;
            let args = fn.arguments ?? {};
            if (typeof args === 'string') {
              try { args = JSON.parse(args); } catch { args = { _raw: args }; }
            }
            result.toolCalls.push({ id: tc.id || newToolCallId(), name: fn.name, arguments: args } as ToolCall);
          }
        }
      }
      if (chunk.done) {
        result.promptTokens = chunk.prompt_eval_count ?? 0;
        result.completionTokens = chunk.eval_count ?? 0;
        result.doneReason = chunk.done_reason ?? 'stop';
      }
    }
    return result;
  }

  async listModels(): Promise<ModelInfo[]> {
    const res = await fetch(`${this.base}/api/tags`);
    if (!res.ok) throw new LLMError(`Model listesi alınamadı (${res.status})`, res.status);
    const data: any = await res.json();
    return (data.models ?? []).map((m: any) => ({
      name: m.name ?? m.model,
      size: m.size,
      parameterSize: m.details?.parameter_size,
      quantization: m.details?.quantization_level,
      family: m.details?.family,
    }));
  }

  async modelDetails(model: string): Promise<ModelDetails> {
    const res = await fetch(`${this.base}/api/show`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model }),
    });
    if (!res.ok) return { capabilities: [] };
    const data: any = await res.json();
    let contextLength: number | undefined;
    const info = data.model_info ?? {};
    for (const [k, v] of Object.entries(info)) {
      if (k.endsWith('.context_length') && typeof v === 'number') contextLength = v;
    }
    let capabilities: string[] = data.capabilities ?? [];
    if (!data.capabilities) {
      // Older Ollama: infer from template
      const tpl: string = data.template ?? '';
      capabilities = ['completion'];
      if (/\.Tools|tool_call/i.test(tpl)) capabilities.push('tools');
    }
    return { capabilities, contextLength };
  }

  async ping() {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 2500);
      const res = await fetch(`${this.base}/api/version`, { signal: ctrl.signal });
      clearTimeout(t);
      if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
      const data: any = await res.json();
      return { ok: true, version: data.version };
    } catch (e: any) {
      return { ok: false, error: e?.cause?.code ?? e?.message ?? String(e) };
    }
  }

  async pull(model: string, onProgress: (p: PullProgress) => void, signal?: AbortSignal) {
    const res = await fetch(`${this.base}/api/pull`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, stream: true }),
      signal,
    });
    if (!res.ok || !res.body) {
      const t = await res.text().catch(() => '');
      throw new LLMError(`İndirme başlatılamadı: ${t || res.status}`, res.status);
    }
    for await (const line of readLines(res.body, signal)) {
      if (!line.trim()) continue;
      let c: any;
      try { c = JSON.parse(line); } catch { continue; }
      if (c.error) throw new LLMError(c.error);
      onProgress({ status: c.status ?? '', completed: c.completed, total: c.total });
    }
  }

  async loadedModels(): Promise<LoadedModel[]> {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 3000);
    try {
      const res = await fetch(`${this.base}/api/ps`, { signal: ctrl.signal });
      if (!res.ok) return [];
      const data: any = await res.json();
      return (data.models ?? []).map((m: any) => ({
        name: m.name ?? m.model,
        sizeBytes: m.size_vram || m.size || 0,
        expiresAt: m.expires_at,
      }));
    } finally {
      clearTimeout(t);
    }
  }

  async unload(model: string) {
    // An empty generate request with keep_alive 0 makes Ollama evict the model without loading it.
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 5000);
    try {
      const res = await fetch(`${this.base}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, keep_alive: 0 }),
        signal: ctrl.signal,
      });
      await res.text().catch(() => '');
      if (!res.ok) throw new LLMError(`Model bellekten çıkarılamadı (${res.status})`, res.status);
    } finally {
      clearTimeout(t);
    }
  }

  async deleteModel(model: string) {
    const res = await fetch(`${this.base}/api/delete`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model }),
    });
    if (!res.ok) throw new LLMError(`Silinemedi (${res.status})`, res.status);
  }
}
