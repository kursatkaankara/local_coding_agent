// Drives the web UI against a scripted mock LLM and takes screenshots.
//   node scripts/ui-smoke.mjs <outDir>
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startMock, call, turnToolResults as toolResults } from '../test/mock-llm.mjs';

const require = createRequire(import.meta.url);
const core = require('../dist/test-core.cjs');
const { chromium } = require('playwright');

const out = process.argv[2] ?? 'shots';
fs.mkdirSync(out, { recursive: true });

const role = (req) => {
  const s = req.system;
  if (s.includes('lead engineer (orchestrator)')) return 'planner';
  if (s.includes('coder sub-agent')) return 'coder';
  if (s.includes('reviewer/tester sub-agent')) return 'reviewer';
  if (s.includes('explorer sub-agent')) return 'explorer';
  return 'main';
};

let reviewRound = 0;
const brain = async (req) => {
  const r = role(req);
  const tr = toolResults(req);
  const d = 350;
  if (r === 'main') {
    const user = req.messages.filter((m) => m.role === 'user').at(-1).content;
    if (/onay/.test(user)) {
      if (!tr.length || tr.at(-1).name !== 'run_command' && tr.length < 2) {
        if (!tr.length) return { delay: d, tool_calls: [call('write_file', { path: 'notes.md', content: '# Notlar\n\n- madde 1\n' })] };
        return { delay: d, tool_calls: [call('run_command', { command: 'npm install left-pad' })] };
      }
      return { delay: d, content: 'Tamam, işlemler bitti.' };
    }
    if (!tr.length) return { delay: d, thinking: 'Kullanıcı bir selamlama fonksiyonu istiyor. Önce proje yapısına bakmalıyım.', content: 'Önce projeye bakıyorum.', tool_calls: [call('list_dir', {})] };
    if (tr.length === 1) return { delay: d, tool_calls: [call('read_file', { path: 'src/index.js' })] };
    if (tr.length === 2) return { delay: d, tool_calls: [call('edit_file', { path: 'src/index.js', old_string: "console.log('hello');", new_string: "function greet(name) {\n  return `Merhaba, ${name}!`;\n}\n\nconsole.log(greet('Dünya'));" })] };
    if (tr.length === 3) return { delay: d, tool_calls: [call('run_command', { command: 'node src/index.js' })] };
    return { delay: d, content: '`src/index.js` dosyasına **greet** fonksiyonunu ekledim ve çalıştırdım:\n\n```bash\n$ node src/index.js\nMerhaba, Dünya!\n```\n\nBaşka bir şey ister misin?' };
  }
  if (r === 'planner') {
    if (!tr.length) return { delay: d, thinking: 'İstek: hesap makinesi modülü + testler + CLI. Önce yapıya bakayım.', tool_calls: [call('list_dir', {})] };
    if (tr.length === 1) {
      return { delay: d, content: 'Planı hazırladım; görevleri alt ajanlara dağıtıyorum.', tool_calls: [call('submit_plan', {
        summary: 'Hesap makinesi: çekirdek modül (calc.js), CLI arayüzü (cli.js) ve node:test ile testler.',
        tasks: [
          { id: 't1', title: 'Hesap modülü', agent: 'coder', instructions: 'calc.js: add, sub, mul, div fonksiyonları', files: ['src/calc.js'] },
          { id: 't2', title: 'Testler', agent: 'coder', instructions: 'test/calc.test.js', files: ['test/calc.test.js'] },
          { id: 't3', title: 'CLI', agent: 'coder', instructions: 'src/cli.js', files: ['src/cli.js'], depends_on: ['t1'] },
        ],
        verification: ['node --test'],
      })] };
    }
    return { delay: d, content: '## Bitti ✅\n\nHesap makinesi hazır:\n\n| Dosya | Açıklama |\n|---|---|\n| `src/calc.js` | dört işlem |\n| `src/cli.js` | komut satırı |\n| `test/calc.test.js` | testler |\n\nÇalıştırmak için: `node src/cli.js 3 + 4`' };
  }
  if (r === 'coder') {
    const task = req.messages[0].content;
    const m = task.match(/YOUR TASK \((\w+)\)/)?.[1] ?? 'fix';
    const id = m.startsWith('fix') ? 'fix' : m;
    const files = { t1: ['src/calc.js', 'exports.add=(a,b)=>a+b;\nexports.sub=(a,b)=>a-b;\nexports.mul=(a,b)=>a*b;\nexports.div=(a,b)=>a/b;\n'], t2: ['test/calc.test.js', "const t=require('node:test');\nconst a=require('node:assert');\nconst c=require('../src/calc');\nt.test('add',()=>a.equal(c.add(1,2),3));\n"], t3: ['src/cli.js', "const c=require('./calc');\nconst [x,op,y]=process.argv.slice(2);\nconsole.log({'+':c.add,'-':c.sub}[op](+x,+y));\n"] };
    if (!tr.length) {
      if (id === 'fix') return { delay: d * 2, tool_calls: [call('edit_file', { path: 'src/calc.js', old_string: 'exports.div=(a,b)=>a/b;', new_string: "exports.div=(a,b)=>{ if(b===0) throw new Error('sıfıra bölme'); return a/b; };" })] };
      return { delay: d * 2, tool_calls: [call('write_file', { path: files[id][0], content: files[id][1] })] };
    }
    if (tr.length === 1 && id !== 'fix') return { delay: d * 2, tool_calls: [call('run_command', { command: `node -e "require('./${files[id][0]}')" && echo ok` })] };
    return { delay: d, content: `${id} tamamlandı: \`${files[id]?.[0] ?? 'src/calc.js'}\` yazıldı ve doğrulandı.` };
  }
  if (r === 'reviewer') {
    if (!tr.length) return { delay: d, tool_calls: [call('run_command', { command: 'node --test' })] };
    reviewRound++;
    if (reviewRound % 2 === 1) return { delay: d, tool_calls: [call('submit_review', { approved: false, summary: 'Testler geçti ama sıfıra bölme kontrolü yok.', issues: [{ title: 'Sıfıra bölme', details: 'div(a, 0) hata fırlatmalı', files: ['src/calc.js'] }] })] };
    return { delay: d, tool_calls: [call('submit_review', { approved: true, summary: 'Tüm testler geçti, gereksinimler karşılandı.' })] };
  }
  return { content: '?' };
};

