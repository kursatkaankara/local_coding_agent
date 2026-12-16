import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ApprovalRequest } from '../../core/types';
import { actions, setState, useStore } from '../store';
import { api } from '../api';
import { ItemList } from './Items';
import { Diff, Icon, Spinner, fmtDuration, fmtTokens, useNow } from './ui';

const SUGGESTIONS = [
  { title: 'Projeyi tanı', text: '/init', desc: 'Projeyi analiz edip AGENTS.md oluşturur' },
  { title: 'Web uygulaması yap', text: 'Vite + React + TypeScript ile modern görünümlü bir yapılacaklar (todo) uygulaması oluştur. Verileri localStorage\'da tut. Kurulumu yap ve nasıl çalıştıracağımı söyle.', desc: 'Sıfırdan proje kur', ultra: true },
  { title: 'Hataları düzelt', text: 'Projenin build ve testlerini çalıştır, hataları bul ve düzelt.', desc: 'Build/test → düzelt' },
  { title: 'Kodu açıkla', text: 'Bu projenin mimarisini açıkla: ana bileşenler, veri akışı ve önemli dosyalar.', desc: 'Kaşif alt ajanlarıyla' },
];

function Welcome() {
  const workspace = useStore((s) => s.workspace);
  const mode = useStore((s) => s.mode);
  return (
    <div className="welcome">
      <div className="welcome-logo"><Icon name="sparkles" size={30} /></div>
      <h1>Ne inşa edelim?</h1>
      <p className="muted">
        {workspace ? <>Proje: <code>{workspace}</code></> : 'Başlamak için bir proje klasörü aç.'}
      </p>
      {!workspace ? (
        <button className="btn primary" onClick={() => setState({ modal: 'folder' })}><Icon name="folder" /> Proje klasörü aç</button>
      ) : (
        <div className="suggestions">
          {SUGGESTIONS.map((s) => (
            <button key={s.title} className="suggestion" onClick={() => { if (s.ultra && mode !== 'ultra') actions.setMode('ultra'); actions.send(s.text); }}>
              <b>{s.title}{s.ultra ? <span className="mode-tag inline"><Icon name="bolt" size={10} /> Ultra</span> : null}</b>
              <span className="muted small">{s.desc}</span>
            </button>
          ))}
        </div>
      )}
      <div className="mode-explainer">
        <div><b>Ajan</b> — tek ajan; dosya okur/yazar, komut çalıştırır, gerektiğinde alt ajanlara iş devreder.</div>
        <div><b><Icon name="bolt" size={12} /> Ultra</b> — planlayıcı işi görevlere böler, kodlayıcı alt ajanlar paralel çalışır, inceleyici test eder ve sorunları düzelttirir.</div>
      </div>
    </div>
  );
}

