import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startMock, call, toolResults, lastMsg, firstUser, sleep } from './mock-llm.mjs';
import { makeApp, runTurn, itemsOfType, waitFor } from './helpers.mjs';

const role = (req) => {
  const s = req.system;
  if (s.includes('compact technical summaries')) return 'summarizer';
  if (s.includes('lead engineer (orchestrator)')) return 'planner';
  if (s.includes('coder sub-agent')) return 'coder';
  if (s.includes('reviewer/tester sub-agent')) return 'reviewer';
  if (s.includes('explorer sub-agent')) return 'explorer';
  return 'main';
};

// Simple single-agent brain: write file, run command, answer.
function simpleBrain(req) {
  const tr = toolResults(req);
  if (tr.length === 0) return { thinking: 'Dosyayı oluşturmalıyım.', content: 'Dosyayı oluşturuyorum.', tool_calls: [call('write_file', { path: 'hello.txt', content: 'merhaba dünya\n' })] };
  if (tr.length === 1) return { tool_calls: [call('run_command', { command: 'cat hello.txt' })] };
  return { content: `Tamamlandı. Çıktı: ${tr[1].content.split('\n')[0]}` };
}

test('agent mode (Ollama API): tools, streaming, checkpoint and revert', async () => {
  const mock = await startMock(simpleBrain);
  const { app, workspace } = await makeApp(mock.url);
  const s = await app.createSession(workspace);
  const res = await runTurn(app, s.id, 'hello.txt oluştur', 'agent', 'yolo');
  assert.equal(fs.readFileSync(path.join(workspace, 'hello.txt'), 'utf8'), 'merhaba dünya\n');
  const tools = itemsOfType(res, 'tool');
  assert.deepEqual(tools.map((t) => t.name), ['write_file', 'run_command']);
  assert.equal(tools[0].status, 'done');
  assert.ok(tools[0].diff.patch.includes('+merhaba dünya'));
  assert.match(tools[1].result, /merhaba dünya/);
  const assistant = itemsOfType(res, 'assistant');
  assert.equal(assistant[0].thinking, 'Dosyayı oluşturmalıyım.');
  assert.match(assistant.at(-1).text, /Tamamlandı. Çıktı: merhaba dünya/);
  const end = itemsOfType(res, 'turn-end')[0];
  assert.deepEqual(end.changedFiles, ['hello.txt']);
  assert.equal(res.title, 'hello.txt oluştur');
  assert.ok(res.contextTokens > 0);
  // root conversation history: user, assistant(tool), tool, assistant(tool), tool, assistant
  assert.deepEqual(res.rootMessages.map((m) => m.role), ['user', 'assistant', 'tool', 'assistant', 'tool', 'assistant']);

  const changes = await app.changes(s.id);
  assert.equal(changes.length, 1);
  const rv = await app.revert(s.id, end.turnId);
  assert.equal(rv.ok, true);
  assert.equal(fs.existsSync(path.join(workspace, 'hello.txt')), false);
  assert.equal((await app.changes(s.id)).length, 0);
  app.shutdown();
  await mock.close();
});

test('agent mode (OpenAI-compatible API, streamed tool args)', async () => {
  const mock = await startMock(simpleBrain);
  const { app, workspace } = await makeApp(mock.url + '/v1', { provider: 'openai' });
  const s = await app.createSession(workspace);
  const res = await runTurn(app, s.id, 'yap', 'agent', 'yolo');
  assert.equal(fs.readFileSync(path.join(workspace, 'hello.txt'), 'utf8'), 'merhaba dünya\n');
  assert.match(itemsOfType(res, 'assistant').at(-1).text, /Tamamlandı/);
  app.shutdown();
  await mock.close();
});

test('prompt-based tool calling for models without native tools', async () => {
  const brain = (req) => {
    assert.equal(req.tools.length, 0, 'no native tools should be sent');
    assert.match(req.system, /<tool_call>/);
    const last = lastMsg(req);
    if (last.role === 'user' && !last.content.startsWith('<tool_result')) {
      return { content: 'Bakıyorum.\n<tool_call>\n{"name": "write_file", "arguments": {"path": "p.txt", "content": "ok"}}\n</tool_call>' };
    }
    assert.match(last.content, /<tool_result name="write_file">/);
    return { content: 'Bitti.' };
  };
  const mock = await startMock(brain, { capabilities: ['completion'] });
  const { app, workspace } = await makeApp(mock.url);
  const s = await app.createSession(workspace);
  const res = await runTurn(app, s.id, 'p.txt yaz', 'agent', 'yolo');
  assert.equal(fs.readFileSync(path.join(workspace, 'p.txt'), 'utf8'), 'ok');
  const a = itemsOfType(res, 'assistant');
  assert.equal(a[0].text, 'Bakıyorum.');
  assert.equal(a.at(-1).text, 'Bitti.');
  app.shutdown();
  await mock.close();
});

