import type { ChatMessage, Settings, ToolCall } from '../types';

export interface ToolSchema {
  name: string;
  description: string;
  parameters: Record<string, any>;
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  tools?: ToolSchema[];
  signal?: AbortSignal;
  temperature?: number;
  numCtx?: number;
  think?: boolean;
  /** JSON schema for structured output */
  format?: Record<string, any>;
  maxTokens?: number;
}

export interface StreamHandlers {
  onText?: (delta: string) => void;
  onThinking?: (delta: string) => void;
}

export interface ChatResult {
  content: string;
  thinking: string;
  toolCalls: ToolCall[];
  promptTokens: number;
  completionTokens: number;
  doneReason: string;
}

export interface ModelInfo {
  name: string;
  size?: number;
  parameterSize?: string;
  quantization?: string;
  family?: string;
}

export interface ModelDetails {
  capabilities: string[];
  contextLength?: number;
}

export interface LoadedModel {
  name: string;
  /** Memory used by the loaded model (bytes) */
  sizeBytes: number;
  /** When the server will unload it if it stays idle (ISO time) */
  expiresAt?: string;
}

export interface PullProgress {
  status: string;
  completed?: number;
  total?: number;
}

export interface LLMProvider {
  readonly kind: string;
  chat(req: ChatRequest, handlers?: StreamHandlers): Promise<ChatResult>;
  listModels(): Promise<ModelInfo[]>;
  modelDetails(model: string): Promise<ModelDetails>;
  ping(): Promise<{ ok: boolean; version?: string; error?: string }>;
  pull?(model: string, onProgress: (p: PullProgress) => void, signal?: AbortSignal): Promise<void>;
  deleteModel?(model: string): Promise<void>;
  /** Models currently loaded in memory (Ollama /api/ps). */
  loadedModels?(): Promise<LoadedModel[]>;
  /** Remove a model from memory right away. */
  unload?(model: string): Promise<void>;
}

export class LLMError extends Error {
  constructor(message: string, public status?: number) {
    super(message);
  }
}

let callCounter = 0;
export function newToolCallId(): string {
  callCounter++;
  return `call_${Date.now().toString(36)}_${callCounter}`;
}

/** Read a fetch body stream line by line. */
export async function* readLines(body: ReadableStream<Uint8Array>, signal?: AbortSignal): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  const onAbort = () => reader.cancel().catch(() => {});
  signal?.addEventListener('abort', onAbort);
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).replace(/\r$/, '');
        buf = buf.slice(idx + 1);
        yield line;
      }
    }
    buf += decoder.decode();
    if (buf.trim()) yield buf;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    try { reader.releaseLock(); } catch { /* ignore */ }
  }
}
