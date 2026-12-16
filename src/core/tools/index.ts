import type { PermissionMode } from '../types';
import type { ToolDef } from './types';
import { listDirTool, readFileTool, writeFileTool, editFileTool, deleteFileTool, globTool, grepTool } from './fs';
import { runCommandTool, processStatusTool, isDangerousCommand, isSafeCommand } from './shell';
import { webFetchTool, todoTool } from './misc';
import { resolvePath, isInside } from './util';

export * from './types';

export const ALL_TOOLS: Record<string, ToolDef> = Object.fromEntries(
  [listDirTool, readFileTool, globTool, grepTool, writeFileTool, editFileTool, deleteFileTool, runCommandTool,
    processStatusTool, webFetchTool, todoTool].map((t) => [t.name, t]),
);

export const READ_TOOLS = ['list_dir', 'read_file', 'glob', 'grep'];
export const WRITE_TOOLS = ['write_file', 'edit_file', 'delete_file'];
export const EXEC_TOOLS = ['run_command', 'process_status'];

export function pickTools(names: string[]): ToolDef[] {
  return names.map((n) => ALL_TOOLS[n]).filter(Boolean);
}

export type PermissionVerdict = { action: 'allow' } | { action: 'ask'; dangerous?: boolean; reason: string } | { action: 'deny'; reason: string };

export function checkPermission(
  tool: ToolDef,
  args: Record<string, any>,
  mode: PermissionMode,
  workspace: string,
  alwaysAllowed: Set<string>,
): PermissionVerdict {
  if (tool.kind === 'meta') return { action: 'allow' };
  if (tool.name === 'web_fetch') return { action: 'allow' };
  const pathArg = args.path ?? args.file ?? undefined;
  const outside = pathArg !== undefined && !isInside(workspace, resolvePath(workspace, String(pathArg)));

  if (tool.kind === 'read') {
    if (outside && mode !== 'yolo' && !alwaysAllowed.has(`${tool.name}:outside`)) {
      return { action: 'ask', reason: 'Proje klasörü dışındaki bir yolu okumak istiyor' };
    }
    return { action: 'allow' };
  }
  if (tool.kind === 'write') {
    if (outside) return { action: 'ask', dangerous: true, reason: 'Proje klasörü DIŞINDA dosya değiştirmek istiyor' };
    if (mode === 'ask' && !alwaysAllowed.has(tool.name) && !alwaysAllowed.has('write')) {
      return { action: 'ask', reason: 'Dosya değişikliği onayı' };
    }
    return { action: 'allow' };
  }
  if (tool.kind === 'exec') {
    if (tool.name === 'process_status') return { action: 'allow' };
    const cmd = String(args.command ?? '');
    if (isDangerousCommand(cmd)) return { action: 'ask', dangerous: true, reason: 'Potansiyel olarak tehlikeli komut' };
    if (mode === 'yolo') return { action: 'allow' };
    if (isSafeCommand(cmd)) return { action: 'allow' };
    const first = cmd.trim().split(/\s+/)[0];
    if (alwaysAllowed.has(`cmd:${first}`) || alwaysAllowed.has('exec')) return { action: 'allow' };
    return { action: 'ask', reason: 'Komut çalıştırma onayı' };
  }
  return { action: 'allow' };
}

/** Key stored when the user picks "always allow" for this kind of call. */
export function alwaysKey(tool: ToolDef, args: Record<string, any>): string {
  if (tool.kind === 'exec') return `cmd:${String(args.command ?? '').trim().split(/\s+/)[0]}`;
  if (tool.kind === 'write') return 'write';
  if (tool.kind === 'read') return `${tool.name}:outside`;
  return tool.name;
}