const mock = await startMock(brain, { capabilities: ['completion', 'tools', 'thinking'] });
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-ui-data-'));
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-proje-'));
fs.mkdirSync(path.join(ws, 'src'));
fs.writeFileSync(path.join(ws, 'src/index.js'), "console.log('hello');\n");
fs.writeFileSync(path.join(ws, 'package.json'), JSON.stringify({ name: 'demo', version: '1.0.0', scripts: { test: 'node --test' } }, null, 2));
fs.writeFileSync(path.join(ws, 'README.md'), '# Demo\n');

const app = new core.CoreApp(dataDir, '1.0.0');
app.init();
await app.saveSettings({ baseUrl: mock.url, model: '', maxParallelAgents: 2 });
const srv = await core.startServer(app, { staticDir: path.resolve('dist/renderer'), port: 0 });
console.log('server', srv.url, 'workspace', ws);

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
const shot = (name) => page.screenshot({ path: path.join(out, `${name}.png`) });
const waitIdle = async (autoApprove = false) => {
  const t0 = Date.now();
  while (Date.now() - t0 < 60000) {
    if (!(await page.$('.statusline'))) break;
    if (autoApprove && (await page.$('.approval'))) {
      if (!(await page.$('.approval-shot-taken'))) { await shot('05b-approval-auto-edit'); await page.evaluate(() => document.body.classList.add('approval-shot-taken')); }
      await page.locator('.approval .btn.primary').click();
    }
    await page.waitForTimeout(200);
  }
  await page.waitForTimeout(300);
};

