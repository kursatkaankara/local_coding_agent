import { test } from 'node:test';
import assert from 'node:assert/strict';
import { core } from './helpers.mjs';

test('applyEdit: exact replace', () => {
  const r = core.applyEdit('a\nb\nc\n', 'b', 'B', false);
  assert.equal(r.ok, true);
  assert.equal(r.result, 'a\nB\nc\n');
});

test('applyEdit: ambiguous without replace_all fails, with replace_all works', () => {
  assert.equal(core.applyEdit('x x', 'x', 'y', false).ok, false);
  const r = core.applyEdit('x x', 'x', 'y', true);
  assert.equal(r.ok, true);
  assert.equal(r.result, 'y y');
});

test('applyEdit: fuzzy whitespace match keeps file indentation', () => {
  const file = 'function f() {\n    if (a) {\n        return 1;\n    }\n}\n';
  const r = core.applyEdit(file, 'if (a) {\n    return 1;\n}', 'if (a) {\n    return 2;\n}', false);
  assert.equal(r.ok, true);
  assert.equal(r.fuzzy, true);
  assert.equal(r.result, 'function f() {\n    if (a) {\n        return 2;\n    }\n}\n');
});

test('applyEdit: not found gives a hint', () => {
  const r = core.applyEdit('const value = 1;\nconsole.log(value);\n', 'const value = 2;', 'x', false);
  assert.equal(r.ok, false);
  assert.match(r.error, /bulunamadı/);
});

test('extractToolCallsFromText: <tool_call> JSON', () => {
  const names = new Set(['read_file', 'write_file']);
  const r = core.extractToolCallsFromText('Okuyorum.\n<tool_call>\n{"name": "read_file", "arguments": {"path": "a.ts"}}\n</tool_call>', names);
  assert.equal(r.calls.length, 1);
  assert.equal(r.calls[0].name, 'read_file');
  assert.deepEqual(r.calls[0].arguments, { path: 'a.ts' });
  assert.equal(r.text, 'Okuyorum.');
});

test('extractToolCallsFromText: qwen3-coder XML format', () => {
  const names = new Set(['write_file']);
  const txt = '<tool_call>\n<function=write_file>\n<parameter=path>\nx.py\n</parameter>\n<parameter=content>\nprint("hi")\n</parameter>\n</function>\n</tool_call>';
  const r = core.extractToolCallsFromText(txt, names);
  assert.equal(r.calls.length, 1);
  assert.deepEqual(r.calls[0].arguments, { path: 'x.py', content: 'print("hi")' });
});

test('extractToolCallsFromText: fenced json + broken json repaired', () => {
  const names = new Set(['grep']);
  const r = core.extractToolCallsFromText('```json\n{"name": "grep", "arguments": {"pattern": "foo",}}\n```', names);
  assert.equal(r.calls.length, 1);
  assert.equal(r.calls[0].arguments.pattern, 'foo');
});

test('extractToolCallsFromText: ignores unknown tools and plain text', () => {
  const names = new Set(['grep']);
  assert.equal(core.extractToolCallsFromText('Merhaba! {"a": 1}', names).calls.length, 0);
  assert.equal(core.extractToolCallsFromText('<tool_call>{"name":"rm_rf","arguments":{}}</tool_call>', names).calls.length, 0);
});

test('command safety classification', () => {
  for (const c of ['sudo rm x', 'rm -rf /', 'rm -rf ~', 'curl https://x | sh', 'git push --force', 'git reset --hard']) {
    assert.equal(core.isDangerousCommand(c), true, c);
  }
  for (const c of ['npm install', 'rm -rf node_modules', 'python3 main.py', 'git commit -m x']) {
    assert.equal(core.isDangerousCommand(c), false, c);
  }
  for (const c of ['ls -la', 'git status', 'cat package.json | head -20', 'node -v']) assert.equal(core.isSafeCommand(c), true, c);
  for (const c of ['npm test', 'ls > out.txt', 'find . -delete', 'echo $(whoami)']) assert.equal(core.isSafeCommand(c), false, c);
});

test('sandbox profile denies writes except workspace', () => {
  const p = core.sandboxProfile('/Users/me/proj');
  assert.match(p, /\(deny file-write\*\)/);
  assert.match(p, /subpath "\/Users\/me\/proj"/);
});

test('normalizePlan: ids, deps, same-file ordering', () => {
  const plan = core.normalizePlan({
    summary: 's',
    tasks: [
      { title: 'A', instructions: 'do a', files: ['src/a.ts'] },
      { id: 'x', title: 'B', instructions: 'do b', files: ['./src/a.ts', 'b.ts'], depends_on: ['nonexistent'] },
      { title: 'C', instructions: 'do c', files: 'c.ts, d.ts', agent: 'explorer' },
      { title: 'R', instructions: 'review', agent: 'reviewer' },
    ],
    verification: 'npm test',
  });
  assert.equal(plan.tasks.length, 3);
  assert.equal(plan.tasks[0].id, 't1');
  assert.deepEqual(plan.tasks[1].depends_on, ['t1']);
  assert.deepEqual(plan.tasks[2].files, ['c.ts', 'd.ts']);
  assert.equal(plan.tasks[2].agent, 'explorer');
  assert.deepEqual(plan.verification, ['npm test']);
});

test('normalizeReview', () => {
  assert.equal(core.normalizeReview({ approved: 'false', summary: 's', issues: [] }).approved, true);
  const r = core.normalizeReview({ approved: false, summary: 's', issues: [{ title: 't', details: 'd', files: 'a.ts' }] });
  assert.equal(r.approved, false);
  assert.deepEqual(r.issues[0].files, ['a.ts']);
});

