import { jsonrepair } from 'jsonrepair';
import type { AgentInfo, AgentRole, PermissionMode, Plan, PlanTask, Review } from './types';
import { AgentRunner, AbortError, type AgentRuntime } from './agent';
import { ALL_TOOLS, pickTools, type ToolDef } from './tools';
import { systemPrompt } from './prompts';
import { truncateMiddle } from './tools/util';
import { uid, Semaphore } from './util';

export interface TeamRuntime extends AgentRuntime {
  addAgent(info: AgentInfo): void;
  updateAgent(id: string, patch: Partial<AgentInfo>): void;
  semaphore: Semaphore;
  permissionMode: PermissionMode;
  signal: AbortSignal;
  turnChangedFiles(): string[];
  setPhase(text: string): void;
  userRequest: string;
}

const READ = ['list_dir', 'read_file', 'glob', 'grep'];

export function toolsForRole(role: AgentRole, rt: TeamRuntime): ToolDef[] {
  switch (role) {
    case 'explorer':
      return pickTools([...READ, 'web_fetch']);
    case 'coder':
      return pickTools([...READ, 'write_file', 'edit_file', 'delete_file', 'run_command', 'process_status', 'web_fetch']);
    case 'reviewer':
      return [...pickTools([...READ, 'run_command', 'process_status']), submitReviewTool];
    case 'planner':
      return [...pickTools([...READ, 'web_fetch']), submitPlanTool(rt)];
    case 'main':
    default:
      return [...Object.values(ALL_TOOLS), delegateTool(rt)];
  }
}

// ---------------------------------------------------------------- sub-agents

export function createAgent(rt: TeamRuntime, o: { role: AgentRole; title: string; task: string; parentId?: string | null }): string {
  const id = uid();
  rt.addAgent({
    id,
    parentId: o.parentId ?? null,
    role: o.role,
    title: o.title,
    task: o.task,
    status: 'queued',
    model: rt.settings.workerModel || rt.settings.model,
    items: [],
  });
  return id;
}

export interface SubAgentResult {
  agentId: string;
  status: 'done' | 'error' | 'stopped';
  report: string;
  terminal?: { name: string; args: Record<string, any> };
}

export async function runAgent(rt: TeamRuntime, agentId: string, role: AgentRole, task: string): Promise<SubAgentResult> {
  let release: (() => void) | null = null;
  try {
    release = await rt.semaphore.acquire(rt.signal);
  } catch {
    rt.updateAgent(agentId, { status: 'stopped', endedAt: Date.now() });
    return { agentId, status: 'stopped', report: 'Stopped before starting.' };
  }
  rt.updateAgent(agentId, { status: 'running', startedAt: Date.now(), task });
  const model = rt.settings.workerModel || rt.settings.model;
  const runner = new AgentRunner({
    rt,
    agentId,
    role,
    model,
    system: systemPrompt(role, rt.workspace),
    tools: toolsForRole(role, rt),
    messages: [{ role: 'user', content: task }],
    maxSteps: rt.settings.maxSteps,
    signal: rt.signal,
    permissionMode: rt.permissionMode,
    terminalTools: role === 'reviewer' ? ['submit_review'] : undefined,
    requireTerminal: role === 'reviewer',
  });
  try {
    const out = await runner.run();
    let report = out.text || '(rapor yok)';
    if (out.terminal?.name === 'submit_review') report = formatReview(normalizeReview(out.terminal.args, out.text));
    if (out.reason === 'max_steps') report += '\n\n(Note: this agent hit its step limit before finishing.)';
    rt.updateAgent(agentId, { status: 'done', endedAt: Date.now(), result: report });
    return { agentId, status: 'done', report, terminal: out.terminal };
  } catch (e: any) {
    if (e instanceof AbortError || rt.signal.aborted) {
      rt.updateAgent(agentId, { status: 'stopped', endedAt: Date.now() });
      return { agentId, status: 'stopped', report: 'Stopped by user.' };
    }
    const msg = `Error: ${e?.message ?? String(e)}`;
    rt.updateAgent(agentId, { status: 'error', endedAt: Date.now(), result: msg });
    return { agentId, status: 'error', report: msg };
  } finally {
    release?.();
  }
}

function asArray(v: any): any[] {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string') {
    const s = v.trim();
    if (s.startsWith('[') || s.startsWith('{')) {
      try { const p = JSON.parse(jsonrepair(s)); return Array.isArray(p) ? p : [p]; } catch { /* ignore */ }
    }
    return s ? s.split(/\n|,/).map((x) => x.trim()).filter(Boolean) : [];
  }
  if (v && typeof v === 'object') return [v];
  return [];
}

