import React, { useEffect, useMemo, useState } from 'react';
import type { ToolItemDiff } from '../../core/types';
import { actions, setState, useStore } from '../store';
import { api, native } from '../api';
import { AgentChip, ItemList } from './Items';
import { Diff, Icon, Modal, Spinner, Markdown, fmtBytes, highlight, langFromPath, escapeHtml } from './ui';

function AgentsTab({ sessionId }: { sessionId: string }) {
  const agents = useStore((s) => s.views[sessionId]?.agents);
  const selected = useStore((s) => s.selectedAgent);
  const list = useMemo(() => Object.values(agents ?? {}).sort((a, b) => (b.startedAt ?? Infinity) - (a.startedAt ?? Infinity)), [agents]);
  const sel = selected ? agents?.[selected] : undefined;
  if (sel) {
    return (
      <div className="agent-detail">
        <button className="link back" onClick={() => setState({ selectedAgent: null })}>← Tüm ajanlar</button>
        <AgentChip agent={sel} compact />
        <details className="agent-task">
          <summary>Görev metni</summary>
          <pre>{sel.task}</pre>
        </details>
        <div className="agent-items">
          <ItemList items={sel.items} agents={agents ?? {}} sessionId={sessionId} running={sel.status === 'running'} />
          {sel.status === 'running' && sel.items.length === 0 && <div className="muted small pad"><Spinner /> Başlıyor…</div>}
        </div>
        {sel.result && sel.status !== 'running' && (
          <div className="agent-result">
            <div className="label">Rapor</div>
            <Markdown text={sel.result} />
          </div>
        )}
      </div>
    );
  }
  if (!list.length) {
    return (
      <div className="empty-panel">
        <Icon name="agents" size={28} />
        <p>Alt ajanlar burada görünür.</p>
        <p className="muted small">Ultra modda planlayıcı görevleri paralel çalışan kodlayıcı ajanlara dağıtır. Ajan modunda ana ajan gerektiğinde "delegate" ile alt ajan başlatır.</p>
      </div>
    );
  }
  return (
    <div className="agents-list">
      {list.map((a) => <AgentChip key={a.id} agent={a} />)}
    </div>
  );
}

function ChangesTab({ sessionId }: { sessionId: string }) {
  const version = useStore((s) => s.changesVersion);
  const [diffs, setDiffs] = useState<ToolItemDiff[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    api.call('changes', { id: sessionId }).then((d) => alive && setDiffs(d)).catch(() => alive && setDiffs([]));
    return () => { alive = false; };
  }, [sessionId, version]);
  if (!diffs) return <div className="pad"><Spinner /></div>;
  if (!diffs.length) {
    return <div className="empty-panel"><Icon name="diff" size={28} /><p>Bu sohbette henüz dosya değişikliği yok.</p></div>;
  }
  const add = diffs.reduce((n, d) => n + d.added, 0);
  const del = diffs.reduce((n, d) => n + d.removed, 0);
  return (
    <div className="changes">
      <div className="changes-head">
        <b>{diffs.length} dosya</b>
        <span className="diffstat"><span className="add">+{add}</span> <span className="del">−{del}</span></span>
      </div>
      {diffs.map((d) => (
        <div key={d.path} className={`change ${open === d.path ? 'open' : ''}`}>
          <button className="change-head" onClick={() => setOpen(open === d.path ? null : d.path)}>
            <Icon name="chevron" size={11} className={`chev ${open === d.path ? 'rot' : ''}`} />
            <span className="ellipsis mono">{d.path}</span>
            <span className="diffstat"><span className="add">+{d.added}</span> <span className="del">−{d.removed}</span></span>
          </button>
          {open === d.path && <Diff patch={d.patch} />}
        </div>
      ))}
    </div>
  );
}

interface FileEntry { name: string; rel: string; isDir: boolean; size: number }

function TreeNode({ entry, workspace, depth }: { entry: FileEntry; workspace: string; depth: number }) {
  const [open, setOpen] = useState(false);
  const [children, setChildren] = useState<FileEntry[] | null>(null);
  const toggle = async () => {
    if (!entry.isDir) { setState({ fileView: { rel: entry.rel } }); return; }
    if (!open && !children) setChildren(await api.call('listFiles', { workspace, rel: entry.rel }));
    setOpen(!open);
  };
  return (
    <>
      <button className="tree-row" style={{ paddingLeft: 8 + depth * 14 }} onClick={toggle} title={entry.rel}>
        {entry.isDir ? <Icon name="chevron" size={10} className={`chev ${open ? 'rot' : ''}`} /> : <span style={{ width: 10 }} />}
        <Icon name={entry.isDir ? 'folder' : 'file'} size={13} />
        <span className="ellipsis">{entry.name}</span>
        {!entry.isDir && <span className="muted tiny">{fmtBytes(entry.size)}</span>}
      </button>
      {open && children?.map((c) => <TreeNode key={c.rel} entry={c} workspace={workspace} depth={depth + 1} />)}
    </>
  );
}

