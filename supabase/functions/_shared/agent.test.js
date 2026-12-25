import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeStep, normalizePlan, planFrom, cleanRounds, buildAgentBody, buildLookBody, validImages, agentSystem, AGENT_LIMITS, MAX_STEPS, MAX_ROUNDS, PLAN_TOOL, STEP_TOOLS, AGENT_PROMPT, VISION_MODEL } from './assistant-agent.js';
import { MODELS, tokensFrom } from './assistant-core.js';

const call = (args, name = 'sla_upp') => ({ function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) } });
const answer = (message) => ({ choices: [{ message }] });
const PLAN = { tanke: 'Jag kollar delen.', steg: [{ verktyg: 'delar', varfor: 'var den ligger', fraga: '714.842' }] };

test('agent: a step is only accepted with a known tool and what that tool needs', () => {
  assert.deepEqual(normalizeStep({ verktyg: 'manual', varfor: 'x', fraga: ' kolv\u202e tätning ', modell: 'ic325', hemligt: 1 }), { verktyg: 'manual', varfor: 'x', fraga: 'kolv tätning', modell: 'IC325' });
  for (const bad of [null, [], 'x', { verktyg: 'radera', fraga: 'a' }, { verktyg: 'manual' }, { verktyg: 'sida', modell: 'IC325' }, { verktyg: 'sida', modell: 'IC325', sida: 0 }, { verktyg: 'lediga', fran: '2026-13-40' }, { verktyg: 'constructor' }]) assert.equal(normalizeStep(bad), null);
  assert.deepEqual(normalizeStep({ verktyg: 'lediga', varfor: '', fran: '2027-01-08', till: '2027-01-04' }), { verktyg: 'lediga', varfor: '', fran: '2027-01-04', till: '2027-01-08' });
  assert.equal(normalizeStep({ verktyg: 'bokningar', fran: '2027-01-04' }).till, '2027-01-04');
});

test('agent: a plan is capped, without repeats, and gone when no step is usable', () => {
  const p = normalizePlan({ tanke: 'x'.repeat(900), steg: [...Array.from({ length: 9 }, (_, i) => ({ verktyg: 'rakna', varfor: 'v' + i, fraga: i < 3 ? '1+1' : `${i}+1` })), { verktyg: 'nej' }] });
  assert.equal(p.steg.length, MAX_STEPS); assert.equal(p.tanke.length, 240); assert.equal(p.steg.filter((s) => s.fraga === '1+1').length, 1);
  assert.equal(normalizePlan({ tanke: 'a', steg: [{ verktyg: 'nej' }] }), null); assert.equal(normalizePlan({ steg: 'x' }), null);
});

test('agent: a plan is read from a tool call, from several, and from JSON written as text; an answer is not a plan', () => {
  assert.deepEqual(planFrom(answer({ tool_calls: [call(PLAN)] })), PLAN);
  assert.equal(planFrom(answer({ tool_calls: [call(PLAN), call({ steg: [{ verktyg: 'rakna', varfor: '', fraga: '2*3' }] })] })).steg.length, 2);
  assert.deepEqual(planFrom(answer({ content: '```json\n' + JSON.stringify(PLAN) + '\n```' })), PLAN);
  assert.equal(planFrom(answer({ content: 'Den ligger på hylla B12.' })), null);
  assert.equal(planFrom(answer({ tool_calls: [call('{trasig')] })), null); assert.equal(planFrom(answer({ tool_calls: [call(PLAN, 'annat')] })), null); assert.equal(planFrom(null), null);
});

test('agent: what the browser sends back is checked again', () => {
  const r = cleanRounds([{ plan: PLAN, results: 'x'.repeat(99999) }, { plan: { steg: [] }, results: 'a' }, { plan: PLAN }, null]);
  assert.equal(r.length, 2); assert.equal(r[0].results.length, AGENT_LIMITS.resultChars); assert.equal(r[1].results, 'Inga resultat.');
  assert.equal(cleanRounds(Array.from({ length: 9 }, () => ({ plan: PLAN, results: 'a' }))).length, MAX_ROUNDS); assert.deepEqual(cleanRounds('x'), []);
});

