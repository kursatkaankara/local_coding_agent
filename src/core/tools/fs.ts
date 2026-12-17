import fs from 'node:fs/promises';
import path from 'node:path';
import picomatch from 'picomatch';
import type { ToolDef, ToolContext } from './types';
import {
  resolvePath, relPath, walk, isProbablyBinary, readTextFile, makeDiff, fileExists, isIgnored,
} from './util';

const MAX_READ_LINES = 600;
const MAX_LINE_LEN = 2000;

export const listDirTool: ToolDef = {
  name: 'list_dir',
  kind: 'read',
  description:
    'List files and folders as a tree (ignores node_modules, .git, build outputs and .gitignore entries). Use to understand project structure.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Directory path, relative to the project root. Default "."' },
      depth: { type: 'integer', description: 'How many levels deep to list (1-5). Default 2.' },
    },
  },
  label: (a) => a.path && a.path !== '.' ? a.path : 'proje kökü',
  async execute(args, ctx) {
    const abs = resolvePath(ctx.workspace, args.path);
    const depth = Math.max(1, Math.min(5, Number(args.depth) || 2));
    let st;
    try { st = await fs.stat(abs); } catch { return { output: `Hata: klasör bulunamadı: ${args.path}`, isError: true }; }
    if (!st.isDirectory()) return { output: `Hata: bu bir klasör değil: ${args.path}`, isError: true };
    const lines: string[] = [];
    let count = 0;
    const LIMIT = 400;
    async function rec(dir: string, level: number, indent: string) {
      let list;
      try { list = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
      list = list.filter((d) => !isIgnored(ctx.workspace, path.join(dir, d.name), d.isDirectory()));
      list.sort((a, b) => (a.isDirectory() === b.isDirectory() ? a.name.localeCompare(b.name) : a.isDirectory() ? -1 : 1));
      for (const d of list) {
        if (count >= LIMIT) return;
        count++;
        if (d.isDirectory()) {
          if (level < depth) {
            lines.push(`${indent}${d.name}/`);
            await rec(path.join(dir, d.name), level + 1, indent + '  ');
          } else {
            let n = 0;
            try { n = (await fs.readdir(path.join(dir, d.name))).length; } catch { /* ignore */ }
            lines.push(`${indent}${d.name}/ (${n} öğe)`);
          }
        } else {
          lines.push(`${indent}${d.name}`);
        }
      }
    }
    await rec(abs, 1, '');
    if (count >= LIMIT) lines.push(`... (liste ${LIMIT} öğede kesildi; daha dar bir yol kullan)`);
    return { output: lines.length ? lines.join('\n') : '(boş klasör)', summary: `${count} öğe` };
  },
};

export const readFileTool: ToolDef = {
  name: 'read_file',
  kind: 'read',
  description:
    `Read a text file. Returns lines prefixed with line numbers ("12| code"). Reads at most ${MAX_READ_LINES} lines per call; use offset/limit for large files. Always read a file before editing it.`,
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'File path relative to the project root' },
      offset: { type: 'integer', description: '1-based line number to start reading from (optional)' },
      limit: { type: 'integer', description: `Number of lines to read (optional, max ${MAX_READ_LINES})` },
    },
    required: ['path'],
  },
  label: (a) => String(a.path ?? ''),
  async execute(args, ctx) {
    const abs = resolvePath(ctx.workspace, args.path);
    let buf: Buffer;
    try {
      const st = await fs.stat(abs);
      if (st.isDirectory()) return { output: `Hata: ${args.path} bir klasör. list_dir kullan.`, isError: true };
      if (st.size > 5_000_000) return { output: `Hata: dosya çok büyük (${st.size} bayt).`, isError: true };
      buf = await fs.readFile(abs);
    } catch {
      return { output: `Hata: dosya bulunamadı: ${args.path}`, isError: true };
    }
    if (isProbablyBinary(buf)) return { output: `(${args.path} ikili bir dosya, ${buf.length} bayt)` };
    const all = buf.toString('utf8').split('\n');
    const offset = Math.max(1, Number(args.offset) || 1);
    const limit = Math.max(1, Math.min(MAX_READ_LINES, Number(args.limit) || MAX_READ_LINES));
    const slice = all.slice(offset - 1, offset - 1 + limit);
    const width = String(offset + slice.length).length;
    const body = slice
      .map((l, i) => `${String(offset + i).padStart(width)}| ${l.length > MAX_LINE_LEN ? l.slice(0, MAX_LINE_LEN) + '…' : l}`)
      .join('\n');
    const end = offset + slice.length - 1;
    let note = '';
    if (end < all.length) note = `\n\n(Dosya ${all.length} satır; ${offset}-${end} arası gösterildi. Devamı için offset=${end + 1} kullan.)`;
    if (all.length === 1 && all[0] === '') return { output: '(boş dosya)', summary: 'boş' };
    return { output: body + note, summary: `${slice.length} satır` };
  },
};

