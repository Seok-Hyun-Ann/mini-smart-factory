// ollama-v2.js - same interface as ollama.js (generate({system, prompt}) ->
// {raw, timings}), over node:http with an explicit per-call timeout instead of
// fetch's fixed 300 s header timeout, so a large model partly running on the
// CPU can finish. Loopback only.
import http from 'node:http';

const LOOPBACK = new Set(['127.0.0.1', 'localhost']);

function call(url, method, body, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers: body ? { 'content-type': 'application/json' } : {} }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (d) => (data += d));
      res.on('end', () => (res.statusCode === 200 ? resolve(JSON.parse(data)) : reject(new Error(`HTTP ${res.statusCode}: ${data}`))));
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`model call timed out after ${timeoutMs} ms`)));
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

export function createOllamaClient({ baseUrl = 'http://127.0.0.1:11434', model = 'qwen2.5:7b-instruct', seed = 42, temperature = 0, timeoutMs = 900_000 } = {}) {
  const url = new URL(baseUrl);
  if (!LOOPBACK.has(url.hostname)) throw new Error(`refusing non-loopback model endpoint: ${url.hostname}`);
  const options = { temperature, seed };
  return {
    model,
    options,
    async hasModel() {
      const j = await call(new URL('/api/tags', url), 'GET', null, 10_000);
      return (j.models ?? []).some((m) => m.name === model);
    },
    async generate({ system, prompt }) {
      const t0 = performance.now();
      const j = await call(new URL('/api/generate', url), 'POST', { model, system, prompt, format: 'json', stream: false, options }, timeoutMs);
      const ms = (x) => (x == null ? null : Math.round(x / 1e6));
      return {
        raw: j.response,
        timings: {
          wallMs: Math.round(performance.now() - t0),
          totalMs: ms(j.total_duration),
          loadMs: ms(j.load_duration),
          promptEvalMs: ms(j.prompt_eval_duration),
          evalMs: ms(j.eval_duration),
          promptTokens: j.prompt_eval_count ?? null,
          outputTokens: j.eval_count ?? null,
        },
      };
    },
  };
}
