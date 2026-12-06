// Provider adapters. Internally we keep Anthropic-style messages:
//   { role: 'user'|'assistant', content: [
//       { type: 'text', text }, { type: 'image', mediaType, data /* base64 */ },
//       { type: 'tool_use', id, name, input },
//       { type: 'tool_result', toolUseId, content: [text|image blocks], isError } ] }
// Each adapter takes (system, messages, tools) and returns { content: [text|tool_use blocks], stop }.

export const PROVIDERS = {
  'claude-code': { label: 'Claude Code (your Claude subscription)', defaultModel: '', defaultBaseUrl: '', needsKey: false, cli: true },
  anthropic: { label: 'Anthropic (Claude)', defaultModel: 'claude-sonnet-5-5', defaultBaseUrl: 'https://api.anthropic.com', needsKey: true },
  openai: { label: 'OpenAI', defaultModel: 'gpt-5.1', defaultBaseUrl: 'https://api.openai.com/v1', needsKey: true },
  openrouter: { label: 'OpenRouter', defaultModel: 'anthropic/claude-sonnet-5-5', defaultBaseUrl: 'https://openrouter.ai/api/v1', needsKey: true },
  ollama: { label: 'Ollama (local)', defaultModel: 'qwen3-vl', defaultBaseUrl: 'http://localhost:11434/v1', needsKey: false },
  'openai-compatible': { label: 'Other OpenAI-compatible', defaultModel: '', defaultBaseUrl: 'http://localhost:1234/v1', needsKey: false },
};

export async function callModel({ provider, model, baseUrl, apiKey }, system, messages, tools, { signal } = {}) {
  const meta = PROVIDERS[provider];
  if (!meta) throw new Error(`Unknown provider "${provider}"`);
  if (meta.needsKey && !apiKey) throw new Error(`Add your ${meta.label} API key in Settings → AI`);
  const url = (baseUrl || meta.defaultBaseUrl).replace(/\/+$/, '');
  const m = model || meta.defaultModel;
  if (!m) throw new Error('Set a model name in Settings → AI');
  return provider === 'anthropic'
    ? anthropic(url, m, apiKey, system, messages, tools, signal)
    : openaiCompatible(url, m, apiKey, system, messages, tools, signal, provider);
}

async function post(url, headers, body, signal) {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch {}
  if (!res.ok) {
    const msg = json?.error?.message || json?.error || json?.message || text.slice(0, 400);
    const err = new Error(`${res.status}: ${typeof msg === 'string' ? msg : JSON.stringify(msg)}`);
    err.status = res.status;
    if (/image|vision|multimodal/i.test(String(msg))) err.vision = true;
    throw err;
  }
  if (!json) throw new Error('The AI endpoint returned something that is not JSON');
  return json;
}

// ---------- Anthropic Messages API ----------
async function anthropic(base, model, key, system, messages, tools, signal) {
  const toBlock = (b) => {
    if (b.type === 'image') return { type: 'image', source: { type: 'base64', media_type: b.mediaType, data: b.data } };
    if (b.type === 'tool_use') return { type: 'tool_use', id: b.id, name: b.name, input: b.input || {} };
    if (b.type === 'tool_result') return { type: 'tool_result', tool_use_id: b.toolUseId, is_error: !!b.isError, content: b.content.map(toBlock) };
    return { type: 'text', text: b.text || ' ' };
  };
  const body = {
    model, max_tokens: 16000,
    system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
    tools: tools.map(t => ({ name: t.name, description: t.description, input_schema: t.schema })),
    messages: messages.map(m => ({ role: m.role, content: m.content.map(toBlock) })),
  };
  const j = await post(`${base}/v1/messages`, { 'x-api-key': key, 'anthropic-version': '2023-06-01' }, body, signal);
  const content = (j.content || []).flatMap(b =>
    b.type === 'text' ? [{ type: 'text', text: b.text }]
      : b.type === 'tool_use' ? [{ type: 'tool_use', id: b.id, name: b.name, input: b.input }] : []);
  return { content, stop: j.stop_reason === 'tool_use' ? 'tool_use' : 'end' };
}

// ---------- OpenAI chat completions (OpenAI, OpenRouter, Ollama, LM Studio, vLLM, Groq...) ----------
async function openaiCompatible(base, model, key, system, messages, tools, signal, provider) {
  const out = [{ role: 'system', content: system }];
  const imagePart = (b) => ({ type: 'image_url', image_url: { url: `data:${b.mediaType};base64,${b.data}` } });
  for (const m of messages) {
    if (m.role === 'assistant') {
      const text = m.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
      const calls = m.content.filter(b => b.type === 'tool_use');
      out.push({ role: 'assistant', content: text || null,
        ...(calls.length ? { tool_calls: calls.map(c => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.input || {}) } })) } : {}) });
      continue;
    }
    // user turn: may contain tool results (→ role:tool messages) and/or normal content
    const results = m.content.filter(b => b.type === 'tool_result');
    const pendingImages = [];
    for (const r of results) {
      const text = r.content.filter(b => b.type === 'text').map(b => b.text).join('\n') || (r.isError ? 'error' : 'ok');
      out.push({ role: 'tool', tool_call_id: r.toolUseId, content: r.isError ? `ERROR: ${text}` : text });
      pendingImages.push(...r.content.filter(b => b.type === 'image'));
    }
    const rest = m.content.filter(b => b.type === 'text' || b.type === 'image');
    // Chat-completions tool messages can't carry images, so images from tools ride along in a user message.
    const parts = [
      ...(pendingImages.length ? [{ type: 'text', text: '(Images returned by the tool calls above:)' }, ...pendingImages.map(imagePart)] : []),
      ...rest.map(b => (b.type === 'image' ? imagePart(b) : { type: 'text', text: b.text })),
    ];
    if (parts.length) out.push({ role: 'user', content: parts.every(p => p.type === 'text') ? parts.map(p => p.text).join('\n') : parts });
  }
  const headers = key ? { authorization: `Bearer ${key}` } : {};
  if (provider === 'openrouter') Object.assign(headers, { 'HTTP-Referer': 'https://feedloom.local', 'X-Title': 'Feedloom' });
  const body = {
    model, messages: out,
    tools: tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.schema } })),
  };
  const j = await post(`${base}/chat/completions`, headers, body, signal);
  const msg = j.choices?.[0]?.message || {};
  const content = [];
  const text = Array.isArray(msg.content) ? msg.content.map(p => p.text || '').join('') : msg.content;
  if (text) content.push({ type: 'text', text });
  for (const c of msg.tool_calls || []) {
    let input = {}; try { input = JSON.parse(c.function?.arguments || '{}'); } catch { input = { _raw: c.function?.arguments }; }
    content.push({ type: 'tool_use', id: c.id || `call_${Math.random().toString(36).slice(2)}`, name: c.function?.name, input });
  }
  return { content, stop: content.some(b => b.type === 'tool_use') ? 'tool_use' : 'end' };
}
