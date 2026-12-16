import React, { useState } from 'react';
import type { AgentInfo, Plan, Review, UIItem } from '../../core/types';
import { Markdown, Diff, Icon, Spinner, fmtDuration, useNow, fmtTokens } from './ui';
import { actions, getState, toast, useStore } from '../store';
import { api } from '../api';

const TOOL_META: Record<string, { icon: string; done: string; running: string }> = {
  list_dir: { icon: 'folder', done: 'Klasör listelendi', running: 'Klasör listeleniyor' },
  read_file: { icon: 'file', done: 'Okundu', running: 'Okunuyor' },
  glob: { icon: 'search', done: 'Dosya arandı', running: 'Dosya aranıyor' },
  grep: { icon: 'search', done: 'Kodda arandı', running: 'Kodda aranıyor' },
  write_file: { icon: 'pencil', done: 'Yazıldı', running: 'Yazılıyor' },
  edit_file: { icon: 'pencil', done: 'Düzenlendi', running: 'Düzenleniyor' },
  delete_file: { icon: 'trash', done: 'Silindi', running: 'Siliniyor' },
  run_command: { icon: 'terminal', done: 'Komut', running: 'Komut çalışıyor' },
  process_status: { icon: 'terminal', done: 'Süreç', running: 'Süreç' },
  web_fetch: { icon: 'globe', done: 'Web', running: 'Web getiriliyor' },
  todo_write: { icon: 'tasks', done: 'Görev listesi', running: 'Görev listesi' },
  delegate: { icon: 'agents', done: 'Alt ajanlar tamamlandı', running: 'Alt ajanlar çalışıyor' },
  submit_plan: { icon: 'bolt', done: 'Plan uygulandı', running: 'Plan uygulanıyor' },
  submit_review: { icon: 'shield', done: 'İnceleme', running: 'İnceleme' },
};

function toolLabel(name: string, args: Record<string, any>): string {
  switch (name) {
    case 'list_dir': return args.path && args.path !== '.' ? args.path : '';
    case 'read_file': return `${args.path ?? ''}${args.offset ? `:${args.offset}` : ''}`;
    case 'glob': return args.pattern ?? '';
    case 'grep': return `"${args.pattern ?? ''}"${args.include ? ` · ${args.include}` : ''}`;
    case 'write_file': case 'edit_file': case 'delete_file': return args.path ?? '';
    case 'run_command': return args.command ?? '';
    case 'process_status': return args.id ? `${args.id}${args.kill ? ' (durdur)' : ''}` : '';
    case 'web_fetch': return args.url ?? '';
    case 'todo_write': return Array.isArray(args.todos) ? `${args.todos.length} madde` : '';
    case 'delegate': return Array.isArray(args.tasks) ? `${args.tasks.length} görev` : '';
    case 'submit_plan': return Array.isArray(args.tasks) ? `${args.tasks.length} görev` : '';
    default: return '';
  }
}

const ToolItem = React.memo(function ToolItem({ item }: { item: Extract<UIItem, { type: 'tool' }> }) {
  const meta = TOOL_META[item.name] ?? { icon: 'cpu', done: item.name, running: item.name };
  const isWrite = item.name === 'write_file' || item.name === 'edit_file' || item.name === 'delete_file';
  const [open, setOpen] = useState(false);
  const running = item.status === 'running';
  const label = toolLabel(item.name, item.args);
  const isCmd = item.name === 'run_command';
  const statusCls = item.status === 'error' ? 'err' : item.status === 'denied' ? 'denied' : item.status === 'approval' ? 'wait' : '';
  if (item.name === 'submit_plan' || item.name === 'submit_review' || item.name === 'todo_write' || item.name === 'delegate') {
    if (item.status === 'error') {
      return <div className="tool err"><div className="tool-head"><Icon name="x" size={14} /> <span>{meta.done}: {item.result?.slice(0, 200)}</span></div></div>;
    }
    if (item.name === 'todo_write') return null;
    if (item.name === 'submit_review') return null;
    return null;
  }
  return (
    <div className={`tool ${statusCls} ${open ? 'open' : ''}`}>
      <button className="tool-head" onClick={() => setOpen(!open)}>
        <span className="tool-icon">{running ? <Spinner /> : <Icon name={meta.icon} size={14} />}</span>
        <span className="tool-verb">{running ? meta.running : meta.done}</span>
        <span className={`tool-label ${isCmd ? 'mono' : ''}`} title={label}>{label}</span>
        <span className="tool-tail">
          {item.status === 'approval' && <span className="badge wait">Onay bekliyor</span>}
          {item.status === 'denied' && <span className="badge denied">Reddedildi</span>}
          {item.diff && <span className="diffstat"><span className="add">+{item.diff.added}</span> <span className="del">−{item.diff.removed}</span></span>}
          {!item.diff && item.summary && <span className="muted small">{item.summary}</span>}
          <Icon name="chevron" size={12} className={`chev ${open ? 'rot' : ''}`} />
        </span>
      </button>
      {open && (
        <div className="tool-body">
          {isWrite && item.diff ? <Diff patch={item.diff.patch} /> : null}
          {(!isWrite || !item.diff) && item.result ? <pre className="tool-output">{item.result}</pre> : null}
          {isWrite && item.status !== 'done' && item.result ? <pre className="tool-output">{item.result}</pre> : null}
          {!item.result && !item.diff && <div className="muted small pad">{running ? 'Çalışıyor…' : 'Çıktı yok'}</div>}
        </div>
      )}
      {!open && isCmd && running && item.result && (
        <pre className="tool-output live">{item.result.split('\n').slice(-6).join('\n')}</pre>
      )}
    </div>
  );
});

