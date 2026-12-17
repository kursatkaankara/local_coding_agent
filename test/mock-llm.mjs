// A scripted fake LLM server speaking both the Ollama native API and the OpenAI-compatible API.
import http from 'node:http';

let n = 0;

/**
 * brain(req) -> { content?, thinking?, tool_calls?: [{name, arguments}] , delay? }
 * req = { model, system, messages (without system), tools (names), raw }
 */
export function startMock(brain, opts = {}) {
  const caps = opts.capabilities ?? ['completion', 'tools'];
  const log = [];
  // Simulated Ollama memory: models load on /api/chat and are evicted by /api/generate keep_alive 0.
  const loaded = new Map();
  const unloads = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    const json = body ? JSON.parse(body) : {};
    const url = req.url;
    if (url === '/api/version') return send(res, { version: '0.99.0-mock' });
    if (url === '/api/tags') return send(res, { models: [{ name: 'mock:latest', size: 1e9, details: { parameter_size: '1B', quantization_level: 'Q4', family: 'mock' } }] });
    if (url === '/api/show') return send(res, { capabilities: caps, model_info: { 'mock.context_length': 32768 } });
    if (url === '/v1/models') return send(res, { data: [{ id: 'mock' }] });
    if (url === '/api/pull') {
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      for (const p of [{ status: 'pulling manifest' }, { status: 'downloading', total: 100, completed: 50 }, { status: 'downloading', total: 100, completed: 100 }, { status: 'success' }]) {
        res.write(JSON.stringify(p) + '\n');
        await sleep(20);
      }
      return res.end();
    }
    if (url === '/api/ps') {
      return send(res, { models: [...loaded.entries()].map(([name, keepAlive]) => ({ name, model: name, size: 2e9, size_vram: 1.5e9, expires_at: new Date(Date.now() + 600_000).toISOString(), keep_alive: keepAlive })) });
    }
    if (url === '/api/generate' && json.keep_alive === 0 && !json.prompt) {
      unloads.push(json.model);
      loaded.delete(json.model);
      return send(res, { model: json.model, response: '', done: true, done_reason: 'unload' });
    }
    if (url === '/api/chat' || url === '/v1/chat/completions') {
      const isOllama = url === '/api/chat';
      if (isOllama && json.model) loaded.set(json.model, json.keep_alive);
      const msgs = json.messages ?? [];
      const system = msgs.find((m) => m.role === 'system')?.content ?? '';
      const rest = msgs.filter((m) => m.role !== 'system');
      const tools = (json.tools ?? []).map((t) => t.function?.name ?? t.name);
      const reqInfo = { model: json.model, system, messages: rest, tools, raw: json, id: ++n };
      log.push(reqInfo);
      let out;
      try { out = await brain(reqInfo); } catch (e) { out = { content: 'brain error: ' + e.message }; }
      if (out?.error) {
        res.writeHead(out.status ?? 400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: out.error }));
      }
      if (out?.delay) await sleep(out.delay);
      const content = out?.content ?? '';
      const thinking = out?.thinking ?? '';
      const calls = out?.tool_calls ?? [];
      if (isOllama) {
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
        if (thinking) res.write(JSON.stringify({ message: { role: 'assistant', content: '', thinking } }) + '\n');
        for (const piece of chunks(content)) {
          res.write(JSON.stringify({ message: { role: 'assistant', content: piece } }) + '\n');
          await sleep(2);
        }
        if (calls.length) {
          res.write(JSON.stringify({ message: { role: 'assistant', content: '', tool_calls: calls.map((c) => ({ function: { name: c.name, arguments: c.arguments } })) } }) + '\n');
        }
        res.write(JSON.stringify({ message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop', prompt_eval_count: 1234, eval_count: 56 }) + '\n');
        return res.end();
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const sse = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
      if (thinking) sse({ choices: [{ index: 0, delta: { reasoning_content: thinking } }] });
      for (const piece of chunks(content)) sse({ choices: [{ index: 0, delta: { content: piece } }] });
      calls.forEach((c, i) => {
        const args = JSON.stringify(c.arguments);
        const half = Math.floor(args.length / 2);
        sse({ choices: [{ index: 0, delta: { tool_calls: [{ index: i, id: `call_${i}`, type: 'function', function: { name: c.name, arguments: args.slice(0, half) } }] } }] });
        sse({ choices: [{ index: 0, delta: { tool_calls: [{ index: i, function: { arguments: args.slice(half) } }] } }] });
      });
      sse({ choices: [{ index: 0, delta: {}, finish_reason: calls.length ? 'tool_calls' : 'stop' }] });
      sse({ choices: [], usage: { prompt_tokens: 999, completion_tokens: 11 } });
      res.write('data: [DONE]\n\n');
      return res.end();
    }
    res.writeHead(404).end();
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({ port, url: `http://127.0.0.1:${port}`, log, loaded, unloads, close: () => new Promise((r) => server.close(r)) });
    });
  });
}

function send(res, obj) {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}
function* chunks(s) {
  for (let i = 0; i < s.length; i += 7) yield s.slice(i, i + 7);
}
export function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// helpers for brains
export function lastMsg(req) { return req.messages[req.messages.length - 1]; }
export function toolResults(req) { return req.messages.filter((m) => m.role === 'tool'); }
export function firstUser(req) { return req.messages.find((m) => m.role === 'user')?.content ?? ''; }
export function call(name, args) { return { name, arguments: args }; }
/** tool results that came after the most recent real user message */
export function turnToolResults(req) {
  let i = req.messages.length - 1;
  while (i >= 0 && !(req.messages[i].role === 'user' && !String(req.messages[i].content).startsWith('<tool_result'))) i--;
  return req.messages.slice(i + 1).filter((m) => m.role === 'tool');
}
