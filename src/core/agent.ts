import type {
  AgentRole, ApprovalDecision, ChatMessage, PermissionMode, Settings, Todo, ToolCall, UIItem,
} from './types';
import { newToolCallId, type LLMProvider, type ToolSchema, type ChatResult } from './llm/provider';
import { extractToolCallsFromText, promptToolInstructions, toPromptModeMessages } from './llm/toolparse';
import { type ToolDef, type ToolContext, type ApprovalAsk, checkPermission, alwaysKey } from './tools';
import type { ProcessManager } from './tools/shell';
import { truncateMiddle } from './tools/util';
import { SUMMARIZE_PROMPT } from './prompts';
import { uid } from './util';

export interface ModelCaps { tools: boolean; thinking: boolean; contextLength?: number }

export interface AgentRuntime {
  workspace: string;
  sessionId: string;
  settings: Settings;
  provider: LLMProvider;
  processes: ProcessManager;
  alwaysAllowed: Set<string>;
  addItem(agentId: string | null, item: UIItem): void;
  updateItem(agentId: string | null, itemId: string, patch: Partial<UIItem>, append?: { text?: string; thinking?: string }): void;
  requestApproval(agentId: string | null, itemId: string, ask: ApprovalAsk): Promise<ApprovalDecision>;
  recordOriginal(abs: string): Promise<void>;
  lockFile(abs: string): Promise<() => void>;
  setTodos(todos: Todo[]): void;
  modelCaps(model: string): Promise<ModelCaps>;
  markNoNativeTools(model: string): void;
  reportTokens(agentId: string | null, promptTokens: number): void;
}

export interface RunnerOptions {
  rt: AgentRuntime;
  agentId: string | null;
  role: AgentRole;
  model: string;
  system: string;
  tools: ToolDef[];
  messages: ChatMessage[];
  maxSteps: number;
  signal: AbortSignal;
  permissionMode: PermissionMode;
  terminalTools?: string[];
  requireTerminal?: boolean;
  /** Called once when the model wants to stop; a returned message is sent back and the loop continues. */
  beforeFinish?: (text: string) => string | null;
}

export interface RunOutcome {
  text: string;
  terminal?: { name: string; args: Record<string, any> };
  steps: number;
  reason: 'done' | 'max_steps' | 'terminal';
  /** The model's last reply had neither text nor tool calls. */
  finalEmpty?: boolean;
}

export class AbortError extends Error {
  constructor() { super('Durduruldu'); }
}

const CHARS_PER_TOKEN = 3.3;

export function estimateTokens(system: string, messages: ChatMessage[], tools: ToolDef[]): number {
  let chars = system.length;
  for (const m of messages) {
    chars += (m.content?.length ?? 0) + 12;
    if (m.tool_calls) chars += JSON.stringify(m.tool_calls).length;
  }
  for (const t of tools) chars += t.description.length + JSON.stringify(t.parameters).length + 30;
  return Math.round(chars / CHARS_PER_TOKEN);
}

/** Streams only the part of the text before any textual tool-call markup. */
class VisibleText {
  private full = '';
  private shown = 0;
  push(delta: string): string {
    this.full += delta;
    let cut = this.full.length;
    for (const marker of ['<tool_call', '<function=']) {
      const i = this.full.indexOf(marker);
      if (i >= 0 && i < cut) cut = i;
    }
    // hold back a possible partial marker at the end
    const tail = this.full.slice(Math.max(0, cut - 12), cut);
    const partial = tail.lastIndexOf('<');
    if (cut === this.full.length && partial >= 0 && !tail.slice(partial).includes('>')) {
      cut = Math.max(0, cut - 12) + partial;
    }
    if (cut <= this.shown) return '';
    const out = this.full.slice(this.shown, cut);
    this.shown = cut;
    return out;
  }
}

export class AgentRunner {
  private o: RunnerOptions;
  private callCounts = new Map<string, number>();
  private nudges = 0;
  private finishChecked = false;
  /** Do not stream the next reply: it may be a bare acknowledgement of a beforeFinish reminder. */
  private quiet = false;

  constructor(opts: RunnerOptions) {
    this.o = opts;
  }

  private get settings() { return this.o.rt.settings; }