test('falls back to prompt tools when server says "does not support tools"', async () => {
  let errored = false;
  const brain = (req) => {
    if (req.tools.length) { errored = true; return { error: 'registry.ollama.ai/library/x does not support tools', status: 400 }; }
    const last = lastMsg(req);
    if (!last.content.startsWith('<tool_result')) return { content: '<tool_call>{"name":"list_dir","arguments":{}}</tool_call>' };
    return { content: 'Klasör listelendi.' };
  };
  const mock = await startMock(brain);
  const { app, workspace } = await makeApp(mock.url);
  const s = await app.createSession(workspace);
  const res = await runTurn(app, s.id, 'listele', 'agent', 'yolo');
  assert.ok(errored);
  assert.equal(itemsOfType(res, 'assistant').at(-1).text, 'Klasör listelendi.');
  app.shutdown();
  await mock.close();
});

test('ask mode: approval required for writes; deny and allow', async () => {
  const brain = (req) => {
    const tr = toolResults(req);
    if (tr.length === 0) return { tool_calls: [call('write_file', { path: 'a.txt', content: 'A' })] };
    if (tr.length === 1) return { tool_calls: [call('write_file', { path: 'b.txt', content: 'B' })] };
    return { content: tr.map((t) => t.content.slice(0, 40)).join(' | ') };
  };
  const mock = await startMock(brain);
  const { app, workspace } = await makeApp(mock.url);
  const s = await app.createSession(workspace);
  let n = 0;
  const res = await runTurn(app, s.id, 'iki dosya yaz', 'agent', 'ask', (ev) => {
    if (ev.type === 'approval.request') {
      n++;
      assert.ok(ev.request.diff.patch.includes(n === 1 ? '+A' : '+B'));
      setTimeout(() => app.approve(ev.request.id, n === 1 ? { allow: false, feedback: 'olmaz' } : { allow: true }), 10);
    }
  });
  assert.equal(n, 2);
  assert.equal(fs.existsSync(path.join(workspace, 'a.txt')), false);
  assert.equal(fs.readFileSync(path.join(workspace, 'b.txt'), 'utf8'), 'B');
  const tools = itemsOfType(res, 'tool');
  assert.equal(tools[0].status, 'denied');
  assert.equal(tools[1].status, 'done');
  assert.match(res.rootMessages[2].content, /denied.*olmaz/s);
  app.shutdown();
  await mock.close();
});

test('stop aborts a running turn', async () => {
  const brain = async () => ({ delay: 3000, content: 'çok yavaş' });
  const mock = await startMock(brain);
  const { app, workspace } = await makeApp(mock.url);
  const s = await app.createSession(workspace);
  const done = waitFor(app, (ev) => ev.type === 'session.status' && ev.running === false);
  await app.send(s.id, 'yavaş', 'agent', 'yolo');
  await sleep(200);
  const t0 = Date.now();
  await app.stop(s.id);
  await done;
  assert.ok(Date.now() - t0 < 2000);
  const res = await app.getSession(s.id);
  assert.ok(itemsOfType(res, 'notice').some((n) => n.text === 'Durduruldu.'));
  app.shutdown();
  await mock.close();
});

