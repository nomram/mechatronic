// Run: node --test "scripts/tests/*.test.mjs"  - the on-device assistant's loop, with a fake engine (no GPU, no model).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askAssistant, isConfigured, deviceHint, webgpuSupport, __test } from '../../js/local-llm.js';

// a fake WebLLM engine: replies are scripted, streamed in small pieces, and every request is recorded
function fakeEngine(replies) {
  const calls = [];
  return {
    calls,
    interruptGenerate() { this.interrupted = true; },
    chat: { completions: { async create(req) {
      calls.push(req); const text = replies.shift() ?? 'slut';
      return (async function* () { for (let i = 0; i < text.length; i += 7) yield { choices: [{ delta: { content: text.slice(i, i + 7) } }] }; })();
    } } },
  };
}
const passages = [{ label: '[IC325 s.9]', text: 'Byt kolvtätning vid läckage. Artikel 714.842.' }];

test('a plain answer is streamed and returned', async () => {
  const e = fakeEngine(['Byt tätningen enligt [IC325 s.9].']); __test.setEngine(e); const seen = [];
  const r = await askAssistant('Hur byter jag kolvtätning?', passages, {}, { onToken: (t) => seen.push(t) });
  assert.equal(r.text, 'Byt tätningen enligt [IC325 s.9].'); assert.deepEqual(r.toolCalls, []); assert.ok(seen.length > 1 && seen.at(-1) === r.text);
  const req = e.calls[0]; assert.equal(req.stream, true); assert.ok(req.max_tokens <= 700); assert.equal(req.messages[0].role, 'system'); assert.equal(req.extra_body.enable_thinking, false);
  assert.match(req.messages[1].content, /\[IC325 s\.9\] Byt kolvtätning/); assert.equal(req.messages.at(-1).content, 'Hur byter jag kolvtätning?');
});

test('a tool request runs the tool, feeds the result back, and the JSON is never shown as an answer', async () => {
  const e = fakeEngine(['{"tool":"maskinstatus","args":{"nummer":"IC325-1"}}', 'IC325-1 är uthyrd till 10 december.']); __test.setEngine(e); const seen = [];
  const ran = []; const tools = { maskinstatus: async (a) => { ran.push(a); return 'IC325-1: uthyrd till 2026-12-10'; } };
  const r = await askAssistant('Är IC325-1 ledig?', [], tools, { onToken: (t) => seen.push(t) });
  assert.deepEqual(ran, [{ nummer: 'IC325-1' }]); assert.equal(r.toolCalls.length, 1); assert.equal(r.text, 'IC325-1 är uthyrd till 10 december.');
  assert.ok(seen.every((t) => !t.includes('"tool"')), 'JSON leaked into the shown answer');
  assert.match(e.calls[1].messages[1].content, /VERKTYGSRESULTAT 1:\nmaskinstatus\(\{"nummer":"IC325-1"\}\):\nIC325-1: uthyrd/);
});

test('tools that are not offered, broken tools and endless tool loops are all contained', async () => {
  __test.setEngine(fakeEngine(['{"tool":"sok_artikel","args":{"fraga":"x"}}']));
  const r1 = await askAssistant('q', [], { maskinstatus: () => 'x' });                    // sok_artikel is not in this call's tools: treated as text
  assert.equal(r1.toolCalls.length, 0); assert.match(r1.text, /sok_artikel/);
  __test.setEngine(fakeEngine(['{"tool":"maskinstatus","args":{"nummer":"A-1"}}', 'svar']));
  const r2 = await askAssistant('q', [], { maskinstatus: () => { throw new Error('boom'); } });
  assert.match(r2.toolCalls[0].result, /Verktyget misslyckades: boom/); assert.equal(r2.text, 'svar');
  const loop = Array.from({ length: 10 }, () => '{"tool":"maskinstatus","args":{"nummer":"A-1"}}');
  const e3 = fakeEngine(loop); __test.setEngine(e3);
  const r3 = await askAssistant('q', [], { maskinstatus: () => 'ok' });
  assert.ok(e3.calls.length <= 3 && r3.toolCalls.length <= 2);                            // LOCAL_LIMITS.rounds
});

test('Qwen3 thinking blocks never reach the answer; an abort interrupts generation', async () => {
  __test.setEngine(fakeEngine(['<think>Jag funderar lite.</think>Svaret är klart.']));
  assert.equal((await askAssistant('q', [], {})).text, 'Svaret är klart.');
  const e = fakeEngine(['a'.repeat(100)]); __test.setEngine(e); const ac = new AbortController(); ac.abort();
  await askAssistant('q', [], {}, { signal: ac.signal }); assert.equal(e.interrupted, true);
});

test('it refuses to run without a loaded model, and reports configuration and device honestly', async () => {
  __test.setEngine(null);
  await assert.rejects(() => askAssistant('q'), /inte laddad/);
  assert.equal(isConfigured({}), false); assert.equal(isConfigured({ modelId: 'm', modelLib: 'https://x/y.wasm', modelUrls: ['https://x/'] }), true); assert.equal(isConfigured({ modelId: 'm', modelLib: 'l', modelUrls: [] }), false);
  assert.equal((await webgpuSupport()).ok, false);                                           // Node has no navigator.gpu
  assert.equal(typeof deviceHint().weak, 'boolean');
});