const AssistantItem = React.memo(function AssistantItem({ item, streaming }: { item: Extract<UIItem, { type: 'assistant' }>; streaming: boolean }) {
  const [showThink, setShowThink] = useState<boolean | null>(null);
  const thinking = item.thinking?.trim();
  const autoOpen = streaming && !item.text;
  const open = showThink ?? autoOpen;
  if (!item.text && !thinking) return streaming ? <div className="assistant"><span className="typing"><i /><i /><i /></span></div> : null;
  return (
    <div className="assistant">
      {thinking && (
        <div className={`thinking ${open ? 'open' : ''}`}>
          <button className="thinking-head" onClick={() => setShowThink(!open)}>
            <Icon name="brain" size={13} /> {autoOpen ? 'Düşünüyor…' : 'Düşünce'}
            <Icon name="chevron" size={11} className={`chev ${open ? 'rot' : ''}`} />
          </button>
          {open && <div className="thinking-body">{thinking}</div>}
        </div>
      )}
      {item.text && <Markdown text={item.text} />}
    </div>
  );
});

const ROLE_LABEL: Record<string, string> = { explorer: 'Kaşif', coder: 'Kodlayıcı', reviewer: 'İnceleyici', main: 'Ana ajan', planner: 'Planlayıcı' };

export function AgentChip({ agent, compact }: { agent: AgentInfo; compact?: boolean }) {
  const running = agent.status === 'running';
  const now = useNow(running);
  const dur = agent.startedAt ? (agent.endedAt ?? now) - agent.startedAt : 0;
  const selected = useStore((s) => s.selectedAgent === agent.id);
  const lastLine = agent.result?.split('\n').find((l) => l.trim())?.replace(/^#+\s*/, '') ?? '';
  return (
    <button className={`agent-chip st-${agent.status} ${selected ? 'selected' : ''} ${compact ? 'compact' : ''}`} onClick={() => actions.openAgent(agent.id)}>
      <span className="agent-dot" />
      <span className="agent-main">
        <span className="agent-title">
          <span className={`role role-${agent.role}`}>{ROLE_LABEL[agent.role] ?? agent.role}</span>
          <span className="agent-name">{agent.title}</span>
        </span>
        <span className="agent-sub">
          {agent.status === 'queued' && 'Sırada bekliyor'}
          {running && (agent.activity || 'Düşünüyor…')}
          {agent.status === 'done' && (lastLine || 'Tamamlandı')}
          {agent.status === 'error' && (agent.result ?? 'Hata')}
          {agent.status === 'stopped' && 'Durduruldu'}
        </span>
      </span>
      <span className="agent-meta">
        {dur > 0 && <span>{fmtDuration(dur)}</span>}
        {agent.tokens ? <span className="muted">{fmtTokens(agent.tokens)} tk</span> : null}
      </span>
    </button>
  );
}

function AgentsGroup({ item, agents }: { item: Extract<UIItem, { type: 'agents' }>; agents: Record<string, AgentInfo> }) {
  const list = item.agentIds.map((id) => agents[id]).filter(Boolean);
  const done = list.filter((a) => a.status === 'done').length;
  return (
    <div className="agents-group">
      <div className="agents-group-head">
        <Icon name="agents" size={14} /> {item.title}
        <span className="muted small">{done}/{list.length} tamamlandı</span>
      </div>
      <div className="agents-grid">
        {list.map((a) => <AgentChip key={a.id} agent={a} />)}
      </div>
    </div>
  );
}

function PlanCard({ plan, agents }: { plan: Plan; agents: Record<string, AgentInfo> }) {
  return (
    <div className="plan-card">
      <div className="plan-head"><Icon name="bolt" size={14} /> Plan</div>
      {plan.summary && <div className="plan-summary">{plan.summary}</div>}
      <ol className="plan-tasks">
        {plan.tasks.map((t) => {
          const a = t.agentId ? agents[t.agentId] : undefined;
          const st = a ? (a.status === 'queued' ? 'pending' : a.status === 'stopped' ? 'error' : a.status === 'running' ? 'running' : t.status ?? 'pending') : t.status ?? 'pending';
          return (
          <li key={t.id} className={`plan-task st-${st}`} onClick={() => a && actions.openAgent(a.id)}>
            <span className="plan-status">
              {st === 'running' ? <Spinner /> : st === 'done' ? <Icon name="check" size={13} /> : st === 'error' ? <Icon name="x" size={13} /> : <span className="dot-empty" />}
            </span>
            <span className="plan-body">
              <span className="plan-title"><b>{t.id}</b> {t.title}</span>
              {(t.files.length > 0 || t.depends_on.length > 0) && (
                <span className="plan-meta">
                  {t.files.slice(0, 6).map((f) => <code key={f}>{f}</code>)}
                  {t.depends_on.length > 0 && <span className="muted small">← {t.depends_on.join(', ')}</span>}
                </span>
              )}
            </span>
          </li>
          );
        })}
      </ol>
      {plan.verification.length > 0 && (
        <div className="plan-verify"><Icon name="terminal" size={12} /> {plan.verification.map((v) => <code key={v}>{v}</code>)}</div>
      )}
    </div>
  );
}

function ReviewCard({ review }: { review: Review }) {
  return (
    <div className={`review-card ${review.approved ? 'ok' : 'issues'}`}>
      <div className="review-head">
        <Icon name={review.approved ? 'check' : 'shield'} size={14} />
        {review.approved ? 'İnceleme: onaylandı' : `İnceleme: ${review.issues.length} sorun bulundu`}
      </div>
      {review.summary && <div className="review-summary"><Markdown text={review.summary} /></div>}
      {review.issues.length > 0 && (
        <ul className="review-issues">
          {review.issues.map((i, n) => (
            <li key={n}><b>{i.title}</b>{i.files.length ? <span className="muted small"> · {i.files.join(', ')}</span> : null}<div className="small">{i.details}</div></li>
          ))}
        </ul>
      )}
    </div>
  );
}

function TurnEnd({ item, sessionId }: { item: Extract<UIItem, { type: 'turn-end' }>; sessionId: string }) {
  const [busy, setBusy] = useState(false);
  const n = item.changedFiles.length;
  const revert = async () => {
    if (!confirm(`Bu turda yapılan ${n} dosya değişikliği geri alınsın mı?`)) return;
    setBusy(true);
    try {
      const r = await api.call('revert', { id: sessionId, turnId: item.turnId });
      if (!r.ok) toast(r.error, 'error'); else toast(`${r.files.length} dosya geri alındı`);
    } finally { setBusy(false); }
  };
  return (
    <div className="turn-end">
      <span className="muted">{fmtDuration(item.durationMs)}</span>
      {n > 0 && (
        <>
          <span className="sep">·</span>
          <button className="link" onClick={() => actions.setRightTab(getState().rightTab === 'changes' ? 'changes' : 'changes')}>
            {n} dosya değişti
          </button>
          <span className="files-inline">{item.changedFiles.slice(0, 4).join(', ')}{n > 4 ? ` +${n - 4}` : ''}</span>
          {item.reverted ? (
            <span className="badge denied">Geri alındı</span>
          ) : (
            <button className="btn tiny ghost" disabled={busy} onClick={revert}><Icon name="undo" size={12} /> Geri al</button>
          )}
        </>
      )}
    </div>
  );
}

export function ItemView({ item, agents, sessionId, streaming }: { item: UIItem; agents: Record<string, AgentInfo>; sessionId: string; streaming: boolean }) {
  switch (item.type) {
    case 'user':
      return (
        <div className="user-msg">
          {item.mode === 'ultra' && <span className="mode-tag"><Icon name="bolt" size={11} /> Ultra</span>}
          <div className="user-text">{item.text}</div>
        </div>
      );
    case 'assistant':
      return <AssistantItem item={item} streaming={streaming} />;
    case 'tool':
      return <ToolItem item={item} />;
    case 'agents':
      return <AgentsGroup item={item} agents={agents} />;
    case 'phase':
      return <div className={`phase phase-${item.phase}`}><span>{item.label}</span></div>;
    case 'plan':
      return <PlanCard plan={item.plan} agents={agents} />;
    case 'review':
      return <ReviewCard review={item.review} />;
    case 'error':
      return <div className="error-box"><Icon name="x" size={14} /> {item.text}</div>;
    case 'notice':
      return <div className="notice">{item.text}</div>;
    case 'turn-end':
      return <TurnEnd item={item} sessionId={sessionId} />;
  }
}

export function ItemList({ items, agents, sessionId, running }: { items: UIItem[]; agents: Record<string, AgentInfo>; sessionId: string; running: boolean }) {
  return (
    <>
      {items.map((it, i) => (
        <ItemView key={it.id} item={it} agents={agents} sessionId={sessionId} streaming={running && i === items.length - 1} />
      ))}
    </>
  );
}