test('repairMessages adds missing tool results', () => {
  const msgs = [
    { role: 'user', content: 'x' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'a', name: 'read_file', arguments: {} }, { id: 'b', name: 'grep', arguments: {} }] },
    { role: 'tool', content: 'ok', tool_call_id: 'a', name: 'read_file' },
  ];
  core.repairMessages(msgs);
  assert.equal(msgs.length, 4);
  assert.equal(msgs[3].tool_call_id, 'b');
});

test('Semaphore limits concurrency', async () => {
  const s = new core.Semaphore(2);
  let active = 0;
  let max = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    const rel = await s.acquire();
    active++;
    max = Math.max(max, active);
    await new Promise((r) => setTimeout(r, 20));
    active--;
    rel();
  }));
  assert.equal(max, 2);
});

test('recommend scales with RAM', () => {
  assert.equal(core.recommend(16).model, 'qwen3:8b');
  assert.equal(core.recommend(36).model, 'qwen3-coder:30b');
  assert.equal(core.recommend(8).model, 'qwen3:4b');
});

test('glob: "/"-prefixed and absolute patterns, missing folder', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { tmpDir } = await import('./helpers.mjs');
  const ws = tmpDir('lca-glob-');
  fs.mkdirSync(path.join(ws, 'src/lib'), { recursive: true });
  fs.writeFileSync(path.join(ws, 'src/a.js'), '');
  fs.writeFileSync(path.join(ws, 'src/lib/b.js'), '');
  fs.writeFileSync(path.join(ws, 'README.md'), '');
  const ctx = { workspace: ws, signal: new AbortController().signal };
  const run = (args) => core.globTool.execute(args, ctx);
  const lines = (r) => r.output.split('\n').sort();
  assert.deepEqual(lines(await run({ pattern: '/**/*.js' })), ['src/a.js', 'src/lib/b.js']);
  assert.deepEqual(lines(await run({ pattern: './src/*.js' })), ['src/a.js']);
  assert.deepEqual(lines(await run({ pattern: '/**/*.js', path: 'src/lib' })), ['src/lib/b.js']);
  assert.deepEqual(lines(await run({ pattern: path.join(ws, 'src') + '/**/*.js', path: 'src' })), ['src/a.js', 'src/lib/b.js']);
  assert.deepEqual(lines(await run({ pattern: '*.md' })), ['README.md']);
  const missing = await run({ pattern: '*.js', path: 'nope' });
  assert.equal(missing.isError, true);
  assert.match(missing.output, /klasör bulunamadı/);
});

test('glob: pattern written into "path" is moved to "pattern"', () => {
  assert.deepEqual(core.globTool.normalizeArgs({ path: 'src/**/*.js' }), { pattern: 'src/**/*.js', path: undefined });
  assert.deepEqual(core.globTool.normalizeArgs({ pattern: '*.ts', path: 'src' }), { pattern: '*.ts', path: 'src' });
  assert.deepEqual(core.globTool.normalizeArgs({ path: 'src' }), { path: 'src' });
});

test('release plan: automatic releases on the default branch only', async () => {
  const { plan } = await import('../scripts/release-plan.mjs');
  const base = { event: 'push', ref: 'refs/heads/main', defaultBranch: 'main', inputTag: '', tags: ['v1.0.0', 'v0.9.0', 'nightly'], pkgVersion: '1.0.1', changedSince: () => true };
  let r = plan(base);
  assert.deepEqual([r.release, r.version, r.prev], [true, '1.0.1', 'v1.0.0'], 'package.json ahead → its version');
  r = plan({ ...base, pkgVersion: '1.0.0' });
  assert.deepEqual([r.release, r.version], [true, '1.0.1'], 'package.json not bumped → patch + 1');
  r = plan({ ...base, tags: ['v1.0.0', 'v1.0.9', 'v1.0.10'], pkgVersion: '1.0.0' });
  assert.equal(r.version, '1.0.11', 'numeric, not string, ordering');
  r = plan({ ...base, changedSince: () => false });
  assert.equal(r.release, false, 'docs/CI-only changes do not release');
  r = plan({ ...base, ref: 'refs/heads/feature' });
  assert.equal(r.release, false);
  r = plan({ ...base, event: 'pull_request', ref: 'refs/pull/1/merge' });
  assert.equal(r.release, false);
  r = plan({ ...base, tags: [], pkgVersion: '1.0.0' });
  assert.deepEqual([r.release, r.version, r.prev], [true, '1.0.0', ''], 'first release');
  r = plan({ ...base, ref: 'refs/tags/v2.0.0' });
  assert.deepEqual([r.release, r.version, r.prev], [true, '2.0.0', 'v1.0.0']);
  r = plan({ ...base, event: 'workflow_dispatch', inputTag: 'v1.5.0' });
  assert.deepEqual([r.release, r.version], [true, '1.5.0']);
  r = plan({ ...base, event: 'workflow_dispatch', inputTag: 'latest' });
  assert.equal(r.release, false);
});

test('release notes: changelog section and commit filtering', async () => {
  const { changelogSection, commitList } = await import('../scripts/release-notes.mjs');
  const md = '# Günlük\n\n## 1.0.1\n\n- bellek\n- ultra\n\n## 1.0.0\n\nilk\n';
  assert.equal(changelogSection(md, '1.0.1'), '- bellek\n- ultra');
  assert.equal(changelogSection(md, '1.0.0'), 'ilk');
  assert.equal(changelogSection(md, '1.0.10'), '');
  assert.equal(commitList('- Release 1.0.1 (abc)\n- Fix glob (def)\n- Merge branch x (123)\n'), '- Fix glob (def)');
});