test('delegate: parallel explorer sub-agents', async () => {
  const brain = async (req) => {
    const r = role(req);
    if (r === 'explorer') {
      const tr = toolResults(req);
      if (!tr.length) return { delay: 150, tool_calls: [call('list_dir', {})] };
      return { delay: 150, content: `Rapor: ${req.messages[0].content.split('\n')[0]}` };
    }
    const tr = toolResults(req);
    if (!tr.length) {
      return { tool_calls: [call('delegate', { tasks: [
        { agent: 'explorer', title: 'Yapıyı incele', instructions: 'GÖREV-A: yapıyı incele' },
        { agent: 'explorer', title: 'Testleri bul', instructions: 'GÖREV-B: testleri bul' },
      ] })] };
    }
    return { content: 'Özet: ' + tr[0].content.replace(/\n/g, ' ') };
  };
  const mock = await startMock(brain);
  const { app, workspace } = await makeApp(mock.url);
  fs.writeFileSync(path.join(workspace, 'x.js'), '1');
  const s = await app.createSession(workspace);
  const res = await runTurn(app, s.id, 'projeyi analiz et', 'agent', 'yolo');
  const agents = Object.values(res.agents);
  assert.equal(agents.length, 2);
  assert.ok(agents.every((a) => a.status === 'done'));
  // ran in parallel
  const [a, b] = agents;
  assert.ok(a.startedAt < b.endedAt && b.startedAt < a.endedAt, 'sub-agents should overlap');
  const final = itemsOfType(res, 'assistant').at(-1).text;
  assert.match(final, /GÖREV-A/);
  assert.match(final, /GÖREV-B/);
  assert.equal(itemsOfType(res, 'agents').length, 1);
  app.shutdown();
  await mock.close();
});

test('ultra mode: plan → parallel coders → review → fix → approve → summary', async () => {
  let reviews = 0;
  const brain = async (req) => {
    const r = role(req);
    const tr = toolResults(req);
    if (r === 'planner') {
      if (!tr.length) return { content: 'Önce bakayım.', tool_calls: [call('list_dir', {})] };
      if (tr.length === 1) {
        return { tool_calls: [call('submit_plan', {
          summary: 'İki modül yaz',
          tasks: [
            { id: 't1', title: 'a modülü', agent: 'coder', instructions: 'a.js oluştur: module.exports = 1', files: ['a.js'] },
            { id: 't2', title: 'b modülü', agent: 'coder', instructions: 'b.js oluştur', files: ['b.js'] },
            { id: 't3', title: 'main', agent: 'coder', instructions: 'main.js oluştur', files: ['main.js'], depends_on: ['t1', 't2'] },
          ],
          verification: ['node main.js'],
        })] };
      }
      const res = tr[tr.length - 1].content;
      assert.match(res, /Execution finished/);
      return { content: 'Hepsi tamam. main.js çalışıyor.' };
    }
    if (r === 'coder') {
      const task = req.messages[0].content;
      const m = task.match(/YOUR TASK \((\w+)\)/);
      const id = m ? m[1] : 'fix';
      if (!tr.length) {
        if (id === 't1') return { delay: 200, tool_calls: [call('write_file', { path: 'a.js', content: 'module.exports = 1;\n' })] };
        if (id === 't2') return { delay: 200, tool_calls: [call('write_file', { path: 'b.js', content: 'module.exports = 1;\n' })] };
        if (id === 't3') {
          assert.match(task, /Reports from tasks you depend on/);
          return { tool_calls: [call('write_file', { path: 'main.js', content: "console.log(require('./a') + require('./b'));\n" })] };
        }
        assert.match(task, /reviewer found/);
        return { tool_calls: [call('edit_file', { path: 'b.js', old_string: 'module.exports = 1;', new_string: 'module.exports = 2;' })] };
      }
      return { delay: 50, content: `${id} bitti` };
    }
    if (r === 'reviewer') {
      if (!tr.length) return { tool_calls: [call('run_command', { command: 'node main.js' })] };
      reviews++;
      const out = tr[0].content;
      if (out.startsWith('3')) return { tool_calls: [call('submit_review', { approved: true, summary: 'Çıktı 3, doğru.' })] };
      return { tool_calls: [call('submit_review', { approved: false, summary: 'Çıktı yanlış', issues: [{ title: 'b değeri', details: 'b.js 2 döndürmeli', files: ['b.js'] }] })] };
    }
    return { content: '?' };
  };
  const mock = await startMock(brain);
  const { app, workspace } = await makeApp(mock.url, { maxFixRounds: 2 });
  const s = await app.createSession(workspace);
  const res = await runTurn(app, s.id, 'toplama programı yaz', 'ultra', 'yolo');
  assert.equal(fs.readFileSync(path.join(workspace, 'b.js'), 'utf8'), 'module.exports = 2;\n');
  assert.equal(reviews, 2);
  const agents = Object.values(res.agents);
  const t1 = agents.find((a) => a.title.startsWith('t1'));
  const t2 = agents.find((a) => a.title.startsWith('t2'));
  const t3 = agents.find((a) => a.title.startsWith('t3'));
  assert.ok(t1.startedAt < t2.endedAt && t2.startedAt < t1.endedAt, 't1 and t2 should run in parallel');
  assert.ok(t3.startedAt >= Math.max(t1.endedAt, t2.endedAt), 't3 waits for deps');
  const plan = itemsOfType(res, 'plan')[0].plan;
  assert.equal(plan.tasks.length, 4); // 3 + 1 fix
  assert.ok(plan.tasks.every((t) => t.status === 'done'));
  const reviewsItems = itemsOfType(res, 'review');
  assert.equal(reviewsItems.length, 2);
  assert.equal(reviewsItems[1].review.approved, true);
  assert.deepEqual(itemsOfType(res, 'phase').map((p) => p.phase), ['plan', 'execute', 'review', 'fix', 'review', 'summary']);
  assert.equal(itemsOfType(res, 'assistant').at(-1).text, 'Hepsi tamam. main.js çalışıyor.');
  assert.deepEqual(itemsOfType(res, 'turn-end')[0].changedFiles.sort(), ['a.js', 'b.js', 'main.js']);
  app.shutdown();
  await mock.close();
});

