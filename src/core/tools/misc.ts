import type { ToolDef } from './types';
import { truncateMiddle } from './util';
import type { Todo } from '../types';

function htmlToText(html: string): string {
  let s = html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, '')
    .replace(/<svg[\s\S]*?<\/svg>/gi, '')
    .replace(/<(br|\/p|\/div|\/h\d|\/li|\/tr|\/pre)[^>]*>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n- ')
    .replace(/<h(\d)[^>]*>/gi, (_m, n) => '\n' + '#'.repeat(Number(n)) + ' ')
    .replace(/<[^>]+>/g, '');
  s = s.replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  return s.replace(/[ \t]+/g, ' ').replace(/\n\s*\n\s*\n+/g, '\n\n').trim();
}

export const webFetchTool: ToolDef = {
  name: 'web_fetch',
  kind: 'read',
  description: 'Fetch a web page or URL (documentation, API reference, raw files) and return it as plain text.',
  parameters: {
    type: 'object',
    properties: { url: { type: 'string', description: 'http(s) URL' } },
    required: ['url'],
  },
  label: (a) => String(a.url ?? ''),
  async execute(args, ctx) {
    const url = String(args.url ?? '');
    if (!/^https?:\/\//i.test(url)) return { output: 'Hata: geçerli bir http(s) URL ver.', isError: true };
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 20000);
      ctx.signal.addEventListener('abort', () => ctrl.abort());
      const res = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': 'Mozilla/5.0 LocalCodingAgent' } });
      clearTimeout(t);
      const type = res.headers.get('content-type') ?? '';
      const body = await res.text();
      const text = type.includes('html') ? htmlToText(body) : body;
      return { output: `HTTP ${res.status} ${type}\n\n${truncateMiddle(text, 20000)}`, summary: `HTTP ${res.status}`, isError: !res.ok };
    } catch (e: any) {
      return { output: `Hata: ${e.message}`, isError: true };
    }
  },
};

export const todoTool: ToolDef = {
  name: 'todo_write',
  kind: 'meta',
  description:
    'Create/update your task checklist for multi-step work. Send the FULL list every time. Mark exactly one item in_progress while working, mark items completed as soon as they are done.',
  parameters: {
    type: 'object',
    properties: {
      todos: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            content: { type: 'string' },
            status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] },
          },
          required: ['content', 'status'],
        },
      },
    },
    required: ['todos'],
  },
  label: (a) => `${Array.isArray(a.todos) ? a.todos.length : 0} görev`,
  async execute(args, ctx) {
    let todos: Todo[] = Array.isArray(args.todos) ? args.todos : [];
    todos = todos
      .filter((t: any) => t && (t.content || t.task || t.title))
      .map((t: any) => ({
        content: String(t.content ?? t.task ?? t.title),
        status: ['pending', 'in_progress', 'completed'].includes(t.status) ? t.status : 'pending',
      }));
    ctx.setTodos?.(todos);
    const done = todos.filter((t) => t.status === 'completed').length;
    return { output: `Görev listesi güncellendi (${done}/${todos.length} tamamlandı).`, summary: `${done}/${todos.length}` };
  },
};
