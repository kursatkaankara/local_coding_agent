import { jsonrepair } from 'jsonrepair';
import type { ChatMessage } from '../types';
import {
  ChatRequest, ChatResult, LLMError, LLMProvider, ModelDetails, ModelInfo, StreamHandlers,
  newToolCallId, readLines,
} from './provider';

/** OpenAI-compatible provider: LM Studio (MLX), llama.cpp server, mlx_lm.server, vLLM, etc. */
export class OpenAIProvider implements LLMProvider {
  readonly kind = 'openai';
  private base: string;
  constructor(baseUrl: string, private apiKey = '') {
    let b = (baseUrl || 'http://127.0.0.1:1234/v1').replace(/\/+$/, '');
    if (!/\/v\d+$/.test(b)) b += '/v1';
    this.base = b;
  }

  private headers() {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.apiKey) h.Authorization = `Bearer ${this.apiKey}`;
    return h;
  }

  private toOpenAIMessages(messages: ChatMessage[]) {
    return messages.map((m) => {
      if (m.role === 'assistant' && m.tool_calls?.length) {
        return {
          role: 'assistant',
          content: m.content || null,
          tool_calls: m.tool_calls.map((tc) => ({
            id: tc.id,
            type: 'function',
            function: { name: tc.name, arguments: JSON.stringify(tc.arguments ?? {}) },
          })),
        };
      }
      if (m.role === 'tool') {
        return { role: 'tool', tool_call_id: m.tool_call_id, content: m.content };
      }
      return { role: m.role, content: m.content };
    });
  }

  async chat(req: ChatRequest, handlers: StreamHandlers = {}): Promise<ChatResult> {
    const body: Record<string, any> = {
      model: req.model,
      messages: this.toOpenAIMessages(req.messages),
      stream: true,
      stream_options: { include_usage: true },
      temperature: req.temperature ?? 0.3,
    };
    if (req.maxTokens) body.max_tokens = req.maxTokens;
    if (req.tools?.length) {
      body.tools = req.tools.map((t) => ({
        type: 'function',
        function: { name: t.name, description: t.description, parameters: t.parameters },
      }));
    }
    if (req.format) {
      body.response_format = { type: 'json_schema', json_schema: { name: 'output', schema: req.format, strict: false } };
    }
    let res: Response;
    try {
      res = await fetch(`${this.base}/chat/completions`, {
        method: 'POST', headers: this.headers(), body: JSON.stringify(body), signal: req.signal,
      });
    } catch (e: any) {
      if (req.signal?.aborted) throw e;
      throw new LLMError(`Sunucuya bağlanılamadı (${this.base}). ${e?.cause?.code ?? e?.message ?? ''}`);
    }
    if (!res.ok || !res.body) {
      const t = await res.text().catch(() => '');
      let msg = t;
      try { const j = JSON.parse(t); msg = j.error?.message ?? j.error ?? t; } catch { /* ignore */ }
      throw new LLMError(`LLM sunucu hatası (${res.status}): ${msg}`, res.status);
    }
    const result: ChatResult = { content: '', thinking: '', toolCalls: [], promptTokens: 0, completionTokens: 0, doneReason: '' };
    const partial: Record<number, { id: string; name: string; args: string }> = {};
    let inThinkTag = false;
    for await (const raw of readLines(res.body, req.signal)) {
      const line = raw.trim();
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') break;
      let chunk: any;
      try { chunk = JSON.parse(data); } catch { continue; }
      if (chunk.error) throw new LLMError(chunk.error.message ?? String(chunk.error));
      if (chunk.usage) {
        result.promptTokens = chunk.usage.prompt_tokens ?? result.promptTokens;
        result.completionTokens = chunk.usage.completion_tokens ?? result.completionTokens;
      }
      const choice = chunk.choices?.[0];
      if (!choice) continue;
      const d = choice.delta ?? {};
      const reasoning = d.reasoning_content ?? d.reasoning;
      if (reasoning) {
        result.thinking += reasoning;
        handlers.onThinking?.(reasoning);
      }
      if (d.content) {
        // Some servers inline <think>...</think> into content
        let text: string = d.content;
        while (text) {
          if (inThinkTag) {
            const end = text.indexOf('</think>');
            if (end === -1) { result.thinking += text; handlers.onThinking?.(text); text = ''; }
            else { const t = text.slice(0, end); result.thinking += t; handlers.onThinking?.(t); text = text.slice(end + 8); inThinkTag = false; }
          } else {
            const start = text.indexOf('<think>');
            if (start === -1) { result.content += text; handlers.onText?.(text); text = ''; }
            else { const t = text.slice(0, start); if (t) { result.content += t; handlers.onText?.(t); } text = text.slice(start + 7); inThinkTag = true; }
          }
        }
      }
      if (Array.isArray(d.tool_calls)) {
        for (const tc of d.tool_calls) {
          const idx = tc.index ?? 0;
          const p = (partial[idx] ??= { id: '', name: '', args: '' });
          if (tc.id) p.id = tc.id;
          if (tc.function?.name) p.name += tc.function.name;
          if (tc.function?.arguments) {
            p.args += typeof tc.function.arguments === 'string' ? tc.function.arguments : JSON.stringify(tc.function.arguments);
          }
        }
      }
      if (choice.finish_reason) result.doneReason = choice.finish_reason;
    }
    for (const key of Object.keys(partial).map(Number).sort((a, b) => a - b)) {
      const p = partial[key];
      if (!p.name) continue;
      let args: any = {};
      if (p.args.trim()) {
        try { args = JSON.parse(p.args); } catch {
          try { args = JSON.parse(jsonrepair(p.args)); } catch { args = { _raw: p.args }; }
        }
      }
      result.toolCalls.push({ id: p.id || newToolCallId(), name: p.name, arguments: args });
    }
    return result;
  }

  async listModels(): Promise<ModelInfo[]> {
    const res = await fetch(`${this.base}/models`, { headers: this.headers() });
    if (!res.ok) throw new LLMError(`Model listesi alınamadı (${res.status})`, res.status);
    const data: any = await res.json();
    return (data.data ?? []).map((m: any) => ({ name: m.id }));
  }

  async modelDetails(_model: string): Promise<ModelDetails> {
    // OpenAI-compatible servers don't expose capabilities uniformly; assume tools are supported.
    return { capabilities: ['completion', 'tools'] };
  }

  async ping() {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 2500);
      const res = await fetch(`${this.base}/models`, { headers: this.headers(), signal: ctrl.signal });
      clearTimeout(t);
      return res.ok ? { ok: true } : { ok: false, error: `HTTP ${res.status}` };
    } catch (e: any) {
      return { ok: false, error: e?.cause?.code ?? e?.message ?? String(e) };
    }
  }
}
