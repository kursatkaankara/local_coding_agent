// End-to-end test against a REAL Ollama server and small model (used in CI on macOS).
//   OLLAMA_MODEL=qwen3:1.7b node scripts/ollama-e2e.mjs
//
// Two kinds of checks:
//  - integration (always fatal): the app talks to Ollama, the model's tool calls are executed,
//    no API/LLM errors, every scenario finishes within its time limit.
//  - task outcome (did the model actually solve the task): a tiny CPU-only model in CI often
//    gets these wrong, so they are reported as warnings. Set E2E_STRICT=1 to make them fatal.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { CoreApp } = require('../dist/test-core.cjs');

const model = process.env.OLLAMA_MODEL ?? 'qwen3:1.7b';
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-e2e-data-'));
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'lca-e2e-ws-'));
fs.writeFileSync(path.join(ws, 'math.js'), 'function add(a, b) {\n  return a - b;\n}\nmodule.exports = { add };\n');

const app = new CoreApp(dataDir, 'e2e');
app.init();
await app.saveSettings({ ...(process.env.E2E_BASE_URL ? { baseUrl: process.env.E2E_BASE_URL } : {}), model, contextLength: 8192, think: 'off', setupDone: true, maxSteps: 12, maxParallelAgents: 2, maxFixRounds: 0 });
console.log('ping:', await app.ping());
console.log('models:', (await app.listModels()).map((m) => m.name));
console.log('caps:', await app.modelInfo(model));

const STRICT = process.env.E2E_STRICT === '1';
// CPU-only CI runners are slow (a single model call can take 1-2 minutes), so a time limit alone
// cannot tell a hang from slow progress. A scenario that hits its limit counts as an integration
// failure only if the session was stalled (no streamed text, tool or agent activity) for STALL_MS.
const SCENARIO_TIMEOUT_MS = Number(process.env.E2E_SCENARIO_TIMEOUT_SEC ?? 1200) * 1000;
const ULTRA_TIMEOUT_MS = Number(process.env.E2E_ULTRA_TIMEOUT_SEC ?? 2400) * 1000;
const STALL_MS = Number(process.env.E2E_STALL_SEC ?? 600) * 1000;

function waitDone(id, timeoutMs) {
  const state = { lastActivity: Date.now() };
  const finished = new Promise((resolve) => {
    const timer = setTimeout(() => { off(); resolve(false); }, timeoutMs);
    const off = app.on((ev) => {
      if (ev.sessionId !== id) return;
      state.lastActivity = Date.now();
      if (ev.type === 'session.status' && !ev.running) { clearTimeout(timer); off(); resolve(true); }
    });
  });
  return { finished, state };
}

function dump(s) {
  for (const it of s.items) {
    if (it.type === 'tool') console.log(`  [tool] ${it.name} ${JSON.stringify(it.args).slice(0, 160)} -> ${it.status}: ${(it.result ?? '').slice(0, 160).replace(/\n/g, ' ')}`);
    else if (it.type === 'assistant') console.log(`  [assistant] ${(it.text ?? '').slice(0, 300).replace(/\n/g, ' ')}`);
    else if (it.type === 'error') console.log(`  [error] ${it.text}`);
    else console.log(`  [${it.type}]`);
  }
}

const results = [];
async function scenario(name, prompt, mode, check) {
  const s = await app.createSession(ws);
  const t0 = Date.now();
  const limit = mode === 'ultra' ? ULTRA_TIMEOUT_MS : SCENARIO_TIMEOUT_MS;
  const done = waitDone(s.id, limit);
  await app.send(s.id, prompt, mode, 'yolo');
  const finished = await done.finished;
  const idleMs = Date.now() - done.state.lastActivity;
  if (!finished) { await app.stop(s.id); await new Promise((r) => setTimeout(r, 2000)); }
  const res = await app.getSession(s.id);
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`\n=== ${name} (${mode}) in ${secs}s`);
  dump(res);
  for (const a of Object.values(res.agents)) console.log(`  [agent] ${a.role} ${a.title}: ${a.status}`);

  const all = [...res.items, ...Object.values(res.agents).flatMap((a) => a.items)];
  const errors = all.filter((i) => i.type === 'error').map((i) => i.text);
  const toolRuns = all.filter((i) => i.type === 'tool' && (i.status === 'done' || i.status === 'error'));
  const integration = [];
  if (!finished && idleMs >= STALL_MS) integration.push(`stalled: no activity for ${Math.round(idleMs / 1000)}s (limit ${limit / 1000}s)`);
  if (errors.length) integration.push(`errors: ${errors.join(' | ')}`);
  if (!toolRuns.length) integration.push('the model made no tool call that the app executed');
  const solved = finished && !!check(res);

  const status = integration.length ? 'FAIL' : solved ? 'PASS' : 'WARN';
  const outcomeNote = !finished ? `still working when the ${limit / 1000}s limit was reached (slow CPU-only runner)` : 'model did not complete the task correctly';
  results.push({ name, mode, secs, status, detail: integration.join('; ') || (solved ? '' : outcomeNote) });
  if (status === 'FAIL') console.log(`FAIL ${name}: ${integration.join('; ')}`);
  else if (status === 'WARN') console.log(`WARN ${name}: ${outcomeNote}`);
  else console.log(`PASS ${name}`);
}

await scenario('create file', 'Create a file named hello.txt that contains exactly the text: hello world', 'agent',
  () => fs.existsSync(path.join(ws, 'hello.txt')) && fs.readFileSync(path.join(ws, 'hello.txt'), 'utf8').includes('hello world'));

await scenario('fix bug', 'The add function in math.js is wrong: it subtracts. Fix it so it returns a + b. Use edit_file.', 'agent',
  () => /return a \+ b/.test(fs.readFileSync(path.join(ws, 'math.js'), 'utf8')));

await scenario('ultra', 'Create a file greet.js that exports a function greet(name) returning "Hello, " + name. Keep it tiny: one task is enough.', 'ultra',
  (r) => fs.existsSync(path.join(ws, 'greet.js')) || r.items.some((i) => i.type === 'plan'));

app.shutdown();

const fails = results.filter((r) => r.status === 'FAIL');
const warns = results.filter((r) => r.status === 'WARN');
console.log(`\nintegration failures: ${fails.length}, task-outcome warnings: ${warns.length}`);
if (process.env.GITHUB_ACTIONS) {
  for (const w of warns) console.log(`::warning title=E2E ${w.name}::${model}: ${w.detail} (not an integration error)`);
  for (const f of fails) console.log(`::error title=E2E ${f.name}::${f.detail}`);
}
if (process.env.GITHUB_STEP_SUMMARY) {
  const icon = { PASS: '✅', WARN: '⚠️', FAIL: '❌' };
  const rows = results.map((r) => `| ${icon[r.status]} ${r.status} | ${r.name} (${r.mode}) | ${r.secs}s | ${r.detail} |`).join('\n');
  fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
    `### Real Ollama E2E — \`${model}\`\n\n| Result | Scenario | Time | Detail |\n|---|---|---|---|\n${rows}\n\n` +
    `⚠️ = the app worked but the small model did not solve the task, or was still working at the time limit on this slow runner (not counted as a failure unless E2E_STRICT=1).\n`);
}
process.exit(fails.length || (STRICT && warns.length) ? 1 : 0);
