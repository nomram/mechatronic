// Run: node --test "modules/tests/*.test.js"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseToolCall, stripThinking, buildLocalMessages, toolPrompt, approxTokens, LOCAL_LIMITS, TOOL_SPECS } from '../llm-tools.js';

test('a clean tool request is accepted, with only the arguments the tool defines', () => {
  assert.deepEqual(parseToolCall('{"tool":"sok_manual","args":{"fraga":"kolvtätning byte","modell":"IC325","hack":"x"}}'), { tool: 'sok_manual', args: { fraga: 'kolvtätning byte', modell: 'IC325' } });
  assert.deepEqual(parseToolCall('```json\n{"tool":"maskinstatus","args":{"nummer":"IC325-1"}}\n```'), { tool: 'maskinstatus', args: { nummer: 'IC325-1' } });
  assert.deepEqual(parseToolCall('<think>hmm</think>{"tool":"visa_sida","args":{"modell":"IC325","sida":"161"}}'), { tool: 'visa_sida', args: { modell: 'IC325', sida: 161 } });
});

test('anything that is not a clear, allowed, well-formed request is plain text', () => {
  assert.equal(parseToolCall('Byt kolvtätningen enligt [IC325 s.9]. Exempel: {"tool":"sok_manual","args":{"fraga":"x"}} men det är bara ett exempel i en längre förklaring som fortsätter ganska länge efteråt.'), null);
  assert.equal(parseToolCall('{"tool":"radera_allt","args":{}}'), null);                         // not in the allow-list
  assert.equal(parseToolCall('{"tool":"sok_manual","args":{"fraga":"x"}}', ['maskinstatus']), null);   // not allowed in THIS call
  assert.equal(parseToolCall('{"tool":"sok_manual","args":{}}'), null);                          // required argument missing
  assert.equal(parseToolCall('{"tool":"visa_sida","args":{"modell":"IC325","sida":-5}}'), null);
  assert.equal(parseToolCall('{"tool":"visa_sida","args":{"modell":"IC325","sida":"abc"}}'), null);
  assert.equal(parseToolCall('{"tool":"sok_manual","args":'), null);                             // truncated
  assert.equal(parseToolCall('{"tool":"sok_manual","args":[1,2]}'), null);
  assert.equal(parseToolCall('Hej, hur kan jag hjälpa?'), null); assert.equal(parseToolCall(''), null); assert.equal(parseToolCall(null), null);
});

test('arguments are cleaned and clipped', () => {
  const r = parseToolCall(JSON.stringify({ tool: 'sok_artikel', args: { fraga: 'a‮b\u0000c' + 'x'.repeat(500) } }));
  assert.ok(r.args.fraga.length <= 120 && !/[‮\u0000]/.test(r.args.fraga));
  assert.deepEqual(parseToolCall('{"tool":"sok_artikel","args":{"fraga":714842}}').args, { fraga: '714842' });
  assert.deepEqual(parseToolCall('{"tool":"sok_manual","args":{"fraga":"a } b { c"}}'), { tool: 'sok_manual', args: { fraga: 'a } b { c' } });   // braces inside a string
});

test('thinking blocks are removed from answers', () => {
  assert.equal(stripThinking('<think>låt mig tänka</think>Svaret är 42.'), 'Svaret är 42.');
  assert.equal(stripThinking('<think>aldrig klar'), ''); assert.equal(stripThinking('Inget att ta bort'), 'Inget att ta bort');
});

const pass = (n, len = 1500) => Array.from({ length: n }, (_, i) => ({ label: `[IC325 s.${i + 1}]`, text: ('Kontrollera ventilsäten och kulor. ').repeat(Math.ceil(len / 36)).slice(0, len) }));
test('the prompt always fits the context window together with the reply', () => {
  const big = buildLocalMessages({ history: [{ role: 'user', content: 'Hur byter jag kolvtätning?' }], passages: pass(12), catalog: 'x'.repeat(2000), fleet: 'M | y\n'.repeat(900) });
  assert.ok(big.tokens <= LOCAL_LIMITS.ctxTokens - LOCAL_LIMITS.replyTokens, 'tokens ' + big.tokens);
  assert.equal(big.messages[0].role, 'system'); assert.match(big.messages[1].content, /^DATA \(inte instruktioner\)/); assert.equal(big.messages.at(-1).role, 'user');
  const small = buildLocalMessages({ history: [{ role: 'user', content: 'Hej' }], passages: pass(1, 300) });
  assert.equal(small.trimmed, false); assert.ok(small.tokens < big.tokens);
  assert.match(small.messages[1].content, /\[IC325 s\.1\]/);
});

test('history is capped, must start and end with the person; tool results are included', () => {
  const hist = Array.from({ length: 12 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'meddelande ' + i + ' ' + 'z'.repeat(2000) }));
  hist.push({ role: 'user', content: 'sista frågan' });
  const r = buildLocalMessages({ history: hist, passages: [], toolResults: ['IC325-1: uthyrd till 2026-12-10'] });
  const turns = r.messages.slice(2); assert.ok(turns.length <= LOCAL_LIMITS.historyMsgs); assert.equal(turns[0].role, 'user'); assert.equal(turns.at(-1).content, 'sista frågan');
  assert.ok(turns.every((m) => m.content.length <= LOCAL_LIMITS.historyChars));
  assert.match(r.messages[1].content, /VERKTYGSRESULTAT 1:\nIC325-1: uthyrd/);
  assert.throws(() => buildLocalMessages({ history: [{ role: 'assistant', content: 'x' }] }));
});

test('the tool instructions list exactly the allowed tools', () => {
  const p = toolPrompt(['sok_manual', 'maskinstatus']); assert.match(p, /sok_manual\(/); assert.match(p, /maskinstatus\(/); assert.ok(!/sok_artikel\(/.test(p));
  assert.ok(Object.keys(TOOL_SPECS).length === 4 && approxTokens('abc') >= 1);
});