// ---------------------------------------------------------------- delegate (agent mode)

export function delegateTool(rt: TeamRuntime): ToolDef {
  return {
    name: 'delegate',
    kind: 'meta',
    description:
      'Run one or more sub-agents. Tasks in one call run in parallel (each sub-agent has its own fresh context and only sees your instructions). agent types: "explorer" (read-only investigation, returns findings), "coder" (implements changes in specific files), "reviewer" (runs build/tests and reviews code, no edits). Returns each sub-agent\'s report.',
    parameters: {
      type: 'object',
      properties: {
        tasks: {
          type: 'array',
          description: 'Sub-agent tasks to run in parallel',
          items: {
            type: 'object',
            properties: {
              agent: { type: 'string', enum: ['explorer', 'coder', 'reviewer'] },
              title: { type: 'string', description: 'Short title (3-6 words)' },
              instructions: { type: 'string', description: 'Complete, self-contained instructions incl. file paths' },
            },
            required: ['agent', 'instructions'],
          },
        },
      },
      required: ['tasks'],
    },
    label: (a) => `${asArray(a.tasks).length} alt ajan`,
    async execute(args) {
      let tasks = asArray(args.tasks);
      if (!tasks.length && (args.instructions || args.task)) tasks = [args];
      tasks = tasks.slice(0, 6).filter((t) => t && (t.instructions || t.task || t.prompt));
      if (!tasks.length) return { output: 'Error: provide tasks: [{agent, title, instructions}]', isError: true };
      const prepared = tasks.map((t: any) => {
        const role: AgentRole = ['explorer', 'coder', 'reviewer'].includes(t.agent) ? t.agent : 'explorer';
        const instructions = String(t.instructions ?? t.task ?? t.prompt);
        const title = String(t.title ?? instructions.split('\n')[0].slice(0, 50));
        const text = `${instructions}\n\n---\nContext - the user's overall request to the lead agent:\n"""${truncateMiddle(rt.userRequest, 3000)}"""` +
          (role === 'reviewer' ? '\n\nWhen finished, call submit_review with your verdict.' : '');
        const id = createAgent(rt, { role, title, task: text, parentId: null });
        return { id, role, title, text };
      });
      rt.addItem(null, { type: 'agents', id: uid(), agentIds: prepared.map((p) => p.id), title: 'Alt ajanlar', ts: Date.now() });
      rt.setPhase(`${prepared.length} alt ajan çalışıyor`);
      const results = await Promise.all(prepared.map((p) => runAgent(rt, p.id, p.role, p.text)));
      rt.setPhase('');
      if (rt.signal.aborted) throw new AbortError();
      const out = results.map((r, i) => {
        let rep = r.report;
        if (r.terminal?.name === 'submit_review') rep = formatReview(normalizeReview(r.terminal.args, r.report));
        return `## [${i + 1}] ${prepared[i].title} (${prepared[i].role}) - ${r.status}\n${truncateMiddle(rep, 6000)}`;
      }).join('\n\n');
      return { output: out, summary: `${results.filter((r) => r.status === 'done').length}/${results.length} tamamlandı` };
    },
  };
}

// ---------------------------------------------------------------- review

export const submitReviewTool: ToolDef = {
  name: 'submit_review',
  kind: 'meta',
  description: 'Submit your final review verdict. approved=true only if the work is complete and working.',
  parameters: {
    type: 'object',
    properties: {
      approved: { type: 'boolean' },
      summary: { type: 'string', description: 'Short summary of what you checked and the result' },
      issues: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            details: { type: 'string', description: 'What is wrong and how to fix it' },
            files: { type: 'array', items: { type: 'string' } },
          },
          required: ['title', 'details'],
        },
      },
    },
    required: ['approved', 'summary'],
  },
  label: (a) => (a.approved === true || a.approved === 'true' ? 'onaylandı' : 'sorunlar bulundu'),
  async execute(args) {
    return { output: 'Review submitted.', summary: args.approved === true || args.approved === 'true' ? 'onay' : 'sorun var' };
  },
};