  private toolSchemas(): ToolSchema[] {
    return this.o.tools.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters }));
  }

  private toolOutputLimit(): number {
    const ctx = this.settings.contextLength || 16384;
    return Math.max(4000, Math.min(24000, Math.round(ctx * CHARS_PER_TOKEN * 0.2)));
  }

  private checkAbort() {
    if (this.o.signal.aborted) throw new AbortError();
  }

  async run(): Promise<RunOutcome> {
    const { rt, agentId, messages } = this.o;
    let lastText = '';
    for (let step = 0; step < this.o.maxSteps; step++) {
      this.checkAbort();
      await this.maybeCompact();
      this.checkAbort();

      const itemId = uid();
      let itemAdded = false;
      const vis = new VisibleText();
      const ensureItem = () => {
        if (!itemAdded) {
          itemAdded = true;
          rt.addItem(agentId, { type: 'assistant', id: itemId, text: '', thinking: '', ts: Date.now() });
        }
      };
      const result = await this.callModel(messages, this.o.tools, {
        onText: (d) => {
          const v = vis.push(d);
          if (v && !this.quiet) { ensureItem(); rt.updateItem(agentId, itemId, {}, { text: v }); }
        },
        onThinking: (d) => { if (this.quiet) return; ensureItem(); rt.updateItem(agentId, itemId, {}, { thinking: d }); },
      });
      if (result.promptTokens) rt.reportTokens(agentId, result.promptTokens + result.completionTokens);

      let text = result.content;
      let calls: ToolCall[] = result.toolCalls;
      if (!calls.length && this.o.tools.length && this.settings.toolMode !== 'native') {
        const names = new Set(this.o.tools.map((t) => t.name));
        const ex = extractToolCallsFromText(text, names);
        if (ex.calls.length) { calls = ex.calls; text = ex.text; }
      } else if (calls.length) {
        text = text.replace(/<tool_call>[\s\S]*?(<\/tool_call>|$)/g, '').trim();
      }
      text = text.trim();
      if (this.quiet) {
        this.quiet = false;
        if (!calls.length && /^\W*(ok|okay|tamam|done)\W*$/i.test(text)) {
          messages.pop(); // the reminder; the previous answer stands
          return { text: lastText, steps: step + 1, reason: 'done' };
        }
      }
      if (itemAdded) rt.updateItem(agentId, itemId, { text } as Partial<UIItem>);
      else if (text) rt.addItem(agentId, { type: 'assistant', id: itemId, text, thinking: result.thinking, ts: Date.now() });

      const assistantMsg: ChatMessage = { role: 'assistant', content: text };
      if (calls.length) assistantMsg.tool_calls = calls;
      messages.push(assistantMsg);
      if (text) lastText = text;

      if (!calls.length) {
        if (this.o.requireTerminal && this.o.terminalTools?.length && this.nudges < 2) {
          this.nudges++;
          messages.push({ role: 'user', content: `You must now call the ${this.o.terminalTools[0]} tool to submit your result.` });
          continue;
        }
        if (!text && this.nudges < 1) {
          this.nudges++;
          messages.pop();
          // Tokens were generated but nothing usable came back: typically a call to a tool this agent
          // does not have, which the server drops. Tell the model what it can actually call.
          const dropped = result.completionTokens > 0 && !result.thinking.trim();
          messages.push({
            role: 'user',
            content: dropped
              ? `Your last reply was empty — if you tried to call a tool, it is not available to you. The only tools you can call are: ${this.o.tools.map((t) => t.name).join(', ')}. Continue: call one of them, or give your final answer.`
              : 'Continue: call the next tool, or give your final answer if the task is complete.',
          });
          continue;
        }
        if (this.o.beforeFinish && !this.finishChecked) {
          this.finishChecked = true;
          const nudge = this.o.beforeFinish(text);
          if (nudge) {
            messages.push({ role: 'user', content: nudge });
            this.quiet = true;
            continue;
          }
        }
        return { text: lastText, steps: step + 1, reason: 'done', finalEmpty: !text };
      }

      // Execute tool calls
      const parallel = calls.length > 1 && calls.every((c) => {
        const t = this.o.tools.find((x) => x.name === c.name);
        return t && (t.kind === 'read' || c.name === 'delegate');
      });
      const outputs: { call: ToolCall; output: string }[] = [];
      if (parallel) {
        const res = await Promise.all(calls.map((c) => this.executeCall(c)));
        res.forEach((output, i) => outputs.push({ call: calls[i], output }));
      } else {
        for (const c of calls) {
          this.checkAbort();
          outputs.push({ call: c, output: await this.executeCall(c) });
        }
      }
      for (const { call, output } of outputs) {
        messages.push({ role: 'tool', content: output, tool_call_id: call.id, name: call.name });
      }
      this.checkAbort();
      const term = calls.find((c) => this.o.terminalTools?.includes(c.name));
      if (term) {
        return { text: lastText, terminal: { name: term.name, args: term.arguments }, steps: step + 1, reason: 'terminal' };
      }
    }
    return { text: lastText, steps: this.o.maxSteps, reason: 'max_steps' };
  }

  /** Runs a tool call on the agent's behalf (shown in the UI and recorded in the history like a model call). */
  async injectCall(name: string, args: Record<string, any>): Promise<string> {
    const c: ToolCall = { id: newToolCallId(), name, arguments: args };
    this.o.messages.push({ role: 'assistant', content: '', tool_calls: [c] });
    const output = await this.executeCall(c);
    this.o.messages.push({ role: 'tool', content: output, tool_call_id: c.id, name });
    return output;
  }

  private async callModel(
    messages: ChatMessage[],
    tools: ToolDef[],
    handlers: { onText: (d: string) => void; onThinking: (d: string) => void },
    extra: { maxTokens?: number; system?: string } = {},
  ): Promise<ChatResult> {
    const { rt, model } = this.o;
    const caps = await rt.modelCaps(model);
    const s = this.settings;
    let native = s.toolMode === 'native' || (s.toolMode === 'auto' && caps.tools);
    let think: boolean | undefined = s.think === 'auto' ? undefined : caps.thinking ? s.think === 'on' : undefined;
    const system = extra.system ?? this.o.system;
    for (let attempt = 0; attempt < 3; attempt++) {
      const useTools = tools.length > 0;
      const sys = useTools && !native ? `${system}\n\n${promptToolInstructions(this.toolSchemasFor(tools))}` : system;
      const msgs: ChatMessage[] = [{ role: 'system', content: sys }, ...(native ? messages : toPromptModeMessages(messages))];
      try {
        return await rt.provider.chat(
          {
            model,
            messages: msgs,
            tools: useTools && native ? this.toolSchemasFor(tools) : undefined,
            signal: this.o.signal,
            temperature: s.temperature,
            numCtx: s.contextLength,
            think,
            maxTokens: extra.maxTokens,
          },
          handlers,
        );
      } catch (e: any) {
        if (this.o.signal.aborted) throw new AbortError();
        const msg = String(e?.message ?? e);
        if (native && useTools && /does not support tools|tools? (is|are)? ?not supported|tool_choice|\btools\b.*unsupported/i.test(msg)) {
          rt.markNoNativeTools(model);
          native = false;
          continue;
        }
        if (think !== undefined && /think/i.test(msg)) { think = undefined; continue; }
        throw e;
      }
    }
    throw new Error('Model çağrısı başarısız oldu.');
  }

  private toolSchemasFor(tools: ToolDef[]): ToolSchema[] {
    return tools === this.o.tools ? this.toolSchemas() : tools.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters }));
  }

  private async executeCall(call: ToolCall): Promise<string> {
    const { rt, agentId } = this.o;
    const tool = this.o.tools.find((t) => t.name === call.name);
    const itemId = uid();
    let args = call.arguments && typeof call.arguments === 'object' ? call.arguments : {};
    if (tool?.normalizeArgs) args = call.arguments = tool.normalizeArgs(args);
    if (!tool) {
      const available = this.o.tools.map((t) => t.name).join(', ');
      return `Error: unknown tool "${call.name}". Available tools: ${available}`;
    }
    rt.addItem(agentId, { type: 'tool', id: itemId, name: tool.name, args, status: 'running', ts: Date.now() });
    const finish = (status: 'done' | 'error' | 'denied', output: string, extra: Partial<UIItem> = {}) => {
      rt.updateItem(agentId, itemId, { status, result: truncateMiddle(output, 30000), ...extra } as Partial<UIItem>);
      return truncateMiddle(output, this.toolOutputLimit());
    };

    // validate required params
    const required: string[] = tool.parameters?.required ?? [];
    const missing = required.filter((r) => args[r] === undefined || args[r] === null);
    if (missing.length) {
      return finish('error', `Error: missing required parameter(s): ${missing.join(', ')}. Parameters schema: ${JSON.stringify(tool.parameters)}`);
    }
    if (args._raw !== undefined && Object.keys(args).length === 1) {
      return finish('error', `Error: could not parse tool arguments as JSON. Send valid JSON arguments matching: ${JSON.stringify(tool.parameters)}`);
    }

    // loop detection
    const sig = `${tool.name}:${JSON.stringify(args)}`;
    const n = (this.callCounts.get(sig) ?? 0) + 1;
    this.callCounts.set(sig, n);
    if (n >= 3 && tool.kind !== 'exec') {
      return finish('error', `You already called ${tool.name} with exactly these arguments ${n - 1} times. The result has not changed. Do not repeat it; use the earlier result, try a different approach, or finish.`);
    }

    // permissions
    const verdict = checkPermission(tool, args, this.o.permissionMode, rt.workspace, rt.alwaysAllowed);
    const ctx = this.toolContext(itemId);
    if (verdict.action === 'deny') return finish('denied', `Denied: ${verdict.reason}`);
    if (verdict.action === 'ask') {
      let preview: { diff?: any; detail?: string } = {};
      try { preview = (await tool.preview?.(args, ctx)) ?? {}; } catch { /* ignore */ }
      rt.updateItem(agentId, itemId, { status: 'approval', diff: preview.diff } as Partial<UIItem>);
      const decision = await rt.requestApproval(agentId, itemId, {
        tool: tool.name, args, title: verdict.reason, detail: preview.detail, diff: preview.diff, dangerous: verdict.dangerous,
      });
      this.checkAbort();
      if (!decision.allow) {
        const fb = decision.feedback ? ` User feedback: ${decision.feedback}` : '';
        return finish('denied', `The user denied this action.${fb} Do not retry the same action; adjust your approach or ask the user.`);
      }
      if (decision.always) rt.alwaysAllowed.add(alwaysKey(tool, args));
      rt.updateItem(agentId, itemId, { status: 'running' } as Partial<UIItem>);
    }

    try {
      const res = await tool.execute(args, ctx);
      return finish(res.isError ? 'error' : 'done', res.output, { summary: res.summary, diff: res.diff } as Partial<UIItem>);
    } catch (e: any) {
      if (this.o.signal.aborted) {
        finish('error', 'Durduruldu');
        throw new AbortError();
      }
      return finish('error', `Error: ${e?.message ?? String(e)}`);
    }
  }

  private toolContext(itemId: string): ToolContext {
    const { rt, agentId } = this.o;
    let pending = '';
    let timer: NodeJS.Timeout | null = null;
    return {
      workspace: rt.workspace,
      sessionId: rt.sessionId,
      agentId,
      signal: this.o.signal,
      settings: rt.settings,
      processes: rt.processes,
      recordOriginal: (abs) => rt.recordOriginal(abs),
      lockFile: (abs) => rt.lockFile(abs),
      setTodos: (t) => rt.setTodos(t),
      onProgress: (text) => {
        pending += text;
        if (!timer) {
          timer = setTimeout(() => {
            timer = null;
            const p = pending.length > 20000 ? pending.slice(-20000) : pending;
            pending = '';
            rt.updateItem(agentId, itemId, {}, { text: p });
          }, 150);
        }
      },
    };
  }

  // ---------- context management ----------
  private async maybeCompact() {
    const { messages } = this.o;
    const ctxLen = this.settings.contextLength || 16384;
    const limit = ctxLen * 0.72;
    let est = estimateTokens(this.o.system, messages, this.o.tools);
    if (est < limit) return;

    // Stage 1: shrink old tool outputs
    let toolSeen = 0;
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m.role !== 'tool') continue;
      toolSeen++;
      if (toolSeen <= 4) continue;
      if (m.content.length > 700) m.content = m.content.slice(0, 500) + '\n...[older tool output trimmed to save context]';
    }
    est = estimateTokens(this.o.system, messages, this.o.tools);
    if (est < limit) return;

    // Stage 2: summarize older messages
    let keepTokens = 0;
    let split = messages.length;
    while (split > 1) {
      const m = messages[split - 1];
      const t = Math.round(((m.content?.length ?? 0) + (m.tool_calls ? JSON.stringify(m.tool_calls).length : 0)) / CHARS_PER_TOKEN);
      if (keepTokens + t > ctxLen * 0.3) break;
      keepTokens += t;
      split--;
    }
    while (split < messages.length && messages[split].role === 'tool') split++;
    if (split <= 1) split = Math.max(1, messages.length - 2);
    while (split < messages.length && messages[split].role === 'tool') split++;
    const old = messages.slice(0, split);
    if (!old.length) return;
    const condensed = toPromptModeMessages(old).map((m) => ({ ...m, content: truncateMiddle(m.content, 2500) }));
    let budget = ctxLen * CHARS_PER_TOKEN * 0.6;
    const trimmed: ChatMessage[] = [];
    for (let i = condensed.length - 1; i >= 0; i--) {
      budget -= condensed[i].content.length;
      if (budget < 0) break;
      trimmed.unshift(condensed[i]);
    }
    let summary = '';
    try {
      const res = await this.callModel(
        [...trimmed, { role: 'user', content: SUMMARIZE_PROMPT }],
        [],
        { onText: () => {}, onThinking: () => {} },
        { maxTokens: 1500, system: 'You are a precise assistant that writes compact technical summaries.' },
      );
      summary = res.content.trim();
    } catch (e) {
      if (this.o.signal.aborted) throw new AbortError();
    }
    if (!summary) {
      summary = old.filter((m) => m.role === 'user').map((m) => `- ${m.content.slice(0, 300)}`).join('\n');
    }
    const replacement: ChatMessage[] = [{ role: 'user', content: `[Summary of the earlier conversation]\n${summary}` }];
    if (messages[split]?.role === 'user') replacement.push({ role: 'assistant', content: 'OK, continuing from this state.' });
    messages.splice(0, split, ...replacement);
    this.o.rt.addItem(this.o.agentId, { type: 'notice', id: uid(), text: 'Bağlam penceresi dolmak üzereydi; eski mesajlar özetlendi.', ts: Date.now() });
  }
}
