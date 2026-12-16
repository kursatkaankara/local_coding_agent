import fs from 'node:fs/promises';
import fssync from 'node:fs';
import path from 'node:path';
import ignore, { type Ignore } from 'ignore';
import { structuredPatch, createTwoFilesPatch } from 'diff';
import type { ToolItemDiff } from '../types';

export const DEFAULT_IGNORES = [
  'node_modules', '.git', 'dist', 'build', 'out', '.next', '.nuxt', '.svelte-kit', '.turbo', '.cache',
  'coverage', 'target', '.venv', 'venv', 'env', '__pycache__', '.mypy_cache', '.pytest_cache', '.idea',
  '.vscode', '.DS_Store', 'Pods', 'DerivedData', '.gradle', '.dart_tool', '.expo', 'vendor/bundle',
  '*.pyc', '.parcel-cache', '.angular', 'bower_components', '.terraform', '.serverless',
];

export function resolvePath(workspace: string, p: string | undefined): string {
  if (!p || p === '.') return path.resolve(workspace);
  let s = String(p).trim();
  if (s.startsWith('~/')) s = path.join(process.env.HOME || '', s.slice(2));
  return path.isAbsolute(s) ? path.normalize(s) : path.resolve(workspace, s);
}

export function isInside(workspace: string, abs: string): boolean {
  const rel = path.relative(path.resolve(workspace), abs);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function relPath(workspace: string, abs: string): string {
  const rel = path.relative(workspace, abs);
  return isInside(workspace, abs) ? rel || '.' : abs;
}

const ignoreCache = new Map<string, { ig: Ignore; at: number }>();
export function getIgnore(workspace: string): Ignore {
  const cached = ignoreCache.get(workspace);
  if (cached && Date.now() - cached.at < 5000) return cached.ig;
  const ig = ignore().add(DEFAULT_IGNORES);
  try {
    const gi = fssync.readFileSync(path.join(workspace, '.gitignore'), 'utf8');
    ig.add(gi);
  } catch { /* no .gitignore */ }
  ignoreCache.set(workspace, { ig, at: Date.now() });
  return ig;
}

export function isIgnored(workspace: string, abs: string, isDir: boolean): boolean {
  if (!isInside(workspace, abs)) return false;
  let rel = path.relative(workspace, abs).split(path.sep).join('/');
  if (!rel) return false;
  if (isDir) rel += '/';
  try { return getIgnore(workspace).ignores(rel); } catch { return false; }
}

export interface WalkEntry { abs: string; rel: string; isDir: boolean; size: number }

/** Walk directory tree respecting ignore rules. */
export async function walk(
  workspace: string,
  root: string,
  opts: { maxEntries?: number; maxDepth?: number; signal?: AbortSignal } = {},
): Promise<{ entries: WalkEntry[]; truncated: boolean }> {
  const maxEntries = opts.maxEntries ?? 20000;
  const maxDepth = opts.maxDepth ?? 30;
  const entries: WalkEntry[] = [];
  let truncated = false;
  async function rec(dir: string, depth: number) {
    if (truncated || opts.signal?.aborted) return;
    let list: fssync.Dirent[];
    try { list = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    list.sort((a, b) => a.name.localeCompare(b.name));
    for (const d of list) {
      if (entries.length >= maxEntries) { truncated = true; return; }
      const abs = path.join(dir, d.name);
      const isDir = d.isDirectory();
      if (d.isSymbolicLink()) continue;
      if (isIgnored(workspace, abs, isDir)) continue;
      let size = 0;
      if (!isDir) { try { size = (await fs.stat(abs)).size; } catch { continue; } }
      entries.push({ abs, rel: path.relative(workspace, abs).split(path.sep).join('/'), isDir, size });
      if (isDir && depth < maxDepth) await rec(abs, depth + 1);
    }
  }
  await rec(root, 1);
  return { entries, truncated };
}

export function isProbablyBinary(buf: Buffer): boolean {
  const n = Math.min(buf.length, 8000);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

export async function readTextFile(abs: string): Promise<string | null> {
  try { return await fs.readFile(abs, 'utf8'); } catch { return null; }
}

export async function fileExists(abs: string): Promise<boolean> {
  try { await fs.access(abs); return true; } catch { return false; }
}

export function makeDiff(displayPath: string, before: string | null, after: string | null): ToolItemDiff {
  const a = before ?? '';
  const b = after ?? '';
  const sp = structuredPatch(displayPath, displayPath, a, b, '', '', { context: 3 });
  let added = 0;
  let removed = 0;
  for (const h of sp.hunks) for (const l of h.lines) {
    if (l.startsWith('+')) added++;
    else if (l.startsWith('-')) removed++;
  }
  let patch = createTwoFilesPatch(
    before === null ? '/dev/null' : `a/${displayPath}`,
    after === null ? '/dev/null' : `b/${displayPath}`,
    a, b, '', '', { context: 3 },
  );
  patch = patch.split('\n').filter((l) => !l.startsWith('====')).join('\n');
  if (patch.length > 200_000) patch = patch.slice(0, 200_000) + '\n... (diff kısaltıldı)';
  return { path: displayPath, patch, added, removed };
}

/** Keep head and tail of long output. */
export function truncateMiddle(s: string, max: number): string {
  if (s.length <= max) return s;
  const head = Math.floor(max * 0.35);
  const tail = max - head;
  return `${s.slice(0, head)}\n\n... [${s.length - max} karakter kısaltıldı] ...\n\n${s.slice(s.length - tail)}`;
}

export class Mutex {
  private chains = new Map<string, Promise<void>>();
  async lock(key: string): Promise<() => void> {
    const prev = this.chains.get(key) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((r) => (release = r));
    const chain = prev.then(() => next);
    this.chains.set(key, chain);
    await prev;
    return () => {
      release();
      if (this.chains.get(key) === chain) this.chains.delete(key);
    };
  }
}