export function normalizeReview(args: Record<string, any> | undefined, fallbackText = ''): Review {
  if (!args) return { approved: true, summary: fallbackText || 'İnceleme raporu yok.', issues: [] };
  const issues = asArray(args.issues)
    .map((i: any) => (typeof i === 'string' ? { title: i.slice(0, 80), details: i, files: [] } : {
      title: String(i.title ?? i.issue ?? i.description ?? 'Sorun').slice(0, 120),
      details: String(i.details ?? i.description ?? i.fix ?? i.title ?? ''),
      files: asArray(i.files ?? i.file).map(String),
    }))
    .filter((i) => i.title || i.details);
  let approved = args.approved === true || String(args.approved).toLowerCase() === 'true';
  if (!approved && !issues.length) approved = true;
  return { approved, summary: String(args.summary ?? fallbackText ?? ''), issues };
}

function formatReview(r: Review): string {
  const lines = [`Verdict: ${r.approved ? 'APPROVED' : 'CHANGES NEEDED'}`, r.summary];
  r.issues.forEach((i, n) => lines.push(`${n + 1}. ${i.title}${i.files.length ? ` [${i.files.join(', ')}]` : ''}: ${i.details}`));
  return lines.join('\n');
}

// ---------------------------------------------------------------- plan (ultra mode)