function ApprovalDock({ sessionId }: { sessionId: string }) {
  const approvals = useStore((s) => s.approvals);
  const agents = useStore((s) => s.views[sessionId]?.agents);
  const list = useMemo(() => Object.values(approvals).filter((a) => a.sessionId === sessionId), [approvals, sessionId]);
  const [feedback, setFeedback] = useState('');
  const [showDiff, setShowDiff] = useState(true);
  const req: ApprovalRequest | undefined = list[0];
  useEffect(() => { setFeedback(''); }, [req?.id]);
  if (!req) return null;
  const decide = (allow: boolean, always = false) => api.call('approve', { id: req.id, decision: { allow, always, feedback: feedback || undefined } });
  const who = req.agentId ? agents?.[req.agentId]?.title ?? 'Alt ajan' : 'Ana ajan';
  const what = req.tool === 'run_command' ? 'Komut çalıştırmak istiyor' : req.tool === 'write_file' ? 'Dosya yazmak istiyor' : req.tool === 'edit_file' ? 'Dosya düzenlemek istiyor' : req.tool === 'delete_file' ? 'Dosya silmek istiyor' : req.title;
  return (
    <div className={`approval ${req.dangerous ? 'danger' : ''}`}>
      <div className="approval-head">
        <Icon name="shield" size={15} />
        <b>{who}</b> · {what}
        {list.length > 1 && <span className="badge">{list.length} bekleyen</span>}
        {req.dangerous && <span className="badge danger">Dikkat: {req.title}</span>}
      </div>
      {req.tool === 'run_command' && <pre className="approval-cmd">$ {req.args.command}</pre>}
      {req.args.path && req.tool !== 'run_command' && <div className="approval-path"><code>{req.args.path}</code>
        {req.diff && <span className="diffstat"><span className="add">+{req.diff.added}</span> <span className="del">−{req.diff.removed}</span></span>}
        {req.diff && <button className="link small" onClick={() => setShowDiff(!showDiff)}>{showDiff ? 'Gizle' : 'Farkı göster'}</button>}
      </div>}
      {req.detail && <div className="small muted">{req.detail}</div>}
      {req.diff && showDiff && <div className="approval-diff"><Diff patch={req.diff.patch} maxLines={400} /></div>}
      <div className="approval-actions">
        <input className="input" placeholder="Reddedersen ajana not (isteğe bağlı)…" value={feedback} onChange={(e) => setFeedback(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') decide(false); }} />
        <button className="btn danger-ghost" onClick={() => decide(false)}>Reddet</button>
        {!req.dangerous && <button className="btn ghost" onClick={() => decide(true, true)} title="Bu oturumda bu tür işlemlere bir daha sorma">Hep izin ver</button>}
        <button className="btn primary" autoFocus onClick={() => decide(true)}>İzin ver</button>
      </div>
    </div>
  );
}

function StatusLine({ sessionId }: { sessionId: string }) {
  const v = useStore((s) => s.views[sessionId]);
  const running = !!v?.running;
  const start = useMemo(() => {
    const items = v?.items ?? [];
    for (let i = items.length - 1; i >= 0; i--) if (items[i].type === 'user') return items[i].ts;
    return Date.now();
  }, [v?.items]);
  const now = useNow(running);
  const activeAgents = useMemo(() => Object.values(v?.agents ?? {}).filter((a) => a.status === 'running').length, [v?.agents]);
  if (!running) return null;
  return (
    <div className="statusline">
      <Spinner />
      <span>{v.phase || 'Çalışıyor'}</span>
      {activeAgents > 0 && <span className="badge info">{activeAgents} alt ajan aktif</span>}
      <span className="muted">{fmtDuration(Math.max(0, now - start))}</span>
      <span className="muted small">Esc ile durdur</span>
    </div>
  );
}

function Composer({ sessionId }: { sessionId: string | null }) {
  const [text, setText] = useState('');
  const mode = useStore((s) => s.mode);
  const permission = useStore((s) => s.permission);
  const running = useStore((s) => (sessionId ? !!s.views[sessionId]?.running : false));
  const ctxTokens = useStore((s) => (sessionId ? s.views[sessionId]?.contextTokens ?? 0 : 0));
  const ctxLen = useStore((s) => s.settings?.contextLength ?? 0);
  const model = useStore((s) => s.settings?.model ?? '');
  const ta = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(260, el.scrollHeight) + 'px';
  }, [text]);

  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape' && running) actions.stop(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [running]);

  const submit = () => {
    const t = text.trim();
    if (!t || running) return;
    if (t === '/yeni' || t === '/new') { actions.newSession(); setText(''); return; }
    setText('');
    actions.send(t);
  };
  const pct = ctxLen ? Math.min(100, Math.round((ctxTokens / ctxLen) * 100)) : 0;

  return (
    <div className="composer">
      <div className="composer-box">
        <textarea
          ref={ta}
          value={text}
          placeholder={mode === 'ultra' ? 'Ne yapılsın? Ultra mod: planlanır, alt ajanlar paralel kodlar, inceleyici test eder…' : 'Ne yapmak istiyorsun? (Enter gönderir, Shift+Enter yeni satır, /init proje özeti)'}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); }
          }}
          rows={1}
        />
        <div className="composer-bar">
          <div className="seg">
            <button className={mode === 'agent' ? 'on' : ''} onClick={() => actions.setMode('agent')} title="Tek ajan (gerekirse alt ajanlara devreder)">Ajan</button>
            <button className={mode === 'ultra' ? 'on ultra' : ''} onClick={() => actions.setMode('ultra')} title="Planlayıcı + paralel alt ajanlar + inceleyici"><Icon name="bolt" size={12} /> Ultra</button>
          </div>
          <select className="select small" value={permission} onChange={(e) => actions.setPermission(e.target.value as any)} title="İzin modu">
            <option value="ask">🛡 Her şeyi sor</option>
            <option value="auto-edit">✏️ Düzenlemeler otomatik</option>
            <option value="yolo">⚡ Tam otomatik</option>
          </select>
          <button className="model-pill" onClick={() => setState({ modal: 'settings' })} title="Model ayarları">
            <Icon name="cpu" size={12} /> {model || 'model seç'}
          </button>
          <div className="spacer" />
          {ctxLen > 0 && ctxTokens > 0 && (
            <div className="ctx-meter" title={`Bağlam: ${ctxTokens} / ${ctxLen} token`}>
              <div className="ctx-bar"><div style={{ width: pct + '%' }} className={pct > 80 ? 'hot' : ''} /></div>
              <span className="small muted">{fmtTokens(ctxTokens)}/{fmtTokens(ctxLen)}</span>
            </div>
          )}
          {running ? (
            <button className="btn stop" onClick={() => actions.stop()}><Icon name="stop" size={13} /> Durdur</button>
          ) : (
            <button className="btn primary send" disabled={!text.trim()} onClick={submit}><Icon name="send" size={14} /></button>
          )}
        </div>
      </div>
    </div>
  );
}

export function Chat() {
  const currentId = useStore((s) => s.currentId);
  const view = useStore((s) => (s.currentId ? s.views[s.currentId] : undefined));
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  useEffect(() => { stick.current = true; }, [currentId]);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  });

  return (
    <div className="chat">
      <div className="transcript" ref={scroller} onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      }}>
        <div className="transcript-inner">
          {!view || view.items.length === 0 ? <Welcome /> : (
            <ItemList items={view.items} agents={view.agents} sessionId={view.id} running={view.running} />
          )}
        </div>
      </div>
      {currentId && <StatusLine sessionId={currentId} />}
      {currentId && <ApprovalDock sessionId={currentId} />}
      <Composer sessionId={currentId} />
    </div>
  );
}