async function writeWithCheckpoint(ctx: ToolContext, abs: string, content: string) {
  await ctx.recordOriginal(abs);
  await fs.mkdir(path.dirname(abs), { recursive: true });
  await fs.writeFile(abs, content, 'utf8');
}

export const writeFileTool: ToolDef = {
  name: 'write_file',
  kind: 'write',
  description:
    'Create a new file or completely overwrite an existing file with the given content. Parent folders are created automatically. For small changes to existing files prefer edit_file.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'File path relative to the project root' },
      content: { type: 'string', description: 'The full content of the file' },
    },
    required: ['path', 'content'],
  },
  label: (a) => String(a.path ?? ''),
  async preview(args, ctx) {
    const abs = resolvePath(ctx.workspace, args.path);
    const before = await readTextFile(abs);
    return { diff: makeDiff(relPath(ctx.workspace, abs), before, String(args.content ?? '')) };
  },
  async execute(args, ctx) {
    if (typeof args.path !== 'string' || !args.path.trim()) return { output: 'Hata: path gerekli.', isError: true };
    const abs = resolvePath(ctx.workspace, args.path);
    const content = typeof args.content === 'string' ? args.content : JSON.stringify(args.content ?? '', null, 2);
    const unlock = await ctx.lockFile(abs);
    try {
      const before = await readTextFile(abs);
      await writeWithCheckpoint(ctx, abs, content);
      const diff = makeDiff(relPath(ctx.workspace, abs), before, content);
      const lines = content.split('\n').length;
      return {
        output: before === null ? `Dosya oluşturuldu: ${args.path} (${lines} satır)` : `Dosya güncellendi: ${args.path} (+${diff.added} -${diff.removed})`,
        summary: before === null ? `yeni, ${lines} satır` : `+${diff.added} -${diff.removed}`,
        diff,
      };
    } finally { unlock(); }
  },
};

/** Find old_string in content; falls back to whitespace-insensitive line matching. */
export function applyEdit(content: string, oldStr: string, newStr: string, replaceAll: boolean):
  { ok: true; result: string; count: number; fuzzy: boolean } | { ok: false; error: string } {
  if (oldStr === '') return { ok: false, error: 'old_string boş olamaz. Yeni dosya için write_file kullan.' };
  if (oldStr === newStr) return { ok: false, error: 'old_string ve new_string aynı.' };
  const count = content.split(oldStr).length - 1;
  if (count === 1 || (count > 1 && replaceAll)) {
    return { ok: true, result: content.split(oldStr).join(newStr), count, fuzzy: false };
  }
  if (count > 1) {
    return { ok: false, error: `old_string dosyada ${count} kez geçiyor. Daha fazla çevre satır ekleyerek benzersiz yap ya da replace_all=true kullan.` };
  }
  // Fuzzy: compare trimmed lines
  const cLines = content.split('\n');
  const oLines = oldStr.replace(/\n+$/, '').split('\n');
  while (oLines.length && oLines[0].trim() === '') oLines.shift();
  if (!oLines.length) return { ok: false, error: 'old_string bulunamadı.' };
  const norm = (s: string) => s.trim().replace(/\s+/g, ' ');
  const target = oLines.map(norm);
  const matches: number[] = [];
  for (let i = 0; i + target.length <= cLines.length; i++) {
    let ok = true;
    for (let j = 0; j < target.length; j++) {
      if (norm(cLines[i + j]) !== target[j]) { ok = false; break; }
    }
    if (ok) matches.push(i);
  }
  if (matches.length === 1 || (matches.length > 1 && replaceAll)) {
    const indentOf = (s: string) => s.match(/^\s*/)?.[0] ?? '';
    let out = cLines.slice();
    for (const start of matches.slice().reverse()) {
      const fileIndent = indentOf(cLines[start]);
      const oldIndent = indentOf(oLines[0]);
      const nLines = newStr.replace(/\n+$/, '').split('\n').map((l) => {
        if (l.trim() === '') return l;
        if (oldIndent && l.startsWith(oldIndent)) return fileIndent + l.slice(oldIndent.length);
        if (!oldIndent) return fileIndent + l;
        return l;
      });
      out = [...out.slice(0, start), ...(newStr === '' ? [] : nLines), ...out.slice(start + target.length)];
    }
    return { ok: true, result: out.join('\n'), count: matches.length, fuzzy: true };
  }
  if (matches.length > 1) return { ok: false, error: `old_string (boşluklar yok sayılınca) ${matches.length} kez eşleşiyor; daha fazla bağlam ekle.` };
  // Help the model: show the most similar region
  const first = norm(oLines[0]);
  let hint = '';
  if (first) {
    const idx = cLines.findIndex((l) => norm(l).includes(first) || (first.length > 8 && first.includes(norm(l)) && norm(l).length > 8));
    if (idx >= 0) {
      const s = Math.max(0, idx - 2);
      hint = '\nEn yakın bölge:\n' + cLines.slice(s, s + oLines.length + 4).map((l, i) => `${s + i + 1}| ${l}`).join('\n');
    }
  }
  return { ok: false, error: `old_string dosyada bulunamadı. Dosyayı read_file ile tekrar oku ve metni birebir kopyala.${hint}` };
}