await page.goto(srv.url);
await page.waitForSelector('.modal');
await page.waitForTimeout(800);
await shot('01-setup');
// Setup: provider check → continue
await page.getByRole('button', { name: 'Devam' }).click();
await page.waitForTimeout(500);
await shot('02-setup-model');
await page.locator('.installed-row button', { hasText: 'Kullan' }).first().click();
await page.getByRole('button', { name: 'Başla' }).click();
// Folder picker
await page.waitForSelector('.browser');
await page.locator('.modal .input.mono').fill(ws);
await page.locator('.modal .input.mono').press('Enter');
await page.waitForTimeout(300);
await shot('03-folder');
await page.getByRole('button', { name: 'Bu klasörü aç' }).click();
await page.waitForTimeout(500);
await shot('04-welcome');

// Agent mode turn
await page.locator('.composer textarea').fill("src/index.js'e bir greet fonksiyonu ekle ve çalıştır");
await page.locator('.composer textarea').press('Enter');
await page.waitForTimeout(900);
await shot('05-agent-running');
await waitIdle(true);
await page.locator('.tool', { hasText: 'Düzenlendi' }).locator('.tool-head').click();
await page.waitForTimeout(200);
await shot('06-agent-done');

// Ultra mode turn
await page.locator('.seg button', { hasText: 'Ultra' }).click();
await page.locator('.composer textarea').fill('Testleri olan bir hesap makinesi modülü ve CLI yaz');
await page.locator('.composer textarea').press('Enter');
await page.waitForSelector('.agents-group', { timeout: 20000 });
await page.waitForTimeout(1200);
await shot('07-ultra-running');
await page.locator('.agents-group .agent-chip').first().click();
await page.waitForTimeout(800);
await shot('08-ultra-agent-detail');
await waitIdle(true);
await page.locator('.rp-tabs button', { hasText: 'Değişiklikler' }).click();
await page.waitForTimeout(600);
await page.locator('.change-head').first().click();
await page.waitForTimeout(300);
await shot('09-ultra-done-changes');
await page.locator('.transcript').evaluate((el) => (el.scrollTop = 0));
await page.locator('.plan-card').scrollIntoViewIfNeeded();
await page.waitForTimeout(200);
await shot('10-ultra-plan');

// Approval flow in ask mode
await page.locator('.seg button', { hasText: 'Ajan' }).click();
await page.locator('.composer select').selectOption('ask');
await page.getByRole('button', { name: /Yeni sohbet/ }).click();
await page.locator('.composer textarea').fill('onay testi: not dosyası yaz ve paket kur');
await page.locator('.composer textarea').press('Enter');
await page.waitForTimeout(300);
if ((await page.locator('.user-msg').count()) !== 1) throw new Error('message did not go to the new session');
await page.waitForSelector('.approval', { timeout: 15000 }).catch(async (e) => { await shot('xx-fail'); throw e; });
await page.waitForTimeout(400);
await shot('11-approval-write');
await page.locator('.approval .btn.primary').click();
await page.waitForSelector('.approval-cmd', { timeout: 15000 });
await shot('12-approval-command');
await page.locator('.approval .input').fill('paket kurma, gerek yok');
await page.locator('.approval .btn.danger-ghost').click();
await waitIdle();
await shot('13-approval-done');

// Settings
await page.locator('.conn-pill').click();
await page.waitForSelector('.modal');
await page.locator('.tabs button', { hasText: 'Modeller' }).click();
await page.waitForTimeout(500);
await shot('14-settings-models');
await page.locator('.tabs button', { hasText: 'Ajan' }).click();
await shot('15-settings-agent');
await page.keyboard.press('Escape');

// Files panel + viewer
await page.locator('.rp-tabs button', { hasText: 'Dosyalar' }).click();
await page.waitForTimeout(400);
await page.locator('.tree-row', { hasText: 'src' }).click();
await page.waitForTimeout(300);
await page.locator('.tree-row', { hasText: 'calc.js' }).click();
await page.waitForTimeout(500);
await shot('16-file-viewer');

console.log('files:', fs.readdirSync(path.join(ws, 'src')));
console.log('calc.js:', fs.readFileSync(path.join(ws, 'src/calc.js'), 'utf8'));
console.log('notes exists:', fs.existsSync(path.join(ws, 'notes.md')));
console.log('ERRORS:', errors.length ? errors : 'none');
await browser.close();
app.shutdown();
await srv.close();
await mock.close();