const normPath = (p: string) => p.replace(/^\.\//, '').replace(/\\/g, '/').toLowerCase().trim();

export function normalizePlan(args: Record<string, any>): Plan {
  const raw = asArray(args.tasks).filter((t) => t && typeof t === 'object').slice(0, 8);
  const ids = new Set<string>();
  const tasks: PlanTask[] = [];
  raw.forEach((t: any, i: number) => {
    if (t.agent === 'reviewer' || t.agent === 'tester') return; // review phase handles this
    let id = String(t.id ?? `t${i + 1}`).trim() || `t${i + 1}`;
    while (ids.has(id)) id += '_';
    const instructions = String(t.instructions ?? t.description ?? t.details ?? t.task ?? t.title ?? '').trim();
    if (!instructions) return;
    const title = String(t.title ?? t.name ?? instructions.split('\n')[0]).slice(0, 80);
    const deps = asArray(t.depends_on ?? t.dependsOn ?? t.dependencies).map(String).filter((d) => ids.has(d));
    ids.add(id);
    tasks.push({
      id, title, instructions,
      agent: t.agent === 'explorer' ? 'explorer' : 'coder',
      files: asArray(t.files).map(String).filter(Boolean),
      depends_on: deps,
      status: 'pending',
    });
  });
  // tasks that touch the same file must not run in parallel
  for (let i = 0; i < tasks.length; i++) {
    for (let j = 0; j < i; j++) {
      const a = new Set(tasks[j].files.map(normPath));
      if (tasks[i].files.some((f) => a.has(normPath(f))) && !tasks[i].depends_on.includes(tasks[j].id)) {
        tasks[i].depends_on.push(tasks[j].id);
      }
    }
  }
  return {
    summary: String(args.summary ?? args.goal ?? args.overview ?? ''),
    tasks,
    verification: asArray(args.verification ?? args.verify ?? args.commands).map(String).filter(Boolean),
  };
}

function planOverview(plan: Plan, current?: string): string {
  return plan.tasks
    .map((t) => `- ${t.id}: ${t.title} [${t.agent}]${t.files.length ? ` files: ${t.files.join(', ')}` : ''}${t.id === current ? '   <-- YOUR TASK' : ''}`)
    .join('\n');
}

function coderTaskPrompt(rt: TeamRuntime, plan: Plan, task: PlanTask, depReports: { title: string; report: string }[]): string {
  const parts = [
    `# Team context\nYou are one of several AI agents implementing a plan for the user's request. Other agents handle the other tasks (possibly at the same time), so stay within your task.`,
    `User request:\n"""${truncateMiddle(rt.userRequest, 4000)}"""`,
    plan.summary ? `Plan summary: ${plan.summary}` : '',
    `All tasks:\n${planOverview(plan, task.id)}`,
    `# YOUR TASK (${task.id}): ${task.title}\n${task.instructions}`,
    task.files.length ? `Files assigned to you: ${task.files.join(', ')}` : '',
  ];
  if (depReports.length) {
    parts.push('# Reports from tasks you depend on (already completed)\n' +
      depReports.map((d) => `## ${d.title}\n${truncateMiddle(d.report, 2500)}`).join('\n\n'));
  }
  parts.push(task.agent === 'explorer'
    ? 'When done, reply with your findings report.'
    : 'When done, reply with a short report: files changed, how you verified, open problems.');
  return parts.filter(Boolean).join('\n\n');
}

async function executeTasks(
  rt: TeamRuntime,
  plan: Plan,
  tasks: PlanTask[],
  reports: Map<string, { title: string; report: string; status: string }>,
  onUpdate: () => void,
): Promise<void> {
  // Pre-create agents so the UI shows the whole team queued
  const agentIds = new Map<string, string>();
  for (const t of tasks) {
    const id = createAgent(rt, { role: t.agent, title: `${t.id}: ${t.title}`, task: t.instructions });
    agentIds.set(t.id, id);
    t.agentId = id;
  }
  rt.addItem(null, { type: 'agents', id: uid(), agentIds: [...agentIds.values()], title: 'Ekip', ts: Date.now() });
  onUpdate();

  const pending = new Set(tasks.map((t) => t.id));
  const running = new Map<string, Promise<void>>();
  const doneIds = new Set<string>([...reports.keys()]);
  let finished = 0;
  const total = tasks.length;
  rt.setPhase(`Uygulama 0/${total}`);

  while (pending.size || running.size) {
    if (rt.signal.aborted) break;
    for (const t of tasks) {
      if (!pending.has(t.id)) continue;
      const ready = t.depends_on.every((d) => doneIds.has(d) || !tasks.some((x) => x.id === d));
      if (!ready) continue;
      pending.delete(t.id);
      t.status = 'running';
      onUpdate();
      const depReports = t.depends_on.map((d) => reports.get(d)).filter(Boolean) as { title: string; report: string }[];
      const prompt = coderTaskPrompt(rt, plan, t, depReports);
      const p = runAgent(rt, agentIds.get(t.id)!, t.agent, prompt).then((r) => {
        t.status = r.status === 'done' ? 'done' : 'error';
        reports.set(t.id, { title: `${t.id}: ${t.title}`, report: r.report, status: r.status });
        doneIds.add(t.id);
        running.delete(t.id);
        finished++;
        rt.setPhase(`Uygulama ${finished}/${total}`);
        onUpdate();
      });
      running.set(t.id, p);
    }
    if (!running.size) {
      // deadlock guard (unsatisfiable deps): release everything
      for (const t of tasks) if (pending.has(t.id)) t.depends_on = [];
      if (!pending.size) break;
      continue;
    }
    await Promise.race(running.values());
  }
  if (rt.signal.aborted) {
    await Promise.allSettled(running.values());
    throw new AbortError();
  }
}

function makeFixTasks(issues: Review['issues'], round: number): PlanTask[] {
  // group issues that share files
  const groups: { files: Set<string>; issues: Review['issues'] }[] = [];
  for (const issue of issues) {
    const files = issue.files.map(normPath);
    let g = groups.find((x) => files.some((f) => x.files.has(f)));
    if (!g) { g = { files: new Set(), issues: [] }; groups.push(g); }
    files.forEach((f) => g!.files.add(f));
    g.issues.push(issue);
  }
  while (groups.length > 4) {
    const last = groups.pop()!;
    last.files.forEach((f) => groups[groups.length - 1].files.add(f));
    groups[groups.length - 1].issues.push(...last.issues);
  }
  return groups.map((g, i) => ({
    id: `fix${round}_${i + 1}`,
    title: `Düzelt: ${g.issues[0].title}`.slice(0, 80),
    agent: 'coder' as const,
    instructions: 'The reviewer found these problems. Fix them:\n' +
      g.issues.map((x, n) => `${n + 1}. ${x.title}${x.files.length ? ` [${x.files.join(', ')}]` : ''}\n${x.details}`).join('\n'),
    files: [...g.files],
    depends_on: [],
    status: 'pending' as const,
  }));
}

function reviewerPrompt(rt: TeamRuntime, plan: Plan, reports: Map<string, { title: string; report: string; status: string }>): string {
  const changed = rt.turnChangedFiles();
  return [
    `# Review the team's work`,
    `User request:\n"""${truncateMiddle(rt.userRequest, 4000)}"""`,
    plan.summary ? `Plan summary: ${plan.summary}` : '',
    `Tasks:\n${planOverview(plan)}`,
    `# Reports from the agents\n${[...reports.values()].map((r) => `## ${r.title} (${r.status})\n${truncateMiddle(r.report, 2000)}`).join('\n\n')}`,
    `# Files changed in this turn\n${changed.length ? changed.join('\n') : '(none recorded)'}`,
    plan.verification.length ? `# Suggested verification commands\n${plan.verification.join('\n')}` : '# Find suitable verification commands (e.g. package.json scripts) and run them if they exist.',
    'Check that everything works and the request is fully satisfied, then call submit_review.',
  ].filter(Boolean).join('\n\n');
}

export function submitPlanTool(rt: TeamRuntime): ToolDef {
  let executions = 0;
  return {
    name: 'submit_plan',
    kind: 'meta',
    description:
      'Submit the implementation plan. The tasks are executed by coder sub-agents (independent tasks in parallel), then a reviewer verifies and coders fix issues. Returns the execution results.',
    parameters: {
      type: 'object',
      properties: {
        summary: { type: 'string', description: 'One paragraph: what will be built/changed and key design decisions' },
        tasks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'Short id like "t1"' },
              title: { type: 'string' },
              agent: { type: 'string', enum: ['coder', 'explorer'] },
              instructions: { type: 'string', description: 'Detailed, self-contained instructions' },
              files: { type: 'array', items: { type: 'string' }, description: 'Files this task creates/modifies' },
              depends_on: { type: 'array', items: { type: 'string' }, description: 'Ids of tasks that must finish first' },
            },
            required: ['id', 'title', 'instructions'],
          },
        },
        verification: { type: 'array', items: { type: 'string' }, description: 'Shell commands to verify the result' },
      },
      required: ['summary', 'tasks'],
    },
    label: (a) => `${asArray(a.tasks).length} görev`,
    async execute(args) {
      if (executions >= 2) return { output: 'Error: plan limit reached for this turn. Write the final answer now.', isError: true };
      const plan = normalizePlan(args);
      if (!plan.tasks.length) {
        return { output: 'Error: the plan has no valid tasks. Each task needs id, title and instructions.', isError: true };
      }
      executions++;
      const planItemId = uid();
      rt.addItem(null, { type: 'plan', id: planItemId, plan, ts: Date.now() });
      const update = () => rt.updateItem(null, planItemId, { plan: JSON.parse(JSON.stringify(plan)) } as any);
      const reports = new Map<string, { title: string; report: string; status: string }>();

      rt.addItem(null, { type: 'phase', id: uid(), phase: 'execute', label: `Uygulama · ${plan.tasks.length} görev`, ts: Date.now() });
      await executeTasks(rt, plan, plan.tasks, reports, update);

      let review: Review | null = null;
      const maxFix = Math.max(0, rt.settings.maxFixRounds ?? 2);
      for (let round = 0; ; round++) {
        rt.addItem(null, { type: 'phase', id: uid(), phase: 'review', label: round === 0 ? 'İnceleme ve test' : `Tekrar inceleme (${round})`, ts: Date.now() });
        rt.setPhase('İnceleme');
        const reviewerId = createAgent(rt, { role: 'reviewer', title: round === 0 ? 'İnceleyici' : `İnceleyici #${round + 1}`, task: '' });
        rt.addItem(null, { type: 'agents', id: uid(), agentIds: [reviewerId], title: 'İnceleme', ts: Date.now() });
        const r = await runAgent(rt, reviewerId, 'reviewer', reviewerPrompt(rt, plan, reports));
        if (rt.signal.aborted) throw new AbortError();
        review = normalizeReview(r.terminal?.args, r.report);
        rt.addItem(null, { type: 'review', id: uid(), review, ts: Date.now() });
        if (review.approved || !review.issues.length || round >= maxFix) break;
        const fixTasks = makeFixTasks(review.issues, round + 1);
        rt.addItem(null, { type: 'phase', id: uid(), phase: 'fix', label: `Düzeltme turu ${round + 1}`, ts: Date.now() });
        plan.tasks.push(...fixTasks);
        update();
        await executeTasks(rt, plan, fixTasks, reports, update);
      }
      rt.setPhase('Özet');
      rt.addItem(null, { type: 'phase', id: uid(), phase: 'summary', label: 'Özet', ts: Date.now() });

      const changed = rt.turnChangedFiles();
      const out = [
        'Execution finished. Results:',
        ...[...reports.values()].map((r) => `## ${r.title} - ${r.status}\n${truncateMiddle(r.report, 2500)}`),
        review ? `## Review\n${formatReview(review)}` : '',
        `## Files changed\n${changed.join('\n') || '(none)'}`,
        'Now write the final answer to the user (in their language): what was done, files changed, how to run/test it, and any remaining issues. Do not call submit_plan again unless essential work is clearly missing.',
      ].filter(Boolean).join('\n\n');
      const okCount = plan.tasks.filter((t) => t.status === 'done').length;
      return { output: out, summary: `${okCount}/${plan.tasks.length} görev · ${review?.approved ? 'onaylandı' : 'açık sorunlar var'}` };
    },
  };
}
