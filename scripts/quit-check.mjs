// Checks that quitting the app unloads the model it used from the LLM server.
//   node scripts/quit-check.mjs <app executable> [args...]
// Starts a fake Ollama server, runs the app in LCA_SMOKE_TEST=quit mode (it makes one chat
// request, then quits normally) and expects the server to have received the unload request.
import { spawn } from 'node:child_process';
import { startMock } from '../test/mock-llm.mjs';

const [cmd, ...args] = process.argv.slice(2);
if (!cmd) { console.error('usage: quit-check.mjs <app executable> [args...]'); process.exit(2); }
const mock = await startMock(async () => ({ content: 'hello' }));
const child = spawn(cmd, args, { env: { ...process.env, LCA_SMOKE_TEST: 'quit', LCA_SMOKE_LLM: mock.url }, stdio: ['ignore', 'pipe', 'pipe'] });
let out = '';
child.stdout.on('data', (d) => { out += d; });
child.stderr.on('data', (d) => { out += d; });
const timer = setTimeout(() => child.kill('SIGKILL'), 60000);
const code = await new Promise((r) => child.on('exit', r));
clearTimeout(timer);
await mock.close();
const lines = out.split('\n').filter((l) => /SMOKE/.test(l));
console.log(lines.join('\n'));
console.log(`exit code ${code}; unload requests: ${JSON.stringify(mock.unloads)}; still loaded: ${JSON.stringify([...mock.loaded.keys()])}`);
const ok = code === 0 && lines.some((l) => l.includes('SMOKE_QUITTING')) && mock.unloads.includes('mock') && !mock.loaded.has('mock');
console.log(ok ? 'QUIT_CHECK_OK' : 'QUIT_CHECK_FAIL');
process.exit(ok ? 0 : 1);
