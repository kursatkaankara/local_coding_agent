// Checks that quitting the app unloads the model it used from the LLM server.
//   node scripts/quit-check.mjs [--signal] <app executable> [args...]
// Starts a fake Ollama server, runs the app in smoke-test mode (it makes one chat request) and
// expects the server to have received the unload request. Without --signal the app quits by
// itself; with --signal the check sends it SIGTERM, which is how the installer closes an open app.
import { spawn } from 'node:child_process';
import { startMock } from '../test/mock-llm.mjs';

const argv = process.argv.slice(2);
const signal = argv[0] === '--signal';
if (signal) argv.shift();
const [cmd, ...args] = argv;
if (!cmd) { console.error('usage: quit-check.mjs [--signal] <app executable> [args...]'); process.exit(2); }
const mock = await startMock(async () => ({ content: 'hello' }));
const env = { ...process.env, LCA_SMOKE_TEST: signal ? 'signal' : 'quit', LCA_SMOKE_LLM: mock.url };
const child = spawn(cmd, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
let out = '';
let signalled = false;
const onData = (d) => {
  out += d;
  if (signal && !signalled && out.includes('SMOKE_WAITING_SIGNAL')) {
    signalled = true;
    child.kill('SIGTERM');
  }
};
child.stdout.on('data', onData);
child.stderr.on('data', onData);
const timer = setTimeout(() => child.kill('SIGKILL'), 60000);
const [code, sig] = await new Promise((r) => child.on('exit', (c, s) => r([c, s])));
clearTimeout(timer);
await mock.close();
const lines = out.split('\n').filter((l) => /SMOKE/.test(l));
console.log(lines.join('\n'));
console.log(`exit code ${code} signal ${sig}; unload requests: ${JSON.stringify(mock.unloads)}; still loaded: ${JSON.stringify([...mock.loaded.keys()])}`);
const reached = signal ? signalled : lines.some((l) => l.includes('SMOKE_QUITTING'));
const ok = code === 0 && reached && mock.unloads.includes('mock') && !mock.loaded.has('mock');
console.log(ok ? 'QUIT_CHECK_OK' : 'QUIT_CHECK_FAIL');
process.exit(ok ? 0 : 1);
