import test from 'node:test';
import assert from 'node:assert/strict';
import { classify, findModels, makePlan, factLines, sentences, matchTasks, runPlan } from '../assistant-plan.js';
import { PUMP_NOTES } from '../seed-equipment.js';

const models = ['IC310', 'IC311', 'IC325', 'IC650712', 'MRC30', 'ST5OV', 'DPV-H', 'FM-H'].map((code) => ({ code, name: code, notes: PUMP_NOTES[code] || '' }));

test('a model is found however it is written', () => {
  for (const t of ['ic 310', 'IC-310', 'ic310', 'IC310-1', 'vad är blandarvolymen på ic  310?']) assert.deepEqual(findModels(t, models), ['IC310'], t);
  assert.deepEqual(findModels('mr c 30 och st-5 ov', models).sort(), ['MRC30', 'ST5OV']);
  assert.deepEqual(findModels('dpv h och fm-h', models).sort(), ['DPV-H', 'FM-H']);
  assert.deepEqual(findModels('ic3100 eller ic31', models), []);                       // not a prefix of another number
});

test('what kind of answer is wanted', () => {
  const c = (t) => classify(t).intent;
  assert.equal(c('What is the mixer volume for ic 310?'), 'spec'); assert.equal(c('max tryck ic650712'), 'spec'); assert.equal(c('hur tung är mr c 30'), 'spec');
  assert.equal(c('När ska IC310 servas, byta olja?'), 'service'); assert.equal(c('byt filter intervall'), 'service');
  assert.equal(c('IC310 larm E5 vad betyder det'), 'fault'); assert.equal(c('artikelnummer på kolvtätning'), 'part'); assert.equal(c('330.015'), 'part');
  assert.equal(c('vilka maskiner är lediga nästa vecka'), 'status'); assert.equal(c('hur startar jag pumpen'), 'howto');
  assert.equal(c('boka IC310-1 på måndag'), 'action'); assert.equal(c('hej'), 'general');
  assert.deepEqual(classify('mixer volume').aspects, ['mixer', 'volume']);
});

test('the plan: facts first for a basic fact, manuals when there is no model, nothing else for a status', () => {
  const p = makePlan('What is the mixer volume for ic 310?', models);
  assert.deepEqual(p.steps, ['fakta', 'manual']); assert.deepEqual(p.models, ['IC310']);
  assert.match(p.summary, /tekniska data/); assert.match(p.summary, /blandare/); assert.match(p.summary, /IC310/);
  assert.deepEqual(makePlan('hur stor är blandarvolymen', models).steps, ['manual']);               // no model named: facts belong to a model
  assert.deepEqual(makePlan('vilka maskiner är lediga', models).steps, ['maskindata']);
  assert.deepEqual(makePlan('när ska IC310 servas', models).steps, ['service', 'manual']);
  assert.deepEqual(makePlan('felkod på IC325', models).steps, ['manual', 'fakta']);
});

test('the facts that answer the question', () => {
  assert.deepEqual(sentences(PUMP_NOTES.IC310), ['Injekteringspump ZMP 610.', 'Max flöde 1,5 m³/h, max tryck 100 bar, 9,1 kW.', 'Blandare/omrörare 100/150 l.']);
  const mix = factLines(models, ['IC310'], ['mixer', 'volume']); assert.deepEqual(mix.map((x) => x.text), ['Blandare/omrörare 100/150 l.']);
  assert.deepEqual(factLines(models, ['IC650712'], ['pressure']).map((x) => x.text), ['Max flöde 4,9 m³/h, max tryck 88 bar, 17,5 kW.']);
  assert.equal(factLines(models, ['IC310'], ['weight']).length, 0);
  assert.equal(factLines(models, ['IC310'], []).length, 3);                                         // no aspect named: all of it
  assert.equal(factLines(models, ['IC311'], ['mixer']).length, 1);
});

test('service points are matched on shared words', () => {
  const tasks = [{ task: 'Byta hydraulolja' }, { task: 'Smörj kolvstången' }, { task: 'Kontrollera slangar' }];
  assert.deepEqual(matchTasks(tasks, 'när ska jag byta oljan?', () => 'var 6:e månad').map((x) => x.task), ['Byta hydraulolja']);
  assert.deepEqual(matchTasks(tasks, 'hur högt är det', () => ''), []);
  assert.deepEqual(matchTasks([{ task: 'Kontrollera packning pumpfäste, motor och pump' }], 'hur startar jag pumpen', () => ''), []);      // "pump" alone is no match
});

test('acting: follow the path, stop at the first step that answers, skip the rest, and survive a failing source', async () => {
  const calls = [];
  const src = (name, r) => async () => { calls.push(name); if (r instanceof Error) throw r; return r; };
  const plan = makePlan('mixer volume ic310', models);
  const a = await runPlan(plan, { fakta: src('fakta', { found: true, answers: true, detail: 'x' }), manual: src('manual', { found: true, detail: 'y' }) });
  assert.deepEqual(calls, ['fakta']); assert.equal(a.answeredBy, 'fakta'); assert.equal(a.trace[1].skipped, true);
  calls.length = 0;
  const b = await runPlan(plan, { fakta: src('fakta', { found: false, detail: 'Inget.' }), manual: src('manual', { found: true, answers: true, detail: '3 träffar.' }) });
  assert.deepEqual(calls, ['fakta', 'manual']); assert.equal(b.answeredBy, 'manual');
  const c = await runPlan(plan, { fakta: src('fakta', new Error('down')), manual: src('manual', { found: true, detail: 'ok' }) });
  assert.equal(c.trace[0].found, false); assert.equal(c.trace[1].found, true); assert.equal(c.answeredBy, null);
  const steps = []; await runPlan(plan, { fakta: src('f', { found: false }), manual: src('m', { found: false }) }, (s, st) => steps.push(s + ':' + st));
  assert.deepEqual(steps, ['fakta:start', 'fakta:done', 'manual:start', 'manual:done']);
});
