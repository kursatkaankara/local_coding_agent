// Shared types between core, server and renderer.

export type Role = 'system' | 'user' | 'assistant' | 'tool';

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, any>;
}

export interface ChatMessage {
  role: Role;
  content: string;
  thinking?: string;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  /** tool name for role=tool */
  name?: string;
}

export type PermissionMode = 'ask' | 'auto-edit' | 'yolo';
export type AgentMode = 'agent' | 'ultra';
export type ProviderKind = 'ollama' | 'openai';

export interface Settings {
  provider: ProviderKind;
  baseUrl: string;
  apiKey: string;
  model: string;
  workerModel: string;
  contextLength: number;
  temperature: number;
  think: 'auto' | 'on' | 'off';
  maxParallelAgents: number;
  maxSteps: number;
  permissionMode: PermissionMode;
  defaultMode: AgentMode;
  sandboxCommands: boolean;
  commandTimeoutSec: number;
  /** Ollama keep_alive: how long a model stays in memory after the last request. */
  keepAlive: string;
  /** Unload the models this app used from the LLM server when the app quits. */
  unloadOnQuit: boolean;
  maxFixRounds: number;
  toolMode: 'auto' | 'native' | 'prompt';
  setupDone: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  provider: 'ollama',
  baseUrl: 'http://127.0.0.1:11434',
  apiKey: '',
  model: '',
  workerModel: '',
  contextLength: 32768,
  temperature: 0.3,
  think: 'auto',
  maxParallelAgents: 2,
  maxSteps: 40,
  permissionMode: 'auto-edit',
  defaultMode: 'agent',
  sandboxCommands: false,
  commandTimeoutSec: 180,
  keepAlive: '10m',
  unloadOnQuit: true,
  maxFixRounds: 2,
  toolMode: 'auto',
  setupDone: false,
};

export type AgentRole = 'main' | 'planner' | 'explorer' | 'coder' | 'reviewer';
export type AgentStatus = 'queued' | 'running' | 'done' | 'error' | 'stopped';

export interface ToolItemDiff {
  path: string;
  patch: string;
  added: number;
  removed: number;
}

export type UIItem =
  | { type: 'user'; id: string; text: string; turnId: string; mode: AgentMode; ts: number }
  | { type: 'assistant'; id: string; text: string; thinking?: string; ts: number }
  | {
      type: 'tool';
      id: string;
      name: string;
      args: Record<string, any>;
      status: 'running' | 'done' | 'error' | 'denied' | 'approval';
      result?: string;
      summary?: string;
      diff?: ToolItemDiff;
      approvalId?: string;
      ts: number;
    }
  | { type: 'agents'; id: string; agentIds: string[]; title: string; ts: number }
  | { type: 'phase'; id: string; phase: 'plan' | 'execute' | 'review' | 'fix' | 'summary'; label: string; ts: number }
  | { type: 'plan'; id: string; plan: Plan; ts: number }
  | { type: 'review'; id: string; review: Review; ts: number }
  | { type: 'error'; id: string; text: string; ts: number }
  | { type: 'notice'; id: string; text: string; ts: number }
  | {
      type: 'turn-end';
      id: string;
      turnId: string;
      changedFiles: string[];
      reverted?: boolean;
      durationMs: number;
      ts: number;
    };

export interface AgentInfo {
  id: string;
  parentId: string | null;
  role: AgentRole;
  title: string;
  task: string;
  status: AgentStatus;
  model: string;
  items: UIItem[];
  result?: string;
  startedAt?: number;
  endedAt?: number;
  activity?: string;
  tokens?: number;
}

export interface PlanTask {
  id: string;
  title: string;
  agent: 'coder' | 'explorer' | 'reviewer';
  instructions: string;
  files: string[];
  depends_on: string[];
  status?: 'pending' | 'running' | 'done' | 'error';
  agentId?: string;
}

export interface Plan {
  summary: string;
  tasks: PlanTask[];
  verification: string[];
}

export interface Review {
  approved: boolean;
  summary: string;
  issues: { title: string; details: string; files: string[] }[];
}

export interface Todo {
  content: string;
  status: 'pending' | 'in_progress' | 'completed';
}

export interface Checkpoint {
  turnId: string;
  /** original content of files before the turn modified them (null = file did not exist) */
  files: Record<string, string | null>;
  reverted?: boolean;
}

export interface SessionMeta {
  id: string;
  title: string;
  workspace: string;
  createdAt: number;
  updatedAt: number;
}

export interface SessionData extends SessionMeta {
  rootMessages: ChatMessage[];
  items: UIItem[];
  agents: Record<string, AgentInfo>;
  todos: Todo[];
  checkpoints: Checkpoint[];
  contextTokens?: number;
}

export interface ApprovalRequest {
  id: string;
  sessionId: string;
  agentId: string | null;
  itemId: string;
  tool: string;
  args: Record<string, any>;
  title: string;
  detail?: string;
  diff?: ToolItemDiff;
  dangerous?: boolean;
}

export type ApprovalDecision = { allow: boolean; always?: boolean; feedback?: string };

/** Events pushed from core to UI */
export type CoreEvent =
  | { type: 'item.add'; sessionId: string; agentId: string | null; item: UIItem }
  | { type: 'item.update'; sessionId: string; agentId: string | null; itemId: string; patch: Partial<UIItem>; append?: { text?: string; thinking?: string } }
  | { type: 'agent.add'; sessionId: string; agent: AgentInfo }
  | { type: 'agent.update'; sessionId: string; agentId: string; patch: Partial<AgentInfo> }
  | { type: 'session.status'; sessionId: string; running: boolean; phase?: string; contextTokens?: number }
  | { type: 'session.meta'; meta: SessionMeta }
  | { type: 'todos'; sessionId: string; todos: Todo[] }
  | { type: 'approval.request'; request: ApprovalRequest }
  | { type: 'approval.resolved'; id: string }
  | { type: 'pull.progress'; model: string; status: string; completed?: number; total?: number; done?: boolean; error?: string }
  | { type: 'settings'; settings: Settings };
