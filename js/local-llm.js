// The offline assistant: a quantized Qwen model (MLC q4f16_1, 4096-token window) running in the browser through WebLLM + WebGPU.
// It is the DEFAULT answer engine when it is set up and downloaded; Groq is the backup (js/assistant-client.js), and the manual search
// (modules/rag.js) is the knowledge for both. Nothing here sends a question anywhere: generation happens on the device.
//
//   const s = await status();                        // { configured, webgpu, downloaded, ready, ... } - what the UI shows
//   await loadModel({ onProgress });                 // downloads once (cached in IndexedDB), then loads into the GPU; R2 first, Hugging Face as fallback
//   const r = await askAssistant('Hur byter jag kolvtätning?', passages, tools, { history, onToken });
//
// Tool calls: the model may answer with a JSON object asking for a read-only lookup (modules/llm-tools.js validates it strictly); the
// matching function in `tools` runs and its result goes back to the model, at most LOCAL_LIMITS.rounds times.
import { config } from './config.js';
import { buildLocalMessages, parseToolCall, stripThinking, LOCAL_LIMITS } from '../modules/llm-tools.js';
import * as logger from './logger.js';

const WEBLLM = new URL('../vendor/web-llm/index.js', import.meta.url).href;
const WORKER_URL = new URL('./llm-worker.js', import.meta.url);

export const llmConfig = () => config.llm || {};
export const isConfigured = (c = llmConfig()) => !!(c.modelId && c.modelLib && Array.isArray(c.modelUrls) && c.modelUrls.length);

let web = null; let engine = null; let worker = null; let loading = null;
const lib = async () => (web || (web = await import(WEBLLM)));

/** Browsers without WebGPU (most iOS before 18, old Android) cannot run the model; the assistant then uses Groq. */
export async function webgpuSupport() {
  if (typeof navigator === 'undefined' || !('gpu' in navigator)) return { ok: false, reason: 'Den här webbläsaren stöder inte WebGPU.' };
  try {
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) return { ok: false, reason: 'Ingen grafikadapter hittades för WebGPU.' };
    return { ok: true, maxBufferMB: Math.round((adapter.limits && adapter.limits.maxBufferSize || 0) / 1048576) };
  } catch (e) { return { ok: false, reason: 'WebGPU kunde inte startas.' }; }
}

/** a rough check of whether this device can hold the model (about 2.5 GB of GPU memory for the 3B model) */
export function deviceHint() {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
  const mem = typeof navigator !== 'undefined' && navigator.deviceMemory ? navigator.deviceMemory : null;     // GB, Chrome only, capped at 8
  const weak = (mobile && (mem === null || mem < 6)) || (mem !== null && mem < 4);
  return { mobile, memGB: mem, weak };
}

const appConfigFor = (url) => {
  const c = llmConfig();
  return {
    cacheBackend: 'indexeddb',                                       // WebLLM >= 0.2.8x name for the old useIndexedDBCache: true
    model_list: [{
      model: url, model_id: c.modelId, model_lib: c.modelLib,
      low_resource_required: true, vram_required_MB: Math.round((c.sizeGB || 1.9) * 1024 * 1.35),
      overrides: { context_window_size: c.contextWindow || 4096 },
      ...(c.integrity && (c.integrity.config || c.integrity.model_lib || c.integrity.tokenizer) ? { integrity: { ...c.integrity, onFailure: 'error' } } : {}),
    }],
  };
};

/** is the model already stored on this device? */
export async function isDownloaded() {
  const c = llmConfig(); if (!isConfigured(c)) return false;
  try { const w = await lib(); return await w.hasModelInCache(c.modelId, appConfigFor(c.modelUrls[0])); } catch { return false; }
}

export async function status() {
  const c = llmConfig(); const configured = isConfigured(c);
  if (!configured) return { configured: false, webgpu: false, downloaded: false, ready: false, reason: 'Ingen offline-modell är inställd än.' };
  const gpu = await webgpuSupport();
  return { configured: true, webgpu: gpu.ok, reason: gpu.reason || '', downloaded: gpu.ok ? await isDownloaded() : false, ready: !!engine, sizeGB: c.sizeGB || 0, modelId: c.modelId, device: deviceHint() };
}

/**
 * Downloads (first time) and loads the model into the GPU. Tries each source in turn: R2 first, Hugging Face as the fallback.
 * @param {{onProgress?: (p:{progress:number, text:string, source:string}) => void}} o
 */