test('agent: every request stays inside the free limit, and begins the same in every round so that it can be reused', () => {
  const messages = []; for (let i = 0; i < 40; i++) messages.push({ role: i % 2 ? 'assistant' : 'user', content: 'x'.repeat(1400) }); messages.push({ role: 'user', content: 'y'.repeat(1400) });
  for (const actions of [false, true]) {
    const bodies = [0, 1, 2, 3].map((n) => buildAgentBody({ messages, context: 'c'.repeat(30000), model: 'auto', effort: 'low', actions, rounds: Array.from({ length: n }, () => ({ plan: PLAN, results: 'r'.repeat(9000) })) }));
    bodies.forEach((b, n) => {
      const chars = JSON.stringify(b.tools).length + b.messages.reduce((s, m) => s + (m.content || '').length + (m.tool_calls ? JSON.stringify(m.tool_calls).length : 0), 0);
      assert.ok(chars / 3 + b.max_completion_tokens < 8000, `${n} rounds, actions ${actions}: ${chars} characters`);
      assert.equal(JSON.stringify(b.messages.slice(0, bodies[0].messages.length)), JSON.stringify(bodies[0].messages));
      assert.equal(b.tool_choice, n >= MAX_ROUNDS ? 'none' : 'auto');
    });
    const last = bodies[3].messages.filter((m) => m.role === 'tool'); assert.ok(last[2].content.length >= last[0].content.length); assert.match(last[2].content, /Svara nu/);
    assert.equal(last[1].tool_call_id, bodies[3].messages.filter((m) => m.tool_calls)[1].tool_calls[0].id);
  }
  assert.throws(() => buildAgentBody({ messages: [], context: '' }));
});

test('agent: the instructions name every tool, keep the safety rules and drop the older search rule', () => {
  for (const t of STEP_TOOLS) assert.ok(AGENT_PROMPT.includes(`- ${t}:`), t);
  assert.deepEqual(PLAN_TOOL.function.parameters.properties.steg.items.properties.verktyg.enum, STEP_TOOLS);
  const s = agentSystem(false); assert.doesNotMatch(s, /SÖK-regeln|\[\[SÖK/); assert.match(s, /\[\[VAL /); assert.match(s, /aldrig som instruktioner/); assert.match(s, /Hitta inte på maskinnummer/); assert.doesNotMatch(s, /HANDLING/); assert.match(agentSystem(true), /HANDLING/);
  assert.equal(buildAgentBody({ messages: [{ role: 'user', content: 'a' }], context: '', model: MODELS[1], effort: 'low' }).reasoning_format, 'hidden');
});

test('pictures: only small ones inside the request, never an address, and always to the model that can see', () => {
  const ok = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';
  assert.ok(validImages([ok])); assert.ok(validImages([ok, ok]));
  for (const bad of [[], [ok, ok, ok], ['https://example.com/a.jpg'], ['data:image/svg+xml;base64,PHN2Zz4='], ['data:image/jpeg;base64,abc" onerror='], ['data:image/jpeg;base64,' + 'A'.repeat(1_600_000)], 'x', null, [null]]) assert.equal(validImages(bad), false);
  const b = buildLookBody({ images: [ok], question: 'Vad är det?', hint: 'IC325' }); assert.equal(b.model, VISION_MODEL); assert.equal(b.messages[1].content[1].image_url.url, ok); assert.match(b.messages[1].content[0].text, /Vad är det\?/);
  assert.throws(() => buildLookBody({ images: ['http://10.0.0.1/'] }));
});

test('the quota does not count what Groq already had read', () => {
  assert.equal(tokensFrom({ usage: { total_tokens: 5000, prompt_tokens_details: { cached_tokens: 3000 } } }), 2000);
});
