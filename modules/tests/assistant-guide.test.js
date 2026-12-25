import test from 'node:test';
import assert from 'node:assert/strict';
import { checkAnswer, checkLine, recheckQuestion } from '../assistant-check.js';
import { splitChoices, askedIn, faultCase, caseText, fixEntry, isFix, findFixes, fixesText, FIX_PREFIX } from '../assistant-guide.js';
import { readDictation, numberFrom, acceptWord } from '../dictation.js';
import { renderChat } from '../assistant.js';
import { validateAction, describeAction } from '../assistant-actions.js';
import { classify } from '../assistant-plan.js';
import { wantsActions, planConversation } from '../assistant-memory.js';

const models = ['IC310', 'IC311', 'IC325', 'IC650712', 'HEMH-20', 'TE1000', 'MRC30', 'ST5OV', 'MR6PN', 'MA100S3R'];
const machines = ['IC310-1', 'IC325-1', 'IC325-2', 'HEMH-20-1'];

// ---- the check --------------------------------------------------------------------------------------------------------------------------------
const data = '[IC325 s.6] Max tryck 100 bar, flöde 1,5 m³/h. Oljebyte efter 1000 driftstimmar.\nArtikelnummer 714.842 Kolvtätning 80 mm. Åtdragning (Nm) | M12 | 85 | M16 | 210\nbruk_cement(500; 0,8) = 447,443 kg\nWeight 1,250 kg. Relief valve 6.5 MPa';
const check = (a, o = {}) => checkAnswer(a, { data, machines, models, ...o });
const bad = (a, o) => check(a, o).bad.map((b) => b.text);
test('check: what the data says is found, also in another unit, rounded, or from a table', () => {
  for (const [a, n] of [['Max 100 bar [IC325 s.6], byt olja efter 1 000 timmar.', 3], ['Dra med **85 Nm**.', 1], ['447 kg cement och 25 l/min', 2], ['Ca 450 kg', 1], ['Väger 1 250 kg, öppnar vid 65 bar', 2], ['Del 714.842, 80 mm', 2], ['Kör IC325-1', 1], ['2 × 45 = 90 Nm', 1]]) { const c = check(a); assert.deepEqual(c.bad, [], a); assert.equal(c.ok, n, a); }
});
test('check: what has no support is named, once', () => {
  assert.deepEqual(bad('Dra med 90 Nm. Alltså 90 Nm.'), ['90 Nm']); assert.deepEqual(bad('Se [IC325 s.9] och del 714.843.'), ['IC325 s.9', '714.843']); assert.deepEqual(bad('Ta IC325-7'), ['IC325-7']);
  assert.deepEqual(bad('450 kg'), ['450 kg']); assert.deepEqual(bad('5-10 bar'), ['5-10 bar']); assert.deepEqual(bad('100 kW'), ['100 kW']); assert.deepEqual(bad('2 × 45 = 95 Nm'), ['95 Nm']);
});
test('check: the person\'s own figures are not questioned, and ordinary text is left alone', () => {
  assert.deepEqual(bad('Vid 37 bar gäller samma sak', { said: ['Jag har 37 bar'] }), []);
  for (const a of ['Den 2026-12-25 kl 14', 'Ring 070-123 45 67', 'Kolla på 3 a och 2 v', 'Steg 1 av 5, 3 st', 'HEMH-20 är ledig', '']) assert.deepEqual(check(a), { ok: 0, bad: [] }, a);
  assert.equal(checkLine(check('')), ''); assert.match(checkLine(check('90 Nm')), /stöd för värdet 90 Nm/); assert.match(checkLine(check('100 bar')), /finns i underlaget/); assert.match(recheckQuestion(check('90 Nm')), /90 Nm/);
});
test('check: doubtful parts are marked in the answer without breaking links or letting anything in', () => {
  const h = renderChat('Dra **90 Nm**, inte 190 Nm. Se [IC325 s.9] och <b>x</b>', { manuals: ['IC325'], unsure: ['90 Nm', 'IC325 s.9', '<b>x</b>'] });
  assert.equal((h.match(/<mark/g) || []).length, 3); assert.match(h, /href="#\/manual\/IC325\?p=9"><mark[^>]*>IC325 s\.9<\/mark><\/a>/); assert.match(h, /inte 190 Nm/); assert.doesNotMatch(h, /<b>/);
});

