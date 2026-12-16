// End-to-end test against a REAL Ollama server and small model (used in CI on macOS).
//   OLLAMA_MODEL=qwen3:1.7b node scripts/ollama-e2e.mjs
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
await app.saveSettings({ model, contextLength: 8192, think: 'off', setupDone: true, maxSteps: 12, maxParallelAgents: 2 });
console.log('ping:', await app.ping());
console.log('models:', (await app.listModels()).map((m) => m.name));
console.log('caps:', await app.modelInfo(model));

function waitDone(id) {
  return new Promise((resolve) => {
    const off = app.on((ev) => {
      if (ev.type === 'session.status' && ev.sessionId === id && !ev.running) { off(); resolve(); }
    });
  });
}

function dump(s) {
  for (const it of s.items) {
    if (it.type === 'tool') console.log(`  [tool] ${it.name} ${JSON.stringify(it.args).slice(0, 160)} -> ${it.status}: ${(it.result ?? '').slice(0, 160).replace(/\n/g, ' ')}`);
    else if (it.type === 'assistant') console.log(`  [assistant] ${(it.text ?? '').slice(0, 300).replace(/\n/g, ' ')}`);
    else if (it.type === 'error') console.log(`  [error] ${it.text}`);
    else console.log(`  [${it.type}]`);
  }
}

let failures = 0;
async function scenario(name, prompt, mode, check) {
  const s = await app.createSession(ws);
  const t0 = Date.now();
  const done = waitDone(s.id);
  await app.send(s.id, prompt, mode, 'yolo');
  await done;
  const res = await app.getSession(s.id);
  console.log(`\n=== ${name} (${mode}) in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  dump(res);
  for (const a of Object.values(res.agents)) console.log(`  [agent] ${a.role} ${a.title}: ${a.status}`);
  const ok = check(res);
  console.log(ok ? `PASS ${name}` : `FAIL ${name}`);
  if (!ok) failures++;
}

await scenario('create file', 'Create a file named hello.txt that contains exactly the text: hello world', 'agent',
  () => fs.existsSync(path.join(ws, 'hello.txt')) && fs.readFileSync(path.join(ws, 'hello.txt'), 'utf8').includes('hello world'));

await scenario('fix bug', 'The add function in math.js is wrong: it subtracts. Fix it so it returns a + b. Use edit_file.', 'agent',
  () => /return a \+ b/.test(fs.readFileSync(path.join(ws, 'math.js'), 'utf8')));

await scenario('ultra', 'Create a file greet.js that exports a function greet(name) returning "Hello, " + name. Keep it tiny: one task is enough.', 'ultra',
  (r) => fs.existsSync(path.join(ws, 'greet.js')) || r.items.some((i) => i.type === 'plan'));

app.shutdown();
console.log(`\n${failures ? `${failures} scenario(s) failed` : 'all scenarios passed'}`);
process.exit(failures ? 1 : 0);
