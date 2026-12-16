import type { ApprovalDecision, Settings, Todo, ToolItemDiff } from '../types';
import type { ProcessManager } from './shell';

export interface ApprovalAsk {
  tool: string;
  args: Record<string, any>;
  title: string;
  detail?: string;
  diff?: ToolItemDiff;
  dangerous?: boolean;
}

export interface ToolContext {
  workspace: string;
  sessionId: string;
  agentId: string | null;
  signal: AbortSignal;
  settings: Settings;
  processes: ProcessManager;
  /** Called before a file is modified; records original content for undo. */
  recordOriginal(absPath: string): Promise<void>;
  /** Serializes writes to the same file across parallel agents. */
  lockFile(absPath: string): Promise<() => void>;
  setTodos?(todos: Todo[]): void;
  /** Stream partial output (e.g. command output) to the UI. */
  onProgress?(text: string): void;
}

export interface ToolResult {
  output: string;
  summary?: string;
  diff?: ToolItemDiff;
  isError?: boolean;
}

export type ToolKind = 'read' | 'write' | 'exec' | 'meta';

export interface ToolDef {
  name: string;
  kind: ToolKind;
  description: string;
  parameters: Record<string, any>;
  /** Short human readable label for UI */
  label(args: Record<string, any>): string;
  /** Preview used for approval prompts (e.g. diff of a pending edit) */
  preview?(args: Record<string, any>, ctx: ToolContext): Promise<{ diff?: ToolItemDiff; detail?: string }>;
  execute(args: Record<string, any>, ctx: ToolContext): Promise<ToolResult>;
}

export type { ApprovalDecision };
