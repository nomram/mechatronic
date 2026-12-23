// Equipment that can be rented on its own, models with options, and the technical facts of the Häny pumps. One source for the demo mode,
// supabase/seed.sql (scripts/gen-seed.mjs) and supabase/live-items.sql. Facts: Häny's own pages (the table of the manual pumps) and AHLM's ST-5 page.

/** what a Häny pump can be booked together with: another unit, booked for the same days */
export const PUMP_OPTIONS = [
  { kind: 'item', label: 'DPV-H dataloggare', model: 'DPV-H' },
  { kind: 'item', label: 'Flödesmätare Häny', model: 'FM-H' },
];

/** new models (code, name, manufacturer, category 'maskin' | 'utrustning', notes, options, units = how many we own) */
export const EXTRA_MODELS = [
  { code: 'DPV-H', name: 'DPV-H dataloggare', manufacturer: 'JEAN LUTZ', category: 'utrustning', units: 1,
    notes: 'Display och enkel styrning av flöde, tryck och volym. Dataregistrering/loggning via USB, trådlös koppling (Bluetooth) möjlig med en Dialog. Tillverkas av Jean Lutz, säljs av Häny.', options: [] },
  { code: 'FM-H', name: 'Flödesmätare Häny', manufacturer: 'HÄNY', category: 'utrustning', units: 1,
    notes: 'Flödesmätare till Häny-pumparna (IC), modell FLOW 38 (DN25 / PN100, Rp 1-anslutningar, display). Manualen finns under dokument. 3D-modell finns på maskinsidan.', options: [] },
  { code: 'HEMH-20', name: 'TEI HEMH1000-20', manufacturer: 'TEI ROCK DRILLS', category: 'maskin', units: 1,
    notes: 'TEI HEMH1000-20: borrmast för grävmaskin (över 25 ton), komplett utrustad för stagborrning. Slaglängd 6 m (längd 7,2 m). Topphammare TE1000 med T76-nacke för stag T52, T73 och T103 (till exempel Ischebeck TITAN). Vinsch, centraliserare samt klämma och brytare (265 mm). Fäste S60 med bultplatta, lätt att byta mot grävmaskinens eget. Hydraulkraft från grävmaskinens hammarkrets, ingen extra hydraulik. TE1000: flöde 269 l/min, tryck 207 bar, vikt 3 134 kg, dragkraft 53 kN. Stänger och kronor ingår inte.', options: [] },
  { code: 'MRC30', name: 'MR C 30', manufacturer: 'MARINI', category: 'maskin', units: 1,
    notes: 'Borrigg på larvband med separat kraftaggregat från Marini (vi är återförsäljare), för mikropålar och borrning i befintliga byggnader och trånga utrymmen. Motoreffekt 33-55 kW. Dragkraft 3 500 daN. Klämöppning max 310 mm. Vikt rigg 2 700-3 200 kg. Vikt aggregat 1 700-2 400 kg. Aggregatet kan stå upp till 70 m från riggen. 3D-modell finns på maskinsidan.',
    options: [{ kind: 'item', label: 'Rotator ID 800', model: 'ID800' }, { kind: 'item', label: 'Borrhammare MA 500/2 ID', model: 'MA5002ID' }] },
  // the hammer that is built on the HEMH mast: locked to it (host), never booked by itself
  { code: 'TE1000', name: 'TE1000', manufacturer: 'TEI ROCK DRILLS', category: 'utrustning', units: 1, host: 'HEMH-20',
    notes: 'Borrhammare (topphammare) som sitter fast på borrmasten TEI HEMH1000-20. Flöde 269 l/min. Arbetstryck 207 bar. Nacke T76 för stag T52, T73 och T103. Hyrs ut ihop med HEMH.', options: [] },
  // the drifter that is built on the MR-6 PN: locked to it, never booked by itself
  { code: 'MA100S3R', name: 'MA 100 S 3R', manufacturer: 'MARINI', category: 'utrustning', units: 1, host: 'MR6PN',
    notes: 'Tryckluftsdriven borrhammare (topphammare) som sitter fast på borrvagnen MARINI MR-6 PN, för konsolidering med självborrande stag och bergbultning. Spolning med luft och vatten samt injektering genom svivel. Luftflöde slag 4 500 l/min. Luftflöde rotation 2 500 l/min. Slagfrekvens 2 800 slag/min. Slagenergi 180 Nm. Slageffekt 8 kW. Hyrs ut ihop med MR-6 PN.', options: [] },
  { code: 'ID800', name: 'ID 800', manufacturer: 'MARINI', category: 'utrustning', units: 1,
    notes: 'Rotator (rotationshuvud) till MARINI MR C 30, för roterande borrning, till exempel djupgrundläggning. Två motorer och två växlar. Motor 400 / 630 cm³. Max vridmoment 330/660 eller 500/1000 daNm. Max varvtal 140/70 eller 90/45 varv/min. Arbetstryck 200 bar. Oljeflöde 150 l/min. Utgående axel API 3 1/2". Genomgång 1 1/2". Vikt 300 kg.', options: [] },
  { code: 'MA5002ID', name: 'MA 500/2 ID', manufacturer: 'MARINI', category: 'utrustning', units: 1,
    notes: 'Borrhammare (topphammare) till MARINI MR C 30, för självborrande stag, bergspik och förstärkningsarbeten. Spolning med luft och vatten samt injektering genom svivel. Slagenergi 320 Nm. Slagfrekvens 2 100-2 300 slag/min. Slageffekt 15 kW. Oljeflöde slag 40-50 l/min. Oljeflöde rotation 70 l/min. Arbetstryck 150-180 bar. Gänga C90 - R51. Kan byggas om för sänkhammare upp till 6" och roterande verktyg.', options: [] },
  { code: 'MR6PN', name: 'MR-6 PN', manufacturer: 'MARINI', category: 'maskin', units: 1,
    notes: 'MARINI MR-6 PN: portabel pneumatisk borrvagn för mikropålar inne i byggnader och trånga utrymmen. Modulärt mast (MCDP) vars längd anpassas efter utrymmet, med svängbart manöverdon som styr alla funktioner. Matning 700-1 200 mm. Total längd 1 897-2 397 mm. Tryckkraft 950 daN. Dragkraft 950 daN. Rotationshuvud EP 95: 80 daNm, 40 rpm. Rotationshuvud EP 120: 120 daNm, 45 rpm. Genomgång i huvudet 1". Bergborrmaskin MA 100 S3R: 32 daNm, 160 rpm. Slagenergi 180 Nm. Slagfrekvens 2 800 slag/min. Stänger R32 / R38 / R51 och Ischebeck TITAN 30/40/52. Vikt 300 kg (kort slag) eller 330 kg (långt slag). Tillval: pneumatisk klämma och säkerhetsbur. Måtten kan ändras på begäran. Broschyr och ritningar (slaglängd 730 mm) finns under dokument.', options: [] },
  { code: 'ST5OV', name: 'ST-5 OV', manufacturer: 'AHLM', category: 'maskin', units: 1,
    notes: 'Säcktömmare med transportskruv för dammfri hantering av torrbruk och pulver (AHLM), med omrörare (OV). Kapacitet 200-400 kg/min. Behållare 2,5 ton torrpulver. Skruvmotor 2,2 kW. Vikt 450 kg. Mått 1 980 x 3 050 x 1 450 mm. Tillval: vibrator (0,16 kW), flödesmätare för vatten. Kan hyras med eller utan vågcell.',
    options: [{ kind: 'choice', label: 'Vågcell', choices: ['Med vågcell', 'Utan vågcell'], default: 'Med vågcell' }, { kind: 'item', label: 'ST-5 VC vågcell', model: 'ST5VC' }] },
  { code: 'ST5VC', name: 'ST-5 VC Vågcell', manufacturer: 'AHLM', category: 'utrustning', units: 1,
    notes: 'Vågcell till ST-5 (AHLM): väger behållaren så att uttaget av torrbruk kan följas. Hyrs tillsammans med ST-5 OV (välj "Med ST-5 VC vågcell" när ST-5 bokas) eller på egen hand.', options: [] },
];

/** the pumps' technical facts, written to a model's notes only while its notes are empty */
export const PUMP_NOTES = {
  IC310: 'Injekteringspump ZMP 610. Max flöde 1,5 m³/h, max tryck 100 bar, 9,1 kW. Blandare/omrörare 100/150 l.',
  IC311: 'Injekteringspump ZMP 611. Max flöde 2,0 m³/h, max tryck 75 bar, 9,1 kW. Blandare/omrörare 100/150 l. Ser ut som IC310 men har en annan kolv och texten 311 (enligt Hänys tabell: mer flöde, lägre maxtryck än IC310).',
  IC325: 'Injekteringspump ZMP 625, två kolvpumpar (jämnare flöde). Max flöde 2,0 m³/h, max tryck 100 bar, 9,1 kW. Blandare/omrörare 100/150 l. Kan kombineras med en modul för PU-injektering.',
  IC650712: 'IC 650/712, injekteringspump ZMP 712. Max flöde 4,9 m³/h, max tryck 88 bar, 17,5 kW. Blandare/omrörare 300/350 l.',
};