export const editFileTool: ToolDef = {
  name: 'edit_file',
  kind: 'write',
  description:
    'Edit an existing file by replacing an exact text snippet (old_string) with new text (new_string). old_string must match the file exactly (copy it from read_file output WITHOUT the line number prefix) and be unique; include a few surrounding lines to make it unique. Use replace_all to replace every occurrence.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'File path relative to the project root' },
      old_string: { type: 'string', description: 'Exact existing text to replace' },
      new_string: { type: 'string', description: 'Replacement text' },
      replace_all: { type: 'boolean', description: 'Replace all occurrences (default false)' },
    },
    required: ['path', 'old_string', 'new_string'],
  },
  label: (a) => String(a.path ?? ''),
  async preview(args, ctx) {
    const abs = resolvePath(ctx.workspace, args.path);
    const before = await readTextFile(abs);
    if (before === null) return { detail: 'Dosya bulunamadı' };
    const r = applyEdit(before, String(args.old_string ?? ''), String(args.new_string ?? ''), !!args.replace_all);
    if (!r.ok) return { detail: r.error };
    return { diff: makeDiff(relPath(ctx.workspace, abs), before, r.result) };
  },
  async execute(args, ctx) {
    const abs = resolvePath(ctx.workspace, args.path);
    const unlock = await ctx.lockFile(abs);
    try {
      const before = await readTextFile(abs);
      if (before === null) return { output: `Hata: dosya bulunamadı: ${args.path}. Yeni dosya için write_file kullan.`, isError: true };
      const r = applyEdit(before, String(args.old_string ?? ''), String(args.new_string ?? ''), !!args.replace_all);
      if (!r.ok) return { output: `Hata: ${r.error}`, isError: true };
      await writeWithCheckpoint(ctx, abs, r.result);
      const diff = makeDiff(relPath(ctx.workspace, abs), before, r.result);
      return {
        output: `Düzenlendi: ${args.path} (${r.count} değişiklik, +${diff.added} -${diff.removed})${r.fuzzy ? ' [boşluk farkları tolere edildi]' : ''}`,
        summary: `+${diff.added} -${diff.removed}`,
        diff,
      };
    } finally { unlock(); }
  },
};

export const deleteFileTool: ToolDef = {
  name: 'delete_file',
  kind: 'write',
  description: 'Delete a file (not folders).',
  parameters: {
    type: 'object',
    properties: { path: { type: 'string', description: 'File path relative to the project root' } },
    required: ['path'],
  },
  label: (a) => String(a.path ?? ''),
  async preview(args, ctx) {
    const abs = resolvePath(ctx.workspace, args.path);
    const before = await readTextFile(abs);
    return { diff: makeDiff(relPath(ctx.workspace, abs), before, null) };
  },
  async execute(args, ctx) {
    const abs = resolvePath(ctx.workspace, args.path);
    const unlock = await ctx.lockFile(abs);
    try {
      const st = await fs.stat(abs).catch(() => null);
      if (!st) return { output: `Hata: dosya bulunamadı: ${args.path}`, isError: true };
      if (st.isDirectory()) return { output: 'Hata: klasörler silinemez (sadece dosya).', isError: true };
      const before = await readTextFile(abs);
      await ctx.recordOriginal(abs);
      await fs.unlink(abs);
      return { output: `Silindi: ${args.path}`, summary: 'silindi', diff: makeDiff(relPath(ctx.workspace, abs), before, null) };
    } finally { unlock(); }
  },
};

