// Service templates per machine model - the recurring maintenance tasks, extracted from the HÄNY manuals with
// Google's Gemini Notebook (2026-12-03) and condensed here. EVERY row is "verified: false": it is an AI extract, so a
// mechanic/admin must check it against the manual (the source manual + page is stored with every task) and tick it
// verified in the app before anyone relies on it. Pages for a few IC325 / IC650-710 rows were not captured and are left empty.
//
// A task repeats every `days` (1 = daily, 7 = weekly), every `months`, every `hours` of operation - or "first N hours" / "when needed".
// kind: 'recurring' | 'first' (one-off after the first N operating hours) | 'asneeded'

const T = (task, o = {}) => ({ task, kind: 'recurring', days: null, months: null, hours: null, ...o });

// Tasks written once; each model supplies its own manual page numbers.
const TASKS_SERVICE = (p) => [
  T('Kontrollera fettfyllning i automatisk fettsmörjningsbussning på blandningspump och byt vid behov', { months: 3, page: p.grease }),
  T('Byt axeltätningar, kontrollera axelskyddshylsa och O-ring på blandningspump', { kind: 'asneeded', page: p.grease }),
  T('Smörj 3-vägsventil/3-vägskranar', { kind: 'asneeded', page: p.grease }),
  T('Kontrollera omrörarpropeller/omröraraxel för skador och slitage', { kind: 'asneeded', page: p.stirrer }),
  T('Töm vattenbad, rengör tryck-/sugkåpor, spola pumphus, rengör och smörj ventilsäten och ventilkulor, rengör utsidan', { days: 1, page: p.clean }),
  T('Kontrollera ventilsäten och ventilkulor för slitage och byt vid behov', { months: 1, page: p.clean }),
  T('Kontrollera och byt O-ringar vid behov, rengör pumphus', { months: 1, page: p.clean }),
  T('Byt kolvtätningar/packningsringar och styrringar, kontrollera O-ringar', { kind: 'asneeded', page: p.clean }),
  T('Byt oljefilter efter de första 100 driftstimmarna', { kind: 'first', hours: 100, page: p.oil }),
  T('Byt olja och oljefilter efter de första 500 driftstimmarna', { kind: 'first', hours: 500, page: p.oil }),
  T('Håll hela hydraulaggregatet och reglagen rena', { days: 1, page: p.oil }),
  T('Kontrollera oljenivån i hydraulaggregatet och fyll på vid behov', { months: 1, page: p.oil }),
  T('Kontrollera oljefiltrets nedsmutsningsindikator, byt filterpatron om visaren står i röd zon', { months: 1, page: p.oil }),
  T('Byt luftfilterpatron på hydraulaggregatet', { months: 1, page: p.oil }),
  T('Byt all hydraulolja och filterpatron', { hours: 1000, page: p.oil }),
];

// The compact-installation manual (Swedish, PM1-102877) applies to all four models.
const TASKS_COMPACT = () => {
  const src = { manual: 'PM1-102877 Kompaktanläggning IC (sv)' };
  return [
    T('Rengör komplett maskin', { days: 1, page: 78, ...src }),
    T('Smörj 3-vägsventil: skruva in tryckskruven 3 varv och vrid spaken', { days: 1, page: 78, ...src }),
    T('Kontrollera vattenbadet i injektionspumpen', { days: 1, page: 78, ...src }),
    T('Kontrollera att blandningspumpen är tät, byt packningar/axelskyddshylsa vid läckage', { days: 7, page: 78, ...src }),
    T('Kontrollera fettfyllning i fettsmörjningshylsa och byt ut i tid', { days: 7, page: 78, ...src }),
    T('Rengör injektionspumpen', { days: 7, page: 78, ...src }),
    T('Kontrollera fettkammaren på 3-vägsventil, fyll på fettstift vid behov', { months: 1, page: 78, ...src }),
    T('Kontrollera omrörningsaxel och byt ut vid behov', { months: 1, page: 78, ...src }),
    T('Kontrollera oljefilter på hydraulaggregat, byt om smutsigt', { days: 7, page: 79, ...src }),
    T('Kontrollera luftfilter på hydraulaggregat, byt om smutsigt', { days: 7, page: 79, ...src }),
    T('Byt oljefilter och hydraulolja efter 1000 driftstimmar', { hours: 1000, page: 79, ...src }),
    T('Funktionskontrollera ventiler i hydraulaggregat (tryckbegränsning, 4/2-vägs, platt-kul, back, stryp, flödesstryp)', { months: 12, page: 79, ...src }),
    T('Kontrollera packning pumpfäste/styrblock, hydraulslang, kopplingstandkrans, motor, O-ring rengöringslock och pump', { months: 12, page: 79, ...src }),
    T('Byt hydraulolja', { months: 12, page: 79, ...src }),
    T('Byt ut hydraulslangar och ledningskompensatorer', { months: 60, page: 79, ...src }),
  ];
};

const MODELS = [
  { code: 'IC310', name: 'IC310', manual: 'Manual IC310', pages: { grease: 45, stirrer: 80, clean: 105, oil: 106 } },
  { code: 'IC311', name: 'IC311', manual: 'Manual IC311', pages: { grease: 45, stirrer: 80, clean: 105, oil: 106 } },
  { code: 'IC325', name: 'IC325', manual: 'Manual IC325 (engelska)', pages: { grease: 45, stirrer: null, clean: 161, oil: 162 } },
  { code: 'IC650-710', name: 'IC650-710', manual: 'Manual IC650-710', pages: { grease: 45, stirrer: null, clean: 330, oil: 331 } },
];

export const SERVICE_TEMPLATES = MODELS.map((m) => ({
  model: m.code,
  tasks: [
    ...TASKS_SERVICE(m.pages).map((t) => ({ ...t, manual: m.manual, page: t.page ?? null, verified: false })),
    ...TASKS_COMPACT().map((t) => ({ ...t, verified: false })),
  ],
}));

export const SEED_MODELS = [
  ...MODELS.map((m) => ({ code: m.code, name: m.name, manufacturer: 'HÄNY', manual: m.manual })),
];

/** Human text for how often a task comes round: "Dagligen", "Varje vecka", "Var 3:e månad", "Efter 500 h", "Vid behov". */
export function describeInterval(t) {
  if (t.kind === 'asneeded') return 'Vid behov';
  if (t.kind === 'first') return `Efter de första ${t.hours} driftstimmarna`;
  const parts = [];
  if (t.days === 1) parts.push('Dagligen');
  else if (t.days === 7) parts.push('Varje vecka');
  else if (t.days) parts.push(`Var ${t.days}:e dag`);
  if (t.months === 1) parts.push('Varje månad');
  else if (t.months === 12) parts.push('Varje år');
  else if (t.months === 60) parts.push('Vart 5:e år');
  else if (t.months) parts.push(`Var ${t.months}:e månad`);
  if (t.hours) parts.push(`Var ${t.hours}:e driftstimme`);
  return parts.join(' / ') || 'Vid behov';
}
