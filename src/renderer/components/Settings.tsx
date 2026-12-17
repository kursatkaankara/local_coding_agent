import React, { useEffect, useState } from 'react';
import type { Settings as S } from '../../core/types';
import { actions, getState, setState, toast, useStore } from '../store';
import { api, openExternal } from '../api';
import { CopyText, Icon, Modal, Spinner, fmtBytes } from './ui';

export interface ModelRow { name: string; size?: number; parameterSize?: string; quantization?: string }

export function useModels(deps: any[] = []) {
  const [models, setModels] = useState<ModelRow[] | null>(null);
  const [error, setError] = useState('');
  const reload = () => {
    api.call('listModels').then((m) => { setModels(m); setError(''); }).catch((e) => { setModels([]); setError(e.message); });
  };
  useEffect(reload, deps);
  return { models, error, reload };
}

export function PullButton({ model, onDone, label = 'İndir' }: { model: string; onDone?: () => void; label?: string }) {
  const pull = useStore((s) => s.pulls[model]);
  useEffect(() => {
    if (pull?.done && pull.status === 'success') onDone?.();
    if (pull?.done && pull.error) toast(`${model}: ${pull.error}`, 'error');
  }, [pull?.done]);
  const active = pull && !pull.done;
  if (active) {
    const pct = pull.total ? Math.round(((pull.completed ?? 0) / pull.total) * 100) : 0;
    return (
      <div className="pull-progress">
        <div className="bar"><div style={{ width: `${pct}%` }} /></div>
        <span className="small muted">{pull.total ? `${pct}% · ${fmtBytes(pull.completed)} / ${fmtBytes(pull.total)}` : pull.status}</span>
        <button className="btn tiny ghost" onClick={() => api.call('cancelPull', { model })}>İptal</button>
      </div>
    );
  }
  return (
    <button className="btn small" onClick={() => api.call('pullModel', { model }).catch((e) => toast(e.message, 'error'))}>
      <Icon name="download" size={13} /> {label}
    </button>
  );
}

export function ModelCatalog({ installed, onPulled, onUse }: { installed: string[]; onPulled: () => void; onUse: (m: string) => void }) {
  const boot = useStore((s) => s.boot);
  if (!boot) return null;
  const rec = boot.recommendation;
  const has = (n: string) => installed.some((i) => i === n || i === `${n}:latest`);
  return (
    <div className="catalog">
      {boot.catalog.map((m) => {
        const fits = boot.ramGB >= m.minRamGB;
        const recommended = m.name === rec.model || m.name === rec.workerModel;
        return (
          <div key={m.name} className={`catalog-row ${fits ? '' : 'nofit'}`}>
            <div className="catalog-info">
              <div><b>{m.label}</b> <code className="small">{m.name}</code>{recommended && <span className="badge ok">Önerilen</span>}{!fits && <span className="badge">{m.minRamGB} GB+ RAM</span>}</div>
              <div className="small muted">{m.description} · ~{m.sizeGB} GB</div>
            </div>
            <div className="catalog-act">
              {has(m.name) ? <button className="btn small ghost" onClick={() => onUse(m.name)}><Icon name="check" size={13} /> Kullan</button> : <PullButton model={m.name} onDone={onPulled} />}
            </div>
          </div>
        );
      })}
    </div>
  );
}

const CTX_OPTIONS = [8192, 16384, 32768, 49152, 65536, 131072];

const KEEP_ALIVE_OPTIONS: [string, string][] = [
  ['0', 'Hemen (her yanıttan sonra — en az RAM, en yavaş)'],
  ['5m', '5 dakika sonra'],
  ['10m', '10 dakika sonra (önerilen)'],
  ['30m', '30 dakika sonra'],
  ['1h', '1 saat sonra'],
  ['-1', 'Hiç (uygulama kapanana kadar bellekte kalsın)'],
];

