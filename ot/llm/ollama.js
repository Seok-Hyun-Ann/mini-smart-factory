// ollama.js - thin client for a local model runtime (ollama HTTP API). The rest
// of ot/llm only depends on generate({system, prompt}) -> {raw, timings}, so the
// runtime can be swapped by replacing this module.
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

export function createOllamaClient({ baseUrl = 'http://127.0.0.1:11434', model = 'qwen2.5:7b-instruct', seed = 42, temperature = 0 } = {}) {
  const url = new URL(baseUrl);
  if (!LOOPBACK.has(url.hostname)) throw new Error(`refusing non-loopback model endpoint: ${url.hostname}`);
  const options = { temperature, seed };
  return {
    model,
    options,
    async hasModel() {
      const r = await fetch(new URL('/api/tags', url));
      const j = await r.json();
      return (j.models ?? []).some((m) => m.name === model);
    },
    async generate({ system, prompt }) {
      const t0 = performance.now();
      const r = await fetch(new URL('/api/generate', url), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model, system, prompt, format: 'json', stream: false, options }),
      });
      if (!r.ok) throw new Error(`model endpoint HTTP ${r.status}: ${await r.text()}`);
      const j = await r.json();
      const ns = (x) => (x == null ? null : Math.round(x / 1e6));
      return {
        raw: j.response,
        timings: {
          wallMs: Math.round(performance.now() - t0),
          totalMs: ns(j.total_duration),
          loadMs: ns(j.load_duration),
          promptEvalMs: ns(j.prompt_eval_duration),
          evalMs: ns(j.eval_duration),
          promptTokens: j.prompt_eval_count ?? null,
          outputTokens: j.eval_count ?? null,
        },
      };
    },
  };
}