export const globTool: ToolDef = {
  name: 'glob',
  kind: 'read',
  description: 'Find files by glob pattern, e.g. "src/**/*.ts" or "**/package.json". Returns matching file paths.',
  parameters: {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: 'Glob pattern' },
      path: { type: 'string', description: 'Directory to search in (default: project root)' },
    },
    required: ['pattern'],
  },
  label: (a) => String(a.pattern ?? ''),
  normalizeArgs(a) {
    // {"path": "src/**/*.js"} without a pattern: the glob was put in the wrong field.
    if ((a.pattern === undefined || a.pattern === null || a.pattern === '') && typeof a.path === 'string' && /[*?[{]/.test(a.path)) {
      return { ...a, pattern: a.path, path: undefined };
    }
    return a;
  },
  async execute(args, ctx) {
    const root = resolvePath(ctx.workspace, args.path);
    try {
      if (!(await fs.stat(root)).isDirectory()) return { output: `Hata: bu bir klasör değil: ${args.path}`, isError: true };
    } catch {
      return { output: `Hata: klasör bulunamadı: ${args.path}. path vermeden (proje kökünden) aramayı dene.`, isError: true };
    }
    let pattern = String(args.pattern ?? '**/*').trim() || '**/*';
    // Small models often write absolute or "/"-prefixed patterns: make them relative to the search root.
    if (path.isAbsolute(pattern) && (pattern === root || pattern.startsWith(root + '/'))) pattern = pattern.slice(root.length);
    pattern = pattern.replace(/^(\.\/|\/)+/, '');
    if (!pattern) pattern = '**/*';
    if (!pattern.includes('/') && !pattern.startsWith('**')) pattern = '**/' + pattern;
    const isMatch = picomatch(pattern, { dot: true, nocase: true });
    const { entries } = await walk(ctx.workspace, root, { signal: ctx.signal });
    const out: string[] = [];
    for (const e of entries) {
      if (e.isDir) continue;
      const relToRoot = path.relative(root, e.abs).split(path.sep).join('/');
      if (isMatch(relToRoot)) out.push(e.rel);
      if (out.length >= 300) break;
    }
    if (!out.length) return { output: 'Eşleşen dosya yok.', summary: '0 dosya' };
    return { output: out.join('\n') + (out.length >= 300 ? '\n... (300 sonuçta kesildi)' : ''), summary: `${out.length} dosya` };
  },
};

export const grepTool: ToolDef = {
  name: 'grep',
  kind: 'read',
  description:
    'Search file contents with a regular expression (JavaScript regex syntax). Returns "path:line: text" matches. Use to find definitions, usages, strings.',
  parameters: {
    type: 'object',
    properties: {
      pattern: { type: 'string', description: 'Regex pattern to search for' },
      path: { type: 'string', description: 'File or directory to search (default: project root)' },
      include: { type: 'string', description: 'Only search files matching this glob, e.g. "*.ts"' },
      ignore_case: { type: 'boolean', description: 'Case insensitive search' },
    },
    required: ['pattern'],
  },
  label: (a) => String(a.pattern ?? '') + (a.include ? `  (${a.include})` : ''),
  async execute(args, ctx) {
    let re: RegExp;
    try { re = new RegExp(String(args.pattern ?? ''), args.ignore_case ? 'i' : ''); } catch (e: any) {
      try { re = new RegExp(String(args.pattern).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), args.ignore_case ? 'i' : ''); } catch {
        return { output: `Hata: geçersiz regex: ${e.message}`, isError: true };
      }
    }
    const root = resolvePath(ctx.workspace, args.path);
    const st = await fs.stat(root).catch(() => null);
    if (!st) return { output: `Hata: yol bulunamadı: ${args.path}`, isError: true };
    let files: { abs: string; rel: string; size: number }[];
    if (st.isFile()) files = [{ abs: root, rel: relPath(ctx.workspace, root), size: st.size }];
    else files = (await walk(ctx.workspace, root, { signal: ctx.signal })).entries.filter((e) => !e.isDir);
    let inc: ((s: string) => boolean) | null = null;
    if (args.include) {
      const g = String(args.include);
      inc = picomatch(g.includes('/') ? g : `**/${g}`, { dot: true, nocase: true });
    }
    const results: string[] = [];
    let fileCount = 0;
    const MAX = 150;
    for (const f of files) {
      if (ctx.signal.aborted) break;
      if (inc && !inc(f.rel)) continue;
      if (f.size > 1_500_000) continue;
      let buf: Buffer;
      try { buf = await fs.readFile(f.abs); } catch { continue; }
      if (isProbablyBinary(buf)) continue;
      const lines = buf.toString('utf8').split('\n');
      let hit = false;
      for (let i = 0; i < lines.length; i++) {
        if (re.test(lines[i])) {
          hit = true;
          const l = lines[i].length > 250 ? lines[i].slice(0, 250) + '…' : lines[i];
          results.push(`${f.rel}:${i + 1}: ${l.trim()}`);
          if (results.length >= MAX) break;
        }
      }
      if (hit) fileCount++;
      if (results.length >= MAX) break;
    }
    if (!results.length) return { output: 'Eşleşme bulunamadı.', summary: '0 eşleşme' };
    return {
      output: results.join('\n') + (results.length >= MAX ? `\n... (${MAX} sonuçta kesildi; aramayı daralt)` : ''),
      summary: `${results.length} eşleşme, ${fileCount} dosya`,
    };
  },
};

export { fileExists };