export function SettingsModal() {
  const settings = useStore((s) => s.settings);
  const boot = useStore((s) => s.boot);
  const [draft, setDraft] = useState<S | null>(settings);
  const [ping, setPing] = useState<{ ok: boolean; version?: string; error?: string } | null>(null);
  const [tab, setTab] = useState<'llm' | 'models' | 'agent' | 'safety'>('llm');
  const [customModel, setCustomModel] = useState('');
  const { models, error, reload } = useModels([settings?.baseUrl, settings?.provider]);
  useEffect(() => setDraft(settings), [settings]);
  if (!draft || !settings) return null;
  const set = <K extends keyof S>(k: K, v: S[K]) => setDraft({ ...draft, [k]: v });
  const dirty = JSON.stringify(draft) !== JSON.stringify(settings);
  const save = async () => {
    await actions.saveSettings(draft);
    toast('Ayarlar kaydedildi');
    reload();
  };
  const test = async () => {
    setPing(null);
    const r = await api.call('ping', { override: { provider: draft.provider, baseUrl: draft.baseUrl, apiKey: draft.apiKey } });
    setPing(r);
  };
  const presets = [
    { id: 'ollama', label: 'Ollama', provider: 'ollama' as const, url: 'http://127.0.0.1:11434', desc: 'Önerilen. Kolay kurulum, model indirme uygulamadan.' },
    { id: 'lmstudio', label: 'LM Studio (MLX)', provider: 'openai' as const, url: 'http://127.0.0.1:1234/v1', desc: 'Apple Silicon için MLX modelleri, genelde daha hızlı.' },
    { id: 'llamacpp', label: 'llama.cpp / diğer', provider: 'openai' as const, url: 'http://127.0.0.1:8080/v1', desc: 'OpenAI uyumlu herhangi bir sunucu.' },
  ];
  const modelNames = (models ?? []).map((m) => m.name);
  const modelOptions = (value: string) => {
    const list = [...modelNames];
    if (value && !list.includes(value)) list.unshift(value);
    return list;
  };
  return (
    <Modal title="Ayarlar" wide onClose={() => setState({ modal: null })}
      footer={<>
        <span className="muted small">v{boot?.version} · {boot?.ramGB} GB RAM</span>
        <div className="spacer" />
        <button className="btn ghost" onClick={() => setState({ modal: 'setup' })}>Kurulum sihirbazı</button>
        <button className="btn ghost" onClick={() => setState({ modal: null })}>Kapat</button>
        <button className="btn primary" disabled={!dirty} onClick={save}>Kaydet</button>
      </>}>
      <div className="tabs">
        {([['llm', 'LLM sunucusu'], ['models', 'Modeller'], ['agent', 'Ajan'], ['safety', 'Güvenlik']] as const).map(([id, l]) => (
          <button key={id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>{l}</button>
        ))}
      </div>

      {tab === 'llm' && (
        <div className="form">
          <div className="preset-grid">
            {presets.map((p) => (
              <button key={p.id} className={`preset ${draft.provider === p.provider && draft.baseUrl === p.url ? 'on' : ''}`}
                onClick={() => setDraft({ ...draft, provider: p.provider, baseUrl: p.url })}>
                <b>{p.label}</b><span className="small muted">{p.desc}</span>
              </button>
            ))}
          </div>
          <label>API türü
            <select className="select" value={draft.provider} onChange={(e) => set('provider', e.target.value as any)}>
              <option value="ollama">Ollama (yerel API)</option>
              <option value="openai">OpenAI uyumlu (/v1/chat/completions)</option>
            </select>
          </label>
          <label>Sunucu adresi
            <input className="input" value={draft.baseUrl} onChange={(e) => set('baseUrl', e.target.value)} />
          </label>
          {draft.provider === 'openai' && (
            <label>API anahtarı (yerel sunucular için gerekmez)
              <input className="input" type="password" value={draft.apiKey} onChange={(e) => set('apiKey', e.target.value)} />
            </label>
          )}
          <div className="row">
            <button className="btn" onClick={test}><Icon name="refresh" size={13} /> Bağlantıyı test et</button>
            {ping && (ping.ok ? <span className="ok-text">✓ Bağlandı {ping.version ? `(v${ping.version})` : ''}</span> : <span className="err-text">✗ Bağlanamadı: {ping.error}</span>)}
          </div>
          {draft.provider === 'ollama' && (
            <div className="hint">
              <b>Ollama kurulu değil mi?</b> <button className="link" onClick={() => openExternal('https://ollama.com/download')}>ollama.com/download</button> veya Terminal'de:
              <CopyText text="brew install ollama && brew services start ollama" />
              <span className="small muted">Alt ajanların gerçekten paralel çalışması için (bellek yeterliyse):</span>
              <CopyText text="launchctl setenv OLLAMA_NUM_PARALLEL 2 && brew services restart ollama" />
            </div>
          )}
        </div>
      )}

      {tab === 'models' && (
        <div className="form">
          {error && <div className="error-box small">Model listesi alınamadı: {error}</div>}
          <label>Ana model (sohbet, planlayıcı)
            <select className="select" value={draft.model} onChange={(e) => set('model', e.target.value)}>
              <option value="">— seç —</option>
              {modelOptions(draft.model).map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </label>
          <label>Alt ajan modeli
            <select className="select" value={draft.workerModel} onChange={(e) => set('workerModel', e.target.value)}>
              <option value="">Ana modelle aynı (önerilen: bellekte tek model)</option>
              {modelOptions(draft.workerModel).map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </label>
          <div className="row">
            <input className="input" placeholder="Başka bir model adı (ör. qwen3-coder:30b-a3b-q8_0)" value={customModel} onChange={(e) => setCustomModel(e.target.value)} />
            {draft.provider === 'ollama' && customModel && <PullButton model={customModel.trim()} onDone={reload} />}
            {customModel && <button className="btn small ghost" onClick={() => { set('model', customModel.trim()); }}>Ana model yap</button>}
          </div>
          {models && models.length > 0 && (
            <div className="installed">
              <div className="label">Yüklü modeller</div>
              {models.map((m) => (
                <div key={m.name} className="installed-row">
                  <code>{m.name}</code>
                  <span className="small muted">{[m.parameterSize, m.quantization, fmtBytes(m.size)].filter(Boolean).join(' · ')}</span>
                  <div className="spacer" />
                  <button className="btn tiny ghost" onClick={() => set('model', m.name)}>Ana</button>
                  <button className="btn tiny ghost" onClick={() => set('workerModel', m.name)}>Alt ajan</button>
                  {draft.provider === 'ollama' && <button className="icon-btn" title="Sil" onClick={async () => {
                    if (confirm(`${m.name} silinsin mi?`)) { await api.call('deleteModel', { model: m.name }); reload(); }
                  }}><Icon name="trash" size={13} /></button>}
                </div>
              ))}
            </div>
          )}
          {draft.provider === 'ollama' ? (
            <>
              <div className="label">Önerilen modeller (Mac'in: {boot?.ramGB} GB RAM)</div>
              <ModelCatalog installed={modelNames} onPulled={reload} onUse={(m) => set('model', m)} />
            </>
          ) : (
            <div className="hint">Modelleri LM Studio içinden indir ve sunucuyu başlat (Developer → Start Server). Araç çağırma (tool use) destekleyen bir model seç: Qwen3-Coder, Qwen3, gpt-oss, Devstral.</div>
          )}
        </div>
      )}

      {tab === 'agent' && (
        <div className="form">
          <label>Bağlam penceresi (context)
            <select className="select" value={draft.contextLength} onChange={(e) => set('contextLength', Number(e.target.value))}>
              {CTX_OPTIONS.map((c) => <option key={c} value={c}>{c / 1024}K token{c === boot?.recommendation.contextLength ? ' (önerilen)' : ''}</option>)}
            </select>
            <span className="small muted">Büyük bağlam daha fazla RAM kullanır. Ajanlar için en az 16K önerilir.</span>
          </label>
          <label>Paralel alt ajan sayısı: <b>{draft.maxParallelAgents}</b>
            <input type="range" min={1} max={6} value={draft.maxParallelAgents} onChange={(e) => set('maxParallelAgents', Number(e.target.value))} />
            <span className="small muted">Ollama'da OLLAMA_NUM_PARALLEL ayarı da en az bu kadar olmalı; yoksa istekler sırayla işlenir.</span>
          </label>
          <label>Sıcaklık (temperature): <b>{draft.temperature.toFixed(2)}</b>
            <input type="range" min={0} max={1} step={0.05} value={draft.temperature} onChange={(e) => set('temperature', Number(e.target.value))} />
          </label>
          <label>Düşünme modu (reasoning)
            <select className="select" value={draft.think} onChange={(e) => set('think', e.target.value as any)}>
              <option value="auto">Model varsayılanı</option>
              <option value="on">Açık (daha akıllı, daha yavaş)</option>
              <option value="off">Kapalı (daha hızlı)</option>
            </select>
          </label>
          <div className="grid2">
            <label>Ajan başına maks. adım
              <input className="input" type="number" min={5} max={200} value={draft.maxSteps} onChange={(e) => set('maxSteps', Number(e.target.value))} />
            </label>
            <label>Ultra: düzeltme turu
              <input className="input" type="number" min={0} max={5} value={draft.maxFixRounds} onChange={(e) => set('maxFixRounds', Number(e.target.value))} />
            </label>
            <label>Komut zaman aşımı (sn)
              <input className="input" type="number" min={10} max={1800} value={draft.commandTimeoutSec} onChange={(e) => set('commandTimeoutSec', Number(e.target.value))} />
            </label>
            <label>Araç çağırma
              <select className="select" value={draft.toolMode} onChange={(e) => set('toolMode', e.target.value as any)}>
                <option value="auto">Otomatik</option>
                <option value="native">Yerel (native tool calling)</option>
                <option value="prompt">Metin tabanlı (eski modeller)</option>
              </select>
            </label>
          </div>
          {draft.provider === 'ollama' ? (
            <>
              <label>Model boşta kalınca bellekten çıkarılsın
                <select className="select" value={draft.keepAlive} onChange={(e) => set('keepAlive', e.target.value)}>
                  {!KEEP_ALIVE_OPTIONS.some(([v]) => v === draft.keepAlive) && <option value={draft.keepAlive}>{draft.keepAlive}</option>}
                  {KEEP_ALIVE_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
                <span className="small muted">Model ilk istekte belleğe yüklenir; son yanıttan bu kadar süre sonra Ollama onu RAM'den çıkarır. Kısa süre RAM'i erken boşaltır ama bir sonraki istekte yeniden yükleme (birkaç saniye) gerekir.</span>
              </label>
              <label className="check">
                <input type="checkbox" checked={draft.unloadOnQuit} onChange={(e) => set('unloadOnQuit', e.target.checked)} />
                <span><b>Uygulama kapanınca modeli bellekten çıkar</b><br /><span className="small muted">Bu uygulamanın kullandığı modeller çıkışta hemen RAM'den silinir; başka programların yüklediği modellere dokunulmaz.</span></span>
              </label>
            </>
          ) : (
            <div className="hint small">Bellek yönetimini LM Studio / llama.cpp kendisi yapar: LM Studio'da modelin "Auto-unload / TTL" ayarını kullan ya da modeli oradan çıkar.</div>
          )}
        </div>
      )}

      {tab === 'safety' && (
        <div className="form">
          <label>Varsayılan izin modu
            <select className="select" value={draft.permissionMode} onChange={(e) => { set('permissionMode', e.target.value as any); actions.setPermission(e.target.value as any); }}>
              <option value="ask">Her şeyi sor — dosya yazma ve komutlar için onay ister</option>
              <option value="auto-edit">Düzenlemeler otomatik — proje içindeki dosya değişiklikleri serbest, komutlar için onay</option>
              <option value="yolo">Tam otomatik — onay sormaz (tehlikeli komutlar hariç)</option>
            </select>
          </label>
          <label className="check">
            <input type="checkbox" checked={draft.sandboxCommands} onChange={(e) => set('sandboxCommands', e.target.checked)} />
            <span><b>Komutları macOS sandbox içinde çalıştır</b><br /><span className="small muted">Komutlar proje klasörü ve paket önbellekleri dışına yazamaz (sandbox-exec). Tam otomatik modda önerilir.</span></span>
          </label>
          <div className="hint">
            <Icon name="shield" size={13} /> Her zaman korunanlar: proje dışına dosya yazma, <code>sudo</code>, <code>rm -rf /</code>, <code>git push --force</code> gibi tehlikeli komutlar mod ne olursa olsun onay ister. Dosya değişiklikleri her turda kaydedilir ve "Geri al" ile geri alınabilir.
          </div>
        </div>
      )}
    </Modal>
  );
}

export function SetupWizard() {
  const boot = useStore((s) => s.boot);
  const settings = useStore((s) => s.settings);
  const workspace = useStore((s) => s.workspace);
  const [step, setStep] = useState(0);
  const [ping, setPing] = useState<{ ok: boolean; version?: string; error?: string } | null>(null);
  const [provider, setProvider] = useState<'ollama' | 'lmstudio'>(settings?.provider === 'openai' ? 'lmstudio' : 'ollama');
  const { models, reload } = useModels([ping?.ok, provider]);
  const rec = boot?.recommendation;

  const check = async () => {
    setPing(null);
    const url = provider === 'ollama' ? 'http://127.0.0.1:11434' : 'http://127.0.0.1:1234/v1';
    const prov = provider === 'ollama' ? 'ollama' : 'openai';
    // keep a custom server address if the provider type did not change
    if (getState().settings?.provider !== prov) await actions.saveSettings({ provider: prov, baseUrl: url });
    const r = await api.call('ping');
    setPing(r);
    if (r.ok) reload();
  };
  useEffect(() => { check(); }, [provider]);
  useEffect(() => {
    if (ping?.ok) return;
    const t = setInterval(check, 5000);
    return () => clearInterval(t);
  }, [ping?.ok, provider]);

  const useModel = async (m: string) => {
    await actions.saveSettings({
      model: m,
      contextLength: rec?.contextLength ?? 32768,
      maxParallelAgents: rec?.maxParallelAgents ?? 2,
      workerModel: rec?.workerModel && (models ?? []).some((x) => x.name === rec.workerModel) ? rec.workerModel : '',
    });
    setStep(2);
  };
  const finish = async () => {
    await actions.saveSettings({ setupDone: true });
    setState({ modal: workspace ? null : 'folder' });
  };
  const installed = (models ?? []).map((m) => m.name);
  const recInstalled = rec && installed.some((n) => n === rec.model || n === `${rec.model}:latest`);

  return (
    <Modal title="Kurulum" wide onClose={settings?.setupDone ? () => setState({ modal: null }) : undefined}>
      <div className="steps">
        {['LLM motoru', 'Model', 'Hazır'].map((s, i) => (
          <div key={s} className={`step ${i === step ? 'on' : ''} ${i < step ? 'done' : ''}`}><span>{i < step ? '✓' : i + 1}</span>{s}</div>
        ))}
      </div>

      {step === 0 && (
        <div className="form">
          <p>Bu uygulama yapay zekâyı tamamen <b>senin Mac'inde</b> çalıştırır. Bir yerel LLM motoru gerekli:</p>
          <div className="preset-grid two">
            <button className={`preset ${provider === 'ollama' ? 'on' : ''}`} onClick={() => setProvider('ollama')}>
              <b>Ollama (önerilen)</b><span className="small muted">Kurulumu en kolay. Modelleri bu uygulamadan indirebilirsin.</span>
            </button>
            <button className={`preset ${provider === 'lmstudio' ? 'on' : ''}`} onClick={() => setProvider('lmstudio')}>
              <b>LM Studio (MLX)</b><span className="small muted">Apple Silicon'da MLX ile genelde daha hızlı; modelleri LM Studio'dan indirirsin.</span>
            </button>
          </div>
          {ping === null ? <div className="row"><Spinner /> Kontrol ediliyor…</div> : ping.ok ? (
            <div className="ok-box"><Icon name="check" /> {provider === 'ollama' ? `Ollama çalışıyor${ping.version ? ` (v${ping.version})` : ''}` : 'LM Studio sunucusu çalışıyor'}</div>
          ) : provider === 'ollama' ? (
            <div className="hint">
              <b>Ollama bulunamadı.</b> Kurmak için:
              <ol>
                <li><button className="link" onClick={() => openExternal('https://ollama.com/download')}>ollama.com/download</button> adresinden indirip aç, <i>veya</i> Terminal'de:
                  <CopyText text="brew install ollama && brew services start ollama" /></li>
                <li>Ollama açıldığında bu ekran otomatik algılar.</li>
              </ol>
            </div>
          ) : (
            <div className="hint">
              <b>LM Studio sunucusu bulunamadı.</b> <button className="link" onClick={() => openExternal('https://lmstudio.ai')}>lmstudio.ai</button> adresinden kur, bir model indir (ör. Qwen3-Coder 30B MLX), sonra <i>Developer → Start Server</i> (port 1234).
            </div>
          )}
          <div className="row end">
            <button className="btn ghost" onClick={check}><Icon name="refresh" size={13} /> Tekrar dene</button>
            <button className="btn primary" disabled={!ping?.ok} onClick={() => setStep(1)}>Devam</button>
          </div>
        </div>
      )}

      {step === 1 && (
        <div className="form">
          {provider === 'ollama' && rec ? (
            <>
              <div className="rec-card">
                <div className="small muted">Mac'in: {boot?.ramGB} GB RAM · Önerilen kurulum</div>
                <div className="rec-model"><Icon name="cpu" /> <b>{rec.model}</b>{rec.workerModel ? <> + alt ajanlar: <b>{rec.workerModel}</b></> : null}</div>
                <div className="small muted">{rec.note} Bağlam: {rec.contextLength / 1024}K · Paralel ajan: {rec.maxParallelAgents}</div>
                <div className="row">
                  {recInstalled ? <button className="btn primary" onClick={() => useModel(rec.model)}><Icon name="check" size={13} /> Bu modeli kullan</button>
                    : <PullButton model={rec.model} label={`${rec.model} indir`} onDone={() => { reload(); }} />}
                </div>
              </div>
              {installed.length > 0 && (
                <div className="installed">
                  <div className="label">Ya da yüklü bir modeli seç</div>
                  {installed.map((m) => (
                    <div key={m} className="installed-row"><code>{m}</code><div className="spacer" /><button className="btn tiny" onClick={() => useModel(m)}>Kullan</button></div>
                  ))}
                </div>
              )}
              <details>
                <summary className="small">Diğer modeller</summary>
                <ModelCatalog installed={installed} onPulled={reload} onUse={useModel} />
              </details>
            </>
          ) : (
            <div className="installed">
              <div className="label">LM Studio'daki modeller</div>
              {(models ?? []).map((m) => (
                <div key={m.name} className="installed-row"><code>{m.name}</code><div className="spacer" /><button className="btn tiny" onClick={() => useModel(m.name)}>Kullan</button></div>
              ))}
              {models && models.length === 0 && <p className="muted small">Model yok. LM Studio'da bir model indirip yükle.</p>}
            </div>
          )}
          <div className="row end">
            <button className="btn ghost" onClick={() => setStep(0)}>Geri</button>
          </div>
        </div>
      )}

      {step === 2 && (
        <div className="form center">
          <div className="welcome-logo"><Icon name="check" size={28} /></div>
          <h3>Hazırsın!</h3>
          <p className="muted">Model: <b>{settings?.model}</b>. Şimdi bir proje klasörü aç (veya yeni bir klasör oluştur) ve ne yapmak istediğini yaz.</p>
          <p className="small muted">İpucu: <b>Ultra</b> modda istekler planlanır, alt ajanlar paralel kodlar ve inceleyici test eder.</p>
          <div className="row center">
            <button className="btn primary" onClick={finish}>Başla</button>
          </div>
        </div>
      )}
    </Modal>
  );
}
