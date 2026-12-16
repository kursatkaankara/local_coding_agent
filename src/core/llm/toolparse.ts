import { jsonrepair } from 'jsonrepair';
import type { ChatMessage, ToolCall } from '../types';
import { newToolCallId, type ToolSchema } from './provider';

function lenientJson(text: string): any {
  try { return JSON.parse(text); } catch { /* fallthrough */ }
  try { return JSON.parse(jsonrepair(text)); } catch { return undefined; }
}

function normalizeCall(obj: any, toolNames: Set<string>): ToolCall | null {
  if (!obj || typeof obj !== 'object') return null;
  if (obj.function && typeof obj.function === 'object') obj = obj.function;
  const name = obj.name ?? obj.tool ?? obj.tool_name;
  if (typeof name !== 'string' || !toolNames.has(name)) return null;
  let args = obj.arguments ?? obj.parameters ?? obj.args ?? obj.input ?? {};
  if (typeof args === 'string') args = lenientJson(args) ?? { _raw: args };
  return { id: newToolCallId(), name, arguments: args };
}

/** Parse Qwen3-Coder style XML: <function=name><parameter=key>value</parameter></function> */
function parseXmlFunction(block: string, toolNames: Set<string>): ToolCall | null {
  const m = block.match(/<function=([\w.-]+)>([\s\S]*?)(?:<\/function>|$)/);
  if (!m || !toolNames.has(m[1])) return null;
  const args: Record<string, any> = {};
  const re = /<parameter=([\w.-]+)>\n?([\s\S]*?)\n?<\/parameter>/g;
  let p: RegExpExecArray | null;
  while ((p = re.exec(m[2]))) {
    const raw = p[2];
    const parsed = /^\s*[[{]/.test(raw) || /^(true|false|null|-?\d+(\.\d+)?)$/.test(raw.trim()) ? lenientJson(raw) : undefined;
    args[p[1]] = parsed !== undefined ? parsed : raw;
  }
  return { id: newToolCallId(), name: m[1], arguments: args };
}

/**
 * Extract tool calls a model wrote as plain text (for models/servers without native tool calling,
 * or when the native parser missed it).
 */
export function extractToolCallsFromText(text: string, toolNames: Set<string>): { calls: ToolCall[]; text: string } {
  const calls: ToolCall[] = [];
  let cleaned = text;
  if (!text || toolNames.size === 0) return { calls, text };

  // 1) <tool_call> ... </tool_call>  (closing tag optional at the end)
  const tagRe = /<tool_call>([\s\S]*?)(?:<\/tool_call>|$)/g;
  let m: RegExpExecArray | null;
  let found = false;
  while ((m = tagRe.exec(text))) {
    const inner = m[1].trim();
    let call: ToolCall | null = null;
    if (inner.startsWith('<function=')) call = parseXmlFunction(inner, toolNames);
    else call = normalizeCall(lenientJson(inner.replace(/^```(?:json)?|```$/g, '').trim()), toolNames);
    if (call) { calls.push(call); found = true; }
  }
  if (found) {
    cleaned = text.replace(/<tool_call>[\s\S]*?(?:<\/tool_call>|$)/g, '').trim();
    return { calls, text: cleaned };
  }

  // 2) bare <function=name> blocks
  if (text.includes('<function=')) {
    const fnRe = /<function=[\w.-]+>[\s\S]*?(?:<\/function>|$)/g;
    while ((m = fnRe.exec(text))) {
      const c = parseXmlFunction(m[0], toolNames);
      if (c) calls.push(c);
    }
    if (calls.length) return { calls, text: text.replace(fnRe, '').trim() };
  }

  // 3) fenced code blocks containing a JSON call
  const fenceRe = /```(?:json|tool_call|tool|javascript)?\s*\n([\s\S]*?)```/g;
  while ((m = fenceRe.exec(text))) {
    const obj = lenientJson(m[1].trim());
    const list = Array.isArray(obj) ? obj : [obj];
    for (const o of list) {
      const c = normalizeCall(o, toolNames);
      if (c) { calls.push(c); cleaned = cleaned.replace(m[0], ''); }
    }
  }
  if (calls.length) return { calls, text: cleaned.trim() };

  // 4) the whole message is a JSON object
  const trimmed = text.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    const c = normalizeCall(lenientJson(trimmed), toolNames);
    if (c) return { calls: [c], text: '' };
  }
  return { calls, text };
}

export function promptToolInstructions(tools: ToolSchema[]): string {
  const list = tools
    .map((t) => `### ${t.name}\n${t.description}\nParameters (JSON schema): ${JSON.stringify(t.parameters)}`)
    .join('\n\n');
  return `# Tools
You can call tools. To call a tool, write EXACTLY this (one block per call, valid JSON):
<tool_call>
{"name": "tool_name", "arguments": {"param": "value"}}
</tool_call>
After writing tool call blocks, STOP and wait: the results will be sent back to you in <tool_result> tags.
When the task is complete, reply normally without any <tool_call> block.

Available tools:

${list}`;
}

/** Convert native tool messages to plain text for prompt-based tool calling. */
export function toPromptModeMessages(messages: ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (const m of messages) {
    if (m.role === 'assistant' && m.tool_calls?.length) {
      const calls = m.tool_calls
        .map((tc) => `<tool_call>\n${JSON.stringify({ name: tc.name, arguments: tc.arguments })}\n</tool_call>`)
        .join('\n');
      out.push({ role: 'assistant', content: [m.content, calls].filter(Boolean).join('\n') });
    } else if (m.role === 'tool') {
      const block = `<tool_result name="${m.name ?? 'tool'}">\n${m.content}\n</tool_result>`;
      const prev = out[out.length - 1];
      if (prev && prev.role === 'user' && prev.content.startsWith('<tool_result')) prev.content += '\n' + block;
      else out.push({ role: 'user', content: block });
    } else {
      out.push({ role: m.role, content: m.content });
    }
  }
  return out;
}