function FilesTab() {
  const workspace = useStore((s) => s.workspace);
  const version = useStore((s) => s.changesVersion);
  const [root, setRoot] = useState<FileEntry[] | null>(null);
  useEffect(() => {
    if (!workspace) return;
    api.call('listFiles', { workspace, rel: '' }).then(setRoot).catch(() => setRoot([]));
  }, [workspace, version]);
  if (!workspace) return <div className="empty-panel"><p>Proje seçilmedi.</p></div>;
  return (
    <div className="tree">
      <div className="tree-actions">
        {native && <button className="btn tiny ghost" onClick={() => native!.openPath(workspace)}><Icon name="external" size={12} /> Finder'da aç</button>}
      </div>
      {root === null ? <Spinner /> : root.map((e) => <TreeNode key={e.rel} entry={e} workspace={workspace} depth={0} />)}
      {root && root.length === 0 && <div className="muted small pad">Klasör boş.</div>}
    </div>
  );
}

function TasksTab({ sessionId }: { sessionId: string }) {
  const todos = useStore((s) => s.views[sessionId]?.todos ?? []);
  if (!todos.length) {
    return <div className="empty-panel"><Icon name="tasks" size={28} /><p>Ajan çok adımlı işlerde burada görev listesi tutar.</p></div>;
  }
  return (
    <ul className="todos">
      {todos.map((t, i) => (
        <li key={i} className={`todo ${t.status}`}>
          <span className="todo-box">{t.status === 'completed' ? <Icon name="check" size={12} /> : t.status === 'in_progress' ? <Spinner size={10} /> : null}</span>
          <span>{t.content}</span>
        </li>
      ))}
    </ul>
  );
}

export function FileViewer() {
  const fv = useStore((s) => s.fileView);
  const workspace = useStore((s) => s.workspace);
  const [data, setData] = useState<{ content: string | null; binary?: boolean; tooLarge?: boolean; size: number } | null>(null);
  useEffect(() => {
    setData(null);
    if (fv) api.call('readFile', { workspace, rel: fv.rel }).then(setData).catch((e) => setData({ content: `Okunamadı: ${e.message}`, size: 0 }));
  }, [fv?.rel, workspace]);
  const html = useMemo(() => {
    if (!data?.content || !fv) return '';
    const lines = data.content.length > 400_000 ? escapeHtml(data.content) : highlight(data.content, langFromPath(fv.rel));
    return lines;
  }, [data, fv]);
  if (!fv) return null;
  const lineCount = data?.content ? data.content.split('\n').length : 0;
  return (
    <Modal title={fv.rel} wide onClose={() => setState({ fileView: null })}
      footer={native ? <button className="btn ghost" onClick={() => native!.openPath(`${workspace}/${fv.rel}`)}><Icon name="external" size={13} /> Varsayılan uygulamada aç</button> : undefined}>
      {!data ? <Spinner /> : data.binary ? <p className="muted">İkili dosya ({fmtBytes(data.size)})</p> : data.tooLarge ? <p className="muted">Dosya çok büyük ({fmtBytes(data.size)})</p> : (
        <div className="file-view">
          <pre className="gutter">{Array.from({ length: lineCount }, (_, i) => i + 1).join('\n')}</pre>
          <pre className="code"><code className="hljs" dangerouslySetInnerHTML={{ __html: html }} /></pre>
        </div>
      )}
    </Modal>
  );
}

export function RightPanel() {
  const tab = useStore((s) => s.rightTab);
  const currentId = useStore((s) => s.currentId);
  if (!tab) return null;
  const tabs: { id: NonNullable<typeof tab>; label: string; icon: string }[] = [
    { id: 'agents', label: 'Ajanlar', icon: 'agents' },
    { id: 'changes', label: 'Değişiklikler', icon: 'diff' },
    { id: 'files', label: 'Dosyalar', icon: 'tree' },
    { id: 'tasks', label: 'Görevler', icon: 'tasks' },
  ];
  return (
    <aside className="right-panel">
      <div className="rp-tabs drag">
        {tabs.map((t) => (
          <button key={t.id} className={`no-drag ${tab === t.id ? 'on' : ''}`} onClick={() => actions.setRightTab(t.id)}>
            <Icon name={t.icon} size={14} /> {t.label}
          </button>
        ))}
      </div>
      <div className="rp-body">
        {tab === 'files' ? <FilesTab /> : !currentId ? <div className="empty-panel"><p className="muted">Bir sohbet seç veya başlat.</p></div> :
          tab === 'agents' ? <AgentsTab sessionId={currentId} /> :
          tab === 'changes' ? <ChangesTab sessionId={currentId} /> :
          <TasksTab sessionId={currentId} />}
      </div>
    </aside>
  );
}