test('ultra mode: planner that stops without a plan is reminded once', async () => {
  let plannerCalls = 0;
  const brain = async (req) => {
    const r = role(req);
    const tr = toolResults(req);
    if (r === 'planner') {
      plannerCalls++;
      if (firstUser(req).includes('evrenin')) return { content: /submit_plan now/.test(lastMsg(req).content) ? 'OK' : 'Bu bir soru, cevap: 42.' };
      const last = lastMsg(req);
      if (last.role === 'user' && /submit_plan now/.test(last.content)) {
        return { tool_calls: [call('submit_plan', { summary: 'greet', tasks: [{ id: 't1', title: 'greet.js', agent: 'coder', instructions: 'greet.js yaz', files: ['greet.js'] }] })] };
      }
      if (!tr.length) return { content: 'greet.js dosyasını write_file ile oluşturacağım.' };
      return { content: 'greet.js hazır.' };
    }
    if (r === 'coder') {
      if (!tr.length) return { tool_calls: [call('write_file', { path: 'greet.js', content: 'module.exports = (n) => "Hello, " + n;\n' })] };
      return { content: 'yazıldı' };
    }
    if (r === 'reviewer') return { tool_calls: [call('submit_review', { approved: true, summary: 'ok' })] };
    return { content: '?' };
  };
  const mock = await startMock(brain);
  const { app, workspace, dataDir } = await makeApp(mock.url);
  const s = await app.createSession(workspace);
  const res = await runTurn(app, s.id, 'greet.js oluştur', 'ultra', 'yolo');
  assert.ok(fs.existsSync(path.join(workspace, 'greet.js')));
  assert.equal(itemsOfType(res, 'plan').length, 1);
  assert.equal(itemsOfType(res, 'assistant').at(-1).text, 'greet.js hazır.');

  // A pure question: the planner answers twice without a plan and the turn simply ends.
  plannerCalls = 0;
  const s2 = await app.createSession(workspace);
  const res2 = await runTurn(app, s2.id, 'evrenin cevabı ne?', 'ultra', 'yolo');
  assert.equal(plannerCalls, 2);
  assert.deepEqual(itemsOfType(res2, 'assistant').map((i) => i.text), ['Bu bir soru, cevap: 42.']);
  const saved = fs.readFileSync(path.join(dataDir, 'sessions', `${s2.id}.json`), 'utf8');
  assert.ok(!saved.includes('submit_plan now'), 'reminder is not kept in history');
  assert.equal(itemsOfType(res2, 'plan').length, 0);
  app.shutdown();
  await mock.close();
});

