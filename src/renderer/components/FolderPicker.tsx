import React, { useEffect, useState } from 'react';
import { actions, setState, toast, useStore } from '../store';
import { api, native } from '../api';
import { Icon, Modal, Spinner } from './ui';

export function FolderPicker() {
  const boot = useStore((s) => s.boot);
  const recent = useStore((s) => s.recentWorkspaces);
  const [dir, setDir] = useState<{ path: string; parent: string; dirs: string[] } | null>(null);
  const [input, setInput] = useState('');
  const [newName, setNewName] = useState('');
  const go = (p?: string) => api.call('browse', { path: p }).then((d) => { setDir(d); setInput(d.path); }).catch((e) => toast(e.message, 'error'));
  useEffect(() => { go(boot?.home); }, []);
  const open = (p: string) => actions.openWorkspace(p).then(() => setState({ modal: null })).catch((e) => toast(e.message, 'error'));
  const create = async () => {
    if (!dir || !newName.trim()) return;
    const r = await api.call('createFolder', { parent: dir.path, name: newName.trim() });
    await open(r.path);
  };
  return (
    <Modal title="Proje klasörü" wide onClose={() => setState({ modal: null })}
      footer={<>
        {native && <button className="btn ghost" onClick={async () => { const p = await native!.pickFolder(); if (p) open(p); }}><Icon name="folder" size={13} /> Finder ile seç…</button>}
        <div className="spacer" />
        <button className="btn primary" disabled={!dir} onClick={() => dir && open(dir.path)}>Bu klasörü aç</button>
      </>}>
      {recent.length > 0 && (
        <div className="recent-list">
          <div className="label">Son projeler</div>
          {recent.slice(0, 5).map((r) => (
            <button key={r} className="recent" onClick={() => open(r)}><Icon name="folder" size={13} /> <b>{r.split('/').pop()}</b> <span className="muted small ellipsis">{r}</span></button>
          ))}
        </div>
      )}
      <div className="row">
        <input className="input mono" value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') go(input); }} />
        <button className="btn small" onClick={() => go(input)}>Git</button>
      </div>
      <div className="browser">
        {!dir ? <Spinner /> : (
          <>
            {dir.parent !== dir.path && <button className="browser-row" onClick={() => go(dir.parent)}><Icon name="undo" size={13} /> ..</button>}
            {dir.dirs.map((d) => (
              <button key={d} className="browser-row" onClick={() => go(`${dir.path}/${d}`)} onDoubleClick={() => open(`${dir.path}/${d}`)}>
                <Icon name="folder" size={13} /> {d}
              </button>
            ))}
            {dir.dirs.length === 0 && <div className="muted small pad">Alt klasör yok.</div>}
          </>
        )}
      </div>
      <div className="row">
        <input className="input" placeholder="Yeni proje adı (bu klasörün içinde oluşturulur)" value={newName} onChange={(e) => setNewName(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') create(); }} />
        <button className="btn" disabled={!newName.trim()} onClick={create}><Icon name="plus" size={13} /> Oluştur ve aç</button>
      </div>
    </Modal>
  );
}
