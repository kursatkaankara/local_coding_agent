import React, { useEffect } from 'react';
import { actions, setState, useStore } from './store';
import { native } from './api';
import { Sidebar, pickProject } from './components/Sidebar';
import { Chat } from './components/Chat';
import { RightPanel, FileViewer } from './components/RightPanel';
import { SettingsModal, SetupWizard } from './components/Settings';
import { FolderPicker } from './components/FolderPicker';
import { Icon } from './components/ui';

function TopBar() {
  const title = useStore((s) => (s.currentId ? s.views[s.currentId]?.title : ''));
  const tab = useStore((s) => s.rightTab);
  const agentsRunning = useStore((s) => {
    const v = s.currentId ? s.views[s.currentId] : undefined;
    if (!v) return 0;
    let n = 0;
    for (const a of Object.values(v.agents)) if (a.status === 'running') n++;
    return n;
  });
  return (
    <div className="topbar drag">
      <div className="topbar-title ellipsis">{title || ''}</div>
      <div className="topbar-actions no-drag">
        <button className={`icon-btn ${tab === 'agents' ? 'on' : ''}`} title="Ajanlar" onClick={() => actions.setRightTab('agents')}>
          <Icon name="agents" />{agentsRunning > 0 && <span className="count">{agentsRunning}</span>}
        </button>
        <button className={`icon-btn ${tab === 'changes' ? 'on' : ''}`} title="Değişiklikler" onClick={() => actions.setRightTab('changes')}><Icon name="diff" /></button>
        <button className={`icon-btn ${tab === 'files' ? 'on' : ''}`} title="Dosyalar" onClick={() => actions.setRightTab('files')}><Icon name="tree" /></button>
        <button className={`icon-btn ${tab === 'tasks' ? 'on' : ''}`} title="Görevler" onClick={() => actions.setRightTab('tasks')}><Icon name="tasks" /></button>
      </div>
    </div>
  );
}

export function App() {
  const modal = useStore((s) => s.modal);
  const conn = useStore((s) => s.conn);
  const toast = useStore((s) => s.toast);
  const boot = useStore((s) => s.boot);

  useEffect(() => {
    if (!native) return;
    return native.onMenu((a) => {
      if (a === 'open-project') pickProject();
      if (a === 'new-chat') actions.newSession();
      if (a === 'settings') setState({ modal: 'settings' });
    });
  }, []);

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'n' && !native) { e.preventDefault(); actions.newSession(); }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);

  return (
    <div className={`app ${native?.platform === 'darwin' ? 'mac' : ''}`}>
      <Sidebar />
      <main className="main">
        <TopBar />
        <Chat />
      </main>
      <RightPanel />
      {modal === 'settings' && <SettingsModal />}
      {modal === 'setup' && boot && <SetupWizard />}
      {modal === 'folder' && <FolderPicker />}
      <FileViewer />
      {conn !== 'open' && <div className="conn-banner">{conn === 'connecting' ? 'Bağlanıyor…' : 'Bağlantı koptu, yeniden deneniyor…'}</div>}
      {toast && <div className={`toast ${toast.kind}`}>{toast.text}</div>}
    </div>
  );
}
