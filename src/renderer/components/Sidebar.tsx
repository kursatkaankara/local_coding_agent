import React, { useEffect, useMemo, useState } from 'react';
import { actions, setState, toast, useStore } from '../store';
import { api, native } from '../api';
import { Icon, Spinner, fmtAgo } from './ui';

export async function pickProject() {
  if (native?.pickFolder) {
    const p = await native.pickFolder();
    if (p) await actions.openWorkspace(p).catch((e) => toast(e.message, 'error'));
  } else {
    setState({ modal: 'folder' });
  }
}

function ConnectionPill() {
  const settings = useStore((s) => s.settings);
  const [status, setStatus] = useState<{ ok: boolean; version?: string; error?: string } | null>(null);
  useEffect(() => {
    let alive = true;
    const check = () => api.call('ping').then((r) => alive && setStatus(r)).catch(() => alive && setStatus({ ok: false }));
    check();
    const t = setInterval(check, 15000);
    return () => { alive = false; clearInterval(t); };
  }, [settings?.baseUrl, settings?.provider]);
  const name = settings?.provider === 'ollama' ? 'Ollama' : 'LLM sunucusu';
  return (
    <button className={`conn-pill ${status?.ok ? 'ok' : status ? 'bad' : ''}`} onClick={() => setState({ modal: 'settings' })}
      title={status?.ok ? `${name} bağlı ${status.version ?? ''}` : `${name} bağlanamadı: ${status?.error ?? ''}`}>
      <span className="dot" />
      <span className="conn-text">
        <b>{settings?.model || 'Model seçilmedi'}</b>
        <span className="muted small">{status?.ok ? `${name} bağlı` : status ? `${name} çalışmıyor` : 'kontrol ediliyor…'}</span>
      </span>
      <Icon name="settings" size={15} />
    </button>
  );
}

export function Sidebar() {
  const workspace = useStore((s) => s.workspace);
  const sessions = useStore((s) => s.sessions);
  const currentId = useStore((s) => s.currentId);
  const runningIds = useStore((s) => s.runningIds);
  const recent = useStore((s) => s.recentWorkspaces);
  const approvals = useStore((s) => s.approvals);
  const waiting = useMemo(() => new Set(Object.values(approvals).map((a) => a.sessionId)), [approvals]);
  const [showRecent, setShowRecent] = useState(false);
  const list = useMemo(() => sessions.filter((s) => s.workspace === workspace).sort((a, b) => b.updatedAt - a.updatedAt), [sessions, workspace]);
  const wsName = workspace ? workspace.split('/').filter(Boolean).pop() : '';

  return (
    <aside className="sidebar">
      <div className="sidebar-top drag">
        <div className="brand no-drag"><Icon name="sparkles" size={16} /> Local Coding Agent</div>
      </div>
      <div className="ws-card">
        <button className="ws-main" onClick={() => setShowRecent(!showRecent)} title={workspace}>
          <Icon name="folder" size={16} />
          <span className="ws-text">
            <b>{wsName || 'Proje seçilmedi'}</b>
            <span className="muted small ellipsis">{workspace || 'Bir klasör aç'}</span>
          </span>
          <Icon name="chevron" size={12} className={`chev ${showRecent ? 'rot' : ''}`} />
        </button>
        {showRecent && (
          <div className="ws-menu">
            <button onClick={() => { setShowRecent(false); pickProject(); }}><Icon name="folder" size={14} /> Klasör aç…</button>
            <button onClick={() => { setShowRecent(false); setState({ modal: 'folder' }); }}><Icon name="plus" size={14} /> Yeni proje klasörü…</button>
            {recent.filter((r) => r !== workspace).length > 0 && <div className="menu-sep">Son projeler</div>}
            {recent.filter((r) => r !== workspace).map((r) => (
              <button key={r} onClick={() => { setShowRecent(false); actions.openWorkspace(r).catch((e) => toast(e.message, 'error')); }} title={r}>
                <span className="ellipsis">{r.split('/').pop()}</span><span className="muted small ellipsis">{r}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      <button className="btn new-chat" onClick={() => actions.newSession()} disabled={!workspace}>
        <Icon name="plus" size={15} /> Yeni sohbet <span className="kbd">⌘N</span>
      </button>
      <div className="session-list">
        {list.map((s) => (
          <div key={s.id} className={`session ${s.id === currentId ? 'active' : ''}`} onClick={() => actions.selectSession(s.id)}>
            {runningIds.includes(s.id) ? <Spinner size={10} /> : <span className="session-dot" />}
            <span className="session-title ellipsis">{s.title}</span>
            {waiting.has(s.id) && s.id !== currentId && <span className="badge wait" title="Onay bekliyor">onay</span>}
            <span className="muted small">{fmtAgo(s.updatedAt)}</span>
            <button className="icon-btn del" title="Sil" onClick={(e) => {
              e.stopPropagation();
              if (confirm(`"${s.title}" sohbeti silinsin mi? (Dosyalar etkilenmez)`)) actions.deleteSession(s.id);
            }}><Icon name="trash" size={13} /></button>
          </div>
        ))}
        {workspace && list.length === 0 && <div className="muted small pad">Henüz sohbet yok.</div>}
      </div>
      <div className="sidebar-bottom">
        <ConnectionPill />
      </div>
    </aside>
  );
}