export async function loadModel({ onProgress = () => {} } = {}) {
  if (engine) return engine;
  if (loading) return loading;
  const c = llmConfig(); if (!isConfigured(c)) throw new Error('Ingen offline-modell är inställd.');
  loading = (async () => {
    const gpu = await webgpuSupport(); if (!gpu.ok) throw new Error(gpu.reason);
    try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch { /* a request, not a requirement */ }
    const w = await lib(); let lastErr = null;
    for (const [i, url] of c.modelUrls.entries()) {
      const source = i === 0 ? 'primär källa' : 'reservkälla';
      let wk = null;
      try {
        wk = new Worker(WORKER_URL, { type: 'module' });
        engine = await w.CreateWebWorkerMLCEngine(wk, c.modelId, { appConfig: appConfigFor(url), initProgressCallback: (r) => onProgress({ progress: r.progress, text: r.text, source }) });
        worker = wk; logger.info('Offline-modellen är laddad från', new URL(url).host);
        return engine;
      } catch (e) {
        lastErr = e; if (wk) wk.terminate(); engine = null;
        logger.warn('Modellen kunde inte hämtas från', (() => { try { return new URL(url).host; } catch { return 'okänd källa'; } })(), '-', e && e.message);
        onProgress({ progress: 0, text: 'Det gick inte med den första källan - försöker med reservkällan…', source });
      }
    }
    throw lastErr || new Error('Modellen kunde inte hämtas.');
  })().finally(() => { loading = null; });
  return loading;
}

export async function unload() { try { if (engine) await engine.unload(); } catch { /* already gone */ } if (worker) worker.terminate(); engine = null; worker = null; }
export async function deleteModel() {
  await unload(); const c = llmConfig(); const w = await lib();
  await w.deleteModelAllInfoInCache(c.modelId, appConfigFor(c.modelUrls[0]));
}
export const interrupt = () => { try { engine && engine.interruptGenerate(); } catch { /* nothing running */ } };

/**
 * Answers a question from the manual passages (and read-only tools). Swedish, grounded, with page citations.
 * @param {string} query            the person's question
 * @param {{label:string,text:string}[]} pdfChunks   retrieved manual passages, e.g. {label:'[IC325 s.161]', text:'...'}
 * @param {Record<string,(args:object)=>Promise<string>|string>} tools   read-only lookups the model may request
 * @param {{history?:object[], catalog?:string, fleet?:string, onToken?:(text:string)=>void, signal?:AbortSignal}} opts
 * @returns {Promise<{text:string, toolCalls:{tool:string,args:object,result:string}[], trimmed:boolean}>}
 */
export async function askAssistant(query, pdfChunks = [], tools = {}, opts = {}) {
  if (!engine) throw new Error('Offline-modellen är inte laddad.');
  const allowed = Object.keys(tools);
  const history = [...(opts.history || [])];
  if (!history.length || history[history.length - 1].role !== 'user' || history[history.length - 1].content !== query) history.push({ role: 'user', content: query });
  const toolResults = []; const toolCalls = []; let trimmed = false;

  for (let round = 0; round <= LOCAL_LIMITS.rounds; round++) {
    const built = buildLocalMessages({ history, passages: pdfChunks, catalog: opts.catalog || '', fleet: opts.fleet || '', tools: allowed, toolResults });
    trimmed = trimmed || built.trimmed;
    const stream = await engine.chat.completions.create({
      messages: built.messages, stream: true, temperature: 0.2, top_p: 0.9, max_tokens: LOCAL_LIMITS.replyTokens,
      extra_body: { enable_thinking: false },                        // Qwen3: answer directly (ignored by Qwen2.5)
    });
    let text = '';
    for await (const chunk of stream) {
      if (opts.signal && opts.signal.aborted) { interrupt(); break; }
      const d = chunk.choices && chunk.choices[0] && chunk.choices[0].delta && chunk.choices[0].delta.content;
      if (!d) continue;
      text += d;
      // a reply that starts like a JSON tool request is not shown as an answer
      if (opts.onToken && !/^\s*(\{|```|<think>)/.test(text)) opts.onToken(stripThinking(text));
    }
    const call = round < LOCAL_LIMITS.rounds && allowed.length ? parseToolCall(text, allowed) : null;
    if (!call) return { text: stripThinking(text), toolCalls, trimmed };
    let result;
    try { result = String(await tools[call.tool](call.args)); } catch (e) { result = 'Verktyget misslyckades: ' + (e && e.message ? e.message : 'okänt fel'); }
    toolCalls.push({ tool: call.tool, args: call.args, result });
    toolResults.push(`${call.tool}(${JSON.stringify(call.args)}):\n${result}`);
  }
  return { text: '', toolCalls, trimmed };
}

/** test seam: lets the unit tests inject a fake engine (never used by the app) */
export const __test = { setEngine(e) { engine = e; } };