test('ultra mode: silent planner falls back to a single coder task', async () => {
  const seen = [];
  const brain = async (req) => {
    const r = role(req);
    const tr = toolResults(req);
    if (r === 'planner') {
      seen.push(lastMsg(req).content);
      // Simulates a small model whose (invalid) tool calls are dropped by the server: no text, no calls.
      if (!tr.some((t) => /Execution finished/.test(t.content))) return { content: '' };
      return { content: 'Tek görevle tamamlandı.' };
    }
    if (r === 'coder') {
      assert.match(req.messages[0].content, /greet\.js yaz/);
      if (!tr.length) return { tool_calls: [call('write_file', { path: 'greet.js', content: 'module.exports = 1;\n' })] };
      return { content: 'yazıldı' };
    }
    if (r === 'reviewer') return { tool_calls: [call('submit_review', { approved: true, summary: 'ok' })] };
    return { content: '?' };
  };
  const mock = await startMock(brain);
  const { app, workspace, dataDir } = await makeApp(mock.url);
  const s = await app.createSession(workspace);
  const res = await runTurn(app, s.id, 'greet.js yaz', 'ultra', 'yolo');
  assert.ok(seen.some((c) => /The only tools you can call are: .*submit_plan/.test(c)), 'empty reply gets a tool-list nudge');
  assert.ok(itemsOfType(res, 'notice').some((n) => /plan üretemedi/.test(n.text)));
  assert.equal(itemsOfType(res, 'plan').length, 1);
  assert.ok(fs.existsSync(path.join(workspace, 'greet.js')));
  assert.equal(itemsOfType(res, 'assistant').at(-1).text, 'Tek görevle tamamlandı.');
  const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'sessions', `${s.id}.json`), 'utf8'));
  const msgs = saved.rootMessages;
  assert.ok(!msgs.some((m) => m.role === 'assistant' && !m.content && !m.tool_calls?.length), 'empty replies are dropped from history');
  assert.ok(!msgs.some((m) => m.role === 'user' && /submit_plan now|Your last reply was empty/.test(m.content)), 'nudges are dropped from history');
  app.shutdown();
  await mock.close();
});

test('ultra mode: planner that runs out of steps exploring falls back to a single task', async () => {
  const brain = async (req) => {
    const r = role(req);
    const tr = toolResults(req);
    if (r === 'planner') {
      if (!tr.some((t) => /Execution finished/.test(t.content))) return { tool_calls: [call('list_dir', { path: '.', depth: tr.length + 1 })] };
      return { content: 'Bitti.' };
    }
    if (r === 'coder') return tr.length ? { content: 'yazıldı' } : { tool_calls: [call('write_file', { path: 'x.js', content: '1\n' })] };
    if (r === 'reviewer') return { tool_calls: [call('submit_review', { approved: true, summary: 'ok' })] };
    return { content: '?' };
  };
  const mock = await startMock(brain);
  const { app, workspace } = await makeApp(mock.url, { maxSteps: 3 });
  const s = await app.createSession(workspace);
  const res = await runTurn(app, s.id, 'x.js yaz', 'ultra', 'yolo');
  assert.ok(itemsOfType(res, 'notice').some((n) => /plan üretemedi/.test(n.text)));
  assert.ok(!itemsOfType(res, 'notice').some((n) => /Adım sınırına/.test(n.text)));
  assert.ok(fs.existsSync(path.join(workspace, 'x.js')));
  assert.equal(itemsOfType(res, 'assistant').at(-1).text, 'Bitti.');
  app.shutdown();
  await mock.close();
});

test('agent mode: a turn with no output at all shows a notice', async () => {
  let calls = 0;
  const mock = await startMock(async () => { calls++; return { content: '' }; });
  const { app, workspace } = await makeApp(mock.url);
  const s = await app.createSession(workspace);
  const res = await runTurn(app, s.id, 'merhaba', 'agent', 'yolo');
  assert.equal(calls, 2); // first reply + one nudge
  assert.ok(itemsOfType(res, 'notice').some((n) => /boş yanıt/.test(n.text)));
  app.shutdown();
  await mock.close();
});

test('memory: keep_alive is sent, loaded models are listed, used models are released on quit', async () => {
  const mock = await startMock(simpleBrain);
  const { app, workspace } = await makeApp(mock.url, { keepAlive: '-1' });
  const s = await app.createSession(workspace);
  await runTurn(app, s.id, 'dosya oluştur', 'agent', 'yolo');
  assert.equal(mock.log.at(-1).raw.keep_alive, -1, 'numeric keep_alive is sent as a number');

  mock.loaded.set('other-app-model', '5m'); // loaded by some other program
  const ps = await app.loadedModels();
  assert.equal(ps.supported, true);
  assert.deepEqual(ps.models.map((m) => m.name).sort(), ['mock', 'other-app-model']);
  assert.equal(ps.models[0].sizeBytes, 1.5e9);

  app.shutdown();
  const freed = await app.releaseModels(3000);
  assert.deepEqual(freed, ['mock']);
  assert.deepEqual(mock.unloads, ['mock'], 'only the model this app used is unloaded');
  assert.ok(mock.loaded.has('other-app-model'));

  // Manual "free RAM now" from the sidebar unloads everything that is loaded.
  const r = await app.unloadModels();
  assert.deepEqual(r.unloaded, ['other-app-model']);
  assert.equal(mock.loaded.size, 0);
  await mock.close();
});