// ---- troubleshooting ----------------------------------------------------------------------------------------------------------------------------
const u = (content, t, o = {}) => ({ role: 'user', content, t, ...o }); const a = (content, choices, t, o = {}) => ({ role: 'assistant', text: true, content, choices, t, ...o });
test('guide: the choices are taken out of the answer', () => {
  assert.deepEqual(splitChoices('Är kranen öppen?\n[[VAL Ja | Nej | Vet inte | Ja]]'), { text: 'Är kranen öppen?', choices: ['Ja', 'Nej', 'Vet inte'] });
  assert.deepEqual(splitChoices('Klart [[VAL Ja'), { text: 'Klart', choices: [] }); assert.deepEqual(splitChoices('En [[VAL Ja]]').choices, []); assert.equal(askedIn('Stäng av först. **Är kranen öppen?** Titta på [IC325 s.6]'), 'Är kranen öppen?');
});
test('guide: what has been checked is remembered, and the case ends when nothing more is asked', () => {
  const talk = [u('IC325-1 tappar tryck', 1), a('Läcker det vid kolven?', ['Ja', 'Nej'], 2), u('Nej', 3), { role: 'assistant', content: 'Stoppad.' }, u('Nej', 4)];
  assert.deepEqual(faultCase(talk.slice(0, 3)), { problem: 'IC325-1 tappar tryck', steps: [{ q: 'Läcker det vid kolven?', a: 'Nej' }] });
  const more = [...talk.slice(0, 3), a('Är oljan på rätt nivå?', ['Ja', 'Låg'], 5), u('Låg', 6)]; const c = faultCase(more);
  assert.equal(c.steps.length, 2); assert.equal(c.problem, 'IC325-1 tappar tryck'); assert.match(caseText(c), /1\. Läcker det vid kolven\? -> Nej\n2\. Är oljan på rätt nivå\? -> Låg/);
  assert.equal(faultCase([...more, a('Fyll på olja.', [], 7), u('Tack', 8)]), null); assert.equal(faultCase([u('hej', 1)]), null); assert.equal(faultCase([]), null); assert.equal(caseText(null), '');
  assert.equal(faultCase([u('x tappar', 1), a('Läcker det?', ['Ja', 'Nej'], 2), u('Ja', 2 + 9 * 3600e3)]), null);
  assert.equal(faultCase([u('x tappar', 1, { om: 'IC325-1' }), a('Läcker det?', ['Ja', 'Nej'], 2), u('Förklara sidan', 3, { om: 'IC325 sidan 9' })]), null);
  const two = [u('IC325-1 tappar tryck', 1), a('Läcker det?', ['Ja', 'Nej'], 2), u('IC325-2 startar inte', 3)]; assert.equal(faultCase(two, 4, (t) => /startar inte/.test(t)), null); assert.equal(faultCase(two, 4).steps.length, 1);
  for (const t of ['Pumpen tappar tryck', 'Den startar inte', 'motorn slocknar']) assert.equal(classify(t).intent, 'fault', t);
});
test('learned solutions: found again by other words, for the same kind of machine only, and not when corrected', () => {
  const ms = [{ id: 'a', number: 'IC325-1', model_code: 'IC325' }, { id: 'b', number: 'IC325-2', model_code: 'IC325' }, { id: 'h', number: 'HEMH-20-1', model_code: 'HEMH-20' }];
  const r = (id, machine_id, problem, solution, o = {}) => ({ id, machine_id, ...fixEntry({ problem, solution }), done_at: '2026-12-01T10:00:00Z', ...o });
  const rows = [r('1', 'a', 'Tappar tryck', 'Bytte kolvtätningen 714.842'), r('2', 'h', 'Tappar tryck', 'Bytte slang'), r('3', 'b', 'Startar inte', 'Nytt relä'), { id: '4', machine_id: 'a', task: 'Oljebyte', note: 'tryck', done_at: '2026-12-02' }];
  assert.ok(isFix(rows[0])); assert.equal(rows[0].task, FIX_PREFIX + 'Tappar tryck'); assert.equal(fixEntry({ problem: 'x', solution: ' ' }), null);
  assert.deepEqual(findFixes(rows, ms, { fraga: 'pumpen har inget tryck', family: ['IC325', 'FM-H'] }).map((x) => x.number), ['IC325-1']);
  assert.deepEqual(findFixes(rows, ms, { fraga: 'piston seal', family: ['IC325'] }).map((x) => x.solution), ['Bytte kolvtätningen 714.842']); assert.equal(findFixes(rows, ms, { fraga: 'pumpen låter konstigt', family: ['IC325'] }).length, 0);
  assert.equal(findFixes([...rows, { id: '5', machine_id: 'a', task: 'Oljebyte', corrects_id: '1', note: '' }], ms, { fraga: 'tappar tryck', family: ['IC325'] }).length, 0);
  assert.match(fixesText(findFixes(rows, ms, { fraga: 'tappar tryck', family: ['IC325'] })).text, /IC325-1 \(IC325\) 2026-12-01: Tappar tryck -> Bytte/); assert.equal(fixesText([]).ok, false);
});
test('learned solutions: the assistant can propose one, and only with all it needs', () => {
  const x = validateAction({ action: 'record_fix', number: 'ic325-1', problem: 'Tappar tryck', solution: 'Ny tätning' }); assert.equal(x.number, 'IC325-1'); assert.match(describeAction(x).lines.join(' '), /Löstes av: Ny tätning/);
  assert.equal(validateAction({ action: 'record_fix', number: 'IC325-1', problem: 'x' }), null); assert.equal(wantsActions('Det löste sig, det var tätningen'), true);
  assert.match(planConversation([u('Var ligger den?', 1, { om: 'del 714.842' })]).messages[0].content, /^\[Gäller del 714\.842\] Var/);
});

// ---- dictation ------------------------------------------------------------------------------------------------------------------------------------
const hear = (t, alternatives = []) => readDictation(t, { codes: models, machines, alternatives });
test('dictation: numbers said in words', () => {
  for (const [t, n] of [['trehundratio', '310'], ['tre hundra tjugofem', '325'], ['sex hundra femtio sju hundra tolv', '650712'], ['tusen', '1000'], ['tjugo fem', '25'], ['tre tio', '310'], ['tolv', '12'], ['hej', '']]) assert.equal(numberFrom(t.split(' ')), n, t);
});
test('dictation: codes and article numbers that are certain are written right', () => {
  for (const [t, out] of [['byt olja på i c trehundratio imorgon', 'byt olja på IC310 imorgon'], ['IC 325 streck två läcker', 'IC325-2 läcker'], ['mr c trettio läcker', 'MRC30 läcker'], ['te tusen', 'TE1000'], ['ma 100 s 3 r', 'MA100S3R'], ['var ligger 714 punkt 842?', 'var ligger 714.842?'], ['byt kolv tätning', 'byt kolvtätning'], ['ic sexhundrafemtio sjuhundratolv.', 'IC650712.']]) { const r = hear(t); assert.equal(r.text, out); assert.deepEqual(r.asks, [], t); }
});
test('dictation: what is only likely is asked about, and the text stays as it was', () => {
  const r = hear('hemma 20 tappar tryck'); assert.equal(r.text, 'hemma 20 tappar tryck'); assert.deepEqual(r.asks.map((x) => [x.from, x.to]), [['hemma 20', 'HEMH-20']]); assert.ok(r.asks[0].score > 0.6 && r.asks[0].score < 1);
  assert.equal(acceptWord('kolla hemma 20 nu', r.asks[0]), 'kolla HEMH-20 nu'); assert.equal(acceptWord('något annat', r.asks[0]), null);
  assert.deepEqual(hear('ic 325 1 är trasig').asks.map((x) => x.to), ['IC325-1']); assert.deepEqual(hear('byt väntil', ['byt ventil']).asks.map((x) => x.to), ['ventil']);
});
test('dictation: ordinary speech is left alone', () => {
  for (const t of ['jag vill boka en maskin', 'vi har 310 bar tryck', 'i 20 minuter', 'det kostar 310 kronor', 'hej på dig', 'IC310-1 läcker', '']) { const r = hear(t); assert.equal(r.text, t); assert.deepEqual(r.asks, [], t); }
});