test('memory: unloadOnQuit off keeps models; old 30m default migrates to 10m', async () => {
  const mock = await startMock(simpleBrain);
  const { app, workspace, dataDir } = await makeApp(mock.url, { unloadOnQuit: false });
  const s = await app.createSession(workspace);
  await runTurn(app, s.id, 'dosya oluştur', 'agent', 'yolo');
  assert.equal(mock.log.at(-1).raw.keep_alive, '10m');
  app.shutdown();
  assert.deepEqual(await app.releaseModels(3000), []);
  assert.deepEqual(mock.unloads, []);

  const { core } = await import('./helpers.mjs');
  const fsm = await import('node:fs');
  fsm.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({ model: 'mock', keepAlive: '30m', setupDone: true }));
  const app2 = new core.CoreApp(dataDir, 'test');
  app2.init();
  assert.equal(app2.settings.keepAlive, '10m');
  assert.equal(app2.settings.unloadOnQuit, true);
  fsm.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({ model: 'mock', keepAlive: '30m', unloadOnQuit: true }));
  const app3 = new core.CoreApp(dataDir, 'test');
  app3.init();
  assert.equal(app3.settings.keepAlive, '30m', 'an explicit choice made in 1.0.1+ is kept');
  await mock.close();
});

test('context compaction summarizes old messages', async () => {
  let summarized = false;
  const brain = (req) => {
    if (role(req) === 'summarizer') { summarized = true; return { content: 'ÖZET: dosyalar okundu.' }; }
    const tr = toolResults(req);
    if (tr.length < 6) return { tool_calls: [call('read_file', { path: 'big.txt', offset: tr.length * 100 + 1, limit: 100 })] };
    return { content: 'okudum' };
  };
  const mock = await startMock(brain);
  const { app, workspace } = await makeApp(mock.url, { contextLength: 6000 });
  fs.writeFileSync(path.join(workspace, 'big.txt'), Array.from({ length: 1000 }, (_, i) => `satır ${i} ${'x'.repeat(60)}`).join('\n'));
  const s = await app.createSession(workspace);
  const res = await runTurn(app, s.id, 'big.txt oku', 'agent', 'yolo');
  assert.ok(summarized, 'summarizer should run');
  assert.ok(res.rootMessages[0].content.includes('ÖZET'));
  assert.ok(itemsOfType(res, 'notice').some((n) => /özetlendi/.test(n.text)));
  assert.equal(itemsOfType(res, 'assistant').at(-1).text, 'okudum');
  app.shutdown();
  await mock.close();
});

test('session persistence: reload from disk', async () => {
  const mock = await startMock(simpleBrain);
  const { app, workspace, dataDir } = await makeApp(mock.url);
  const s = await app.createSession(workspace);
  await runTurn(app, s.id, 'hello', 'agent', 'yolo');
  app.shutdown();
  const { core } = await import('./helpers.mjs');
  const app2 = new core.CoreApp(dataDir, 'test');
  app2.init();
  const list = app2.listSessions(workspace);
  assert.equal(list.length, 1);
  const again = await app2.getSession(s.id);
  assert.equal(again.items.filter((i) => i.type === 'tool').length, 2);
  await mock.close();
});

test('model pull streams progress', async () => {
  const mock = await startMock(simpleBrain);
  const { app } = await makeApp(mock.url);
  const done = waitFor(app, (ev) => ev.type === 'pull.progress' && ev.done);
  await app.pullModel('qwen3:8b');
  const ev = await done;
  assert.equal(ev.status, 'success');
  const models = await app.listModels();
  assert.equal(models[0].name, 'mock:latest');
  const ping = await app.ping();
  assert.equal(ping.ok, true);
  await mock.close();
});
