// What is new, newest first. Written for everybody who uses the app: the same text for every role (a mechanic is not told about
// what only an administrator gets - administrator improvements are one general line). Plain Swedish, short, no technical words.
// To release: put a new entry FIRST with a new `id` (the date, with -2, -3 for another release the same day) - people who have not seen that id get the notice once.
export const CHANGELOG = [
  { id: '2026-12-30-5', title: 'Korten', items: [
    'Kopplad har samma färg som statusen på maskinen den sitter på, till exempel blå när maskinen är uthyrd.',
    'Den lilla knappen på ett kort som du har flyttat är rund igen.',
    'De runda bilderna av det som sitter på en maskin är större på mobilen och på de mindre korten.',
  ] },
  { id: '2026-12-30-4', title: 'Rättningar i bokningen', items: [
    'Appen hänger sig inte längre när man skriver ett årtal för hand i ett datumfält.',
    'Det går inte längre att boka innan maskinens andra bokningar har lästs in.',
    'Trycker du på ett veckonummer markeras hela veckan direkt.',
    'Dagar som har passerat visas nedtonade när de inte går att välja.',
  ] },
  { id: '2026-12-30-3', title: 'Enklare att boka', items: [
    'Välj maskin, så fyller appen i resten: första lediga tiden och de tillbehör som sitter på maskinen. Allt går att ändra innan du bokar.',
    'Maskinen väljs i en lista med bilder där de lediga ligger först.',
    'Är dagarna upptagna föreslår appen nästa lediga tid eller en annan ledig maskin av samma modell.',
    'Tryck på 1 dag, 1 vecka, 2 veckor eller 4 veckor för att välja hur länge.',
    'Bokade du fel? Tryck på Ångra i rutan som visas direkt efteråt.',
  ] },
  { id: '2026-12-30-2', title: 'Kalender och status', items: [
    'En maskin som är reserverad just nu visas som Reserverad, inte som Ledig. Det finns också ett eget filter för reserverade maskiner.',
    'Maskiner och tillbehör som är bokade tillsammans visas på en rad i kalendern.',
  ] },
  { id: '2026-12-30', title: 'Kort och lösenord', items: [
    'Du kan välja nästa kort innan det förra har landat, i samma hög eller i en annan.',
    'Ljusreflexen när ett kort landar är ännu svagare.',
    'Byt lösenord frågar också efter ditt nuvarande lösenord.',
    'Förbättringar i administrationen.',
  ] },
  { id: '2026-12-27', title: 'Rättningar', items: [
    'En godkänd bokning visas inte längre en dag för länge.',
    'Ändrar två personer samma maskin samtidigt får du veta det, i stället för att något skrivs över.',
    'Rutor där du har skrivit något frågar innan de stängs.',
    'Datum kontrolleras bättre, och årtalet visas när det inte är i år.',
    'Krysset på små kort går att träffa, och sidan fortsätter rulla när du drar ett tillbehör till kanten.',
    'Förbättringar i administrationen.',
  ] },
  { id: '2026-12-26-2', title: 'Välj storlek på korten', items: [
    'Till höger om Service finns tre knappar: vanliga kort, kompakta kort och små kort.',
    'De två mindre visar bara nummer, status och bild, så att fler maskiner syns på en gång. På telefonen ligger de två i bredd.',
    'Valet kommer ihåg till nästa gång på samma telefon eller dator.',
  ] },
  { id: '2026-12-26', title: 'Korten', items: [
    'Kortet du väljer dras ut åt vänster, i samma storlek som när du pekar på det.',
    'Korten bakom flyttar sig nu en gång, utan att hoppa tillbaka efter bytet.',
    'Tillbehörskorten är lika stora som maskinkorten.',
    'Ljusreflexen när ett kort landar är mycket svagare.',
  ] },
  { id: '2026-12-25-4', title: 'Kort bakom kortet', items: [
    'Ett kort bakom glider nu ut åt vänster när du pekar på det, med bild och allt.',
  ] },
  { id: '2026-12-25-3', title: 'Assistenten felsöker och kommer ihåg', items: [
    'Beskriv ett fel, så går assistenten igenom det med dig: en kontroll i taget, med svar att trycka på.',
    'Tryck Det löste felet och skriv vad som hjälpte. Det sparas i serviceloggen, och assistenten tipsar om det nästa gång.',
    'Svaren kontrolleras: sidor, artikelnummer och värden som inte finns i underlaget stryks under.',
    'Fråga om den: ny knapp på maskiner, delar och manualsidor.',
    'När du talar in en fråga skrivs modeller och artikelnummer rätt, och osäkra ord kan du byta med ett tryck.',
  ] },
  { id: '2026-12-25-2', title: 'Smartare assistent', items: [
    'Assistenten gör en plan när frågan har flera delar och visar varje steg medan den arbetar.',
    'Skicka en bild på en skylt, en del eller ett fel, så läser den av bilden och söker vidare.',
    'Den säger på vilken hylla en del ligger, hur många som finns och om den redan är beställd.',
    'Den räknar åt dig: enheter, datum, bruk och borrhål.',
    'Du kan be den lägga delar i korgen eller markera att en del har kommit.',
    'Bokningar visas nu med rätt startdag i assistentens svar.',
  ] },
  { id: '2026-12-25', title: 'Korten', items: [
    'Kortet du väljer läggs överst, och de som låg framför det flyttar ett steg bakåt.',
    'Korten rör sig i en enda mjuk rörelse, utan att namnet blinkar eller hoppar.',
  ] },
  { id: '2026-12-24', title: 'Rättningar', items: [
    'Assistenten visar nu svaret även när det kommer från en manual.',
    'En bokning som har avslutats går att läsa men inte att ändra av misstag.',
    'När en ändring inte går får du nu veta varför.',
    'På telefon glider sidan inte längre i sidled när du byter kort.',
    'Länken för att avsluta mejlutskick fungerar även i äldre mejl.',
    'Förbättringar i administrationen.',
  ] },
  { id: '2026-12-23-92', title: 'Nytt reglage vid inloggningen', items: [
    'Efter några fel lösenord drar du knappen till en grön ruta och släpper.',
    'Den snurrande ringen bakom loggan på startskärmen syns svagare.',
  ] },
  { id: '2026-12-23-91', title: 'Rättningar', items: [
    'MR-6 PN har fått borrhammaren MA 100 S 3R, som sitter fast på den.',
    'Assistenten läser bara manualerna som hör till det du frågar om.',
    'Länkarna till webbplatsen för MR C 30, IC 650-712 och IC 311 fungerar igen.',
    '"Boka" på kortet öppnar en uthyrning.',
    'När något inte går får du nu veta varför.',
    'Förbättringar i administrationen.',
  ] },
  { id: '2026-12-23-9', title: 'Ny startskärm', items: [
    'Medan appen laddar löper ett ljus runt loggan och bakgrunden rör sig svagt.',
    'Förbättringar i administrationen.',
  ] },
  { id: '2026-12-23-8', title: 'Telefon och utloggning', items: [
    'Knapparna under korten syns nu även på telefon och surfplatta.',
    'När du loggar ut startar appen om, så att nästa person inte ser något av ditt.',
  ] },
  { id: '2026-12-23-7', title: 'Boka direkt från kortet', items: [
    'Boka under ett kort öppnar bokningen direkt och står längst till vänster.',
    'Knapparna för tillbehör heter nu + Tillbehör och − Tillbehör.',
  ] },
  { id: '2026-12-23-6', title: 'Förbättringar i administrationen.', items: ['Förbättringar i administrationen.'] },
  { id: '2026-12-23-5', title: 'Nya knappar under korten', items: [
    'Knapparna som kommer fram under ett kort ser ut som appens andra knappar: Tillbehör, Ta loss, Boka och en orange Besikta.',
    'Ett kort som går tillbaka i högen blir en flik utan att hoppa till.',
  ] },
  { id: '2026-12-23-4', title: 'Snyggare maskinkort', items: [
    'Valen under ett kort kommer fram när du pekar på det, och kortet lyfter lite.',
    'Ringen runt ett kopplat tillbehör har samma färg som dess kort, och bilden sitter mitt i ringen.',
    'Ny bild på TE1000. Maskinbilderna på korten är kvadratiska.',
    'Bytet mellan korten i en hög går utan att bild och text försvinner på vägen.',
    'Vid uthyrning står helgdagarna (Obs) bredvid dagräkningen, ovanför datumen.',
  ] },
  { id: '2026-12-23-3', title: 'Tydligare förstasida och tillbehör för sig', items: [
    'Allt som väntar står i en lista, Att göra. Sök och filter ligger direkt ovanför maskinerna.',
    'Sökrutan högst upp hittar maskiner och tillbehör på nummer, modell och tillverkare, och sedan delar.',
    'Lediga tillbehör är egna kort under maskinerna. Valen under ett kort öppnas med knappen Val.',
    'TE1000 sitter fast på HEMH och hyrs ut ihop med den.',
    'Mer fakta om MR C 30 och ST-5. Knappen Koppla utrustning på maskinens sida ser rätt ut igen.',
    'Utseende ligger i kontomenyn.',
    'Förbättringar i administrationen.',
  ] },
  { id: '2026-12-23-2', title: 'Rotator och borrhammare till MR C 30', items: [
    'Två nya tillbehör till MARINI MR C 30: rotator ID 800 och borrhammare MA 500/2 ID.',
    'När man hyr MR C 30 väljer man rotator, borrhammare, båda eller egen. Tar man båda sitter en monterad och den andra följer med.',
    'Flödesmätaren går inte längre att koppla till ST-5.',
  ] },
  { id: '2026-12-23', title: 'Maskinerna visas nu som kort', items: [
    'Första sidan visar maskinerna som kort. Vill du ha rutorna igen väljer du Rutor under Utseende, Maskinlistan.',
    'Tillbehören ligger bakom maskinens kort och syns som runda märken på bilden. Tryck på ett märke så dras det kortet ur leken.',
    'Dra ett tillbehör till en annan maskin för att flytta det, eller tryck på × för att koppla loss. Ett ledigt tillbehör kan du trycka på.',
    'Inget skickas förrän du har tryckt Granska och bekräfta längst ner.',
  ] },
  { id: '2026-12-21', title: 'Maskinparken för externa användare', items: [
    'Nytt: konton för användare och partner. De ser bara om maskinerna är lediga, uthyrda eller reserverade, och kan begära offert eller boka. Förfrågningarna finns under Förfrågningar, där stegen bockas av: godkänd, kontroll klar, skickad, uthyrd, återlämnad, kontroll och tillbaka i parken.',
    'Efter en uthyrning är maskinen reserverad för kontroll i några arbetsdagar (vanligtvis tre) tills kontrollen är klar. Tiden kan kortas eller förlängas per maskin.',
    'Den som vill kan bevaka en maskin och får besked en gång när den blir ledig. Efter godkänd bokning finns manualerna så länge bokningen pågår.',
    'Ny maskin: MARINI MR-6 PN, med bilder att bläddra bland, broschyr och ritningar. Häny-flödesmätaren har fått ett foto.',
    'Nytt: Utseende i kontomenyn. Åtta stilar, tre nivåer av täthet och sex sätt att visa maskinlistan, med en knapp för att gå tillbaka.',
    'Lättare att använda: den viktigaste knappen står först och större, övriga knappar är ordnade i en rad av lika stora rutor, och knapparna i rutor och formulär ligger alltid kvar i bild.',
    'Före utlämning: en punkt först i listan för varje sak som sitter på maskinen, till exempel "Koppla DPV-H-1 till IC311-1".',
    'En maskin kan bara ha en av varje sorts utrustning: sitter det redan en där får du besked, och inget byts av sig självt. DPV-H går inte längre att koppla till ST-5.',
    'Kopplas något loss stryks punkten i en pågående lista Före utlämning (eller så tillkommer "Koppla loss" om den redan var gjord).',
    'Förbättringar i administrationen.',
  ] },
  { id: '2026-12-20', title: 'HEMH1000-20 och snabbare appen', items: [
    'Nytt i listan: TEI HEMH1000-20, borrmasten för grävmaskin, med bild och tekniska data.',
    'Manualerna öppnas snabbare: de har en lätt version som standard, och originalet i full kvalitet (HQ) finns under "Fler val".',
    'Manualen kan delas i två vyer med samma dokument på olika sidor, eller visa två sidor bredvid varandra. Helskärm finns som knapp i verktygsfältet.',
    'Maskinerna visar tillverkare (Häny, TEI, Marini, AHLM), och texten "Utrustad med" / "Sitter på" är lugnare tills du pekar på kortet.',
    'Nya manualer: DPV-H har nu den senaste versionen (V8.04, svenska och engelska), och HEMH1000-20 har sin instruktionsbok (HEM1000-H90) samt en snabbguide för fjärrkontrollen G2B. Assistenten kan söka i alla tre, även i inskannade sidor (OCR).',
    'Utrustningens manualer följer paret: kopplar du DPV-H, flödesmätaren eller ST-5 VC till en maskin dyker "Manual - DPV-H" (o.s.v.) upp bredvid maskinens egen manual, och försvinner när du kopplar loss. Marini- och HEMH-maskiner tar ingen kopplad utrustning (ingen plusknapp); dataloggern och flödesmätaren passar Häny och AHLM, vågcellen bara ST-5 OV.',
    'Rättat: att koppla en tredje sak till en maskin (och att koppla loss) visas nu direkt, och utrustningens små bilder är lika stora. Tryck på en liten bild för att öppna dess sida - och tvärtom.',
    'Appen går snabbare: bilderna i listorna är mindre, manualer som du har öppnat sparas på enheten och öppnas direkt nästa gång, och en maskin börjar hämtas redan när du håller fingret på den.',
  ] },
  { id: '2026-12-19', title: 'Fler saker på samma maskin och finare bilder', items: [
    'Du kan koppla flera saker till en maskin i samma veva: välj flera i listan och tryck Koppla.',
    'Plusknappen för utrustning sitter nu under maskinens namn och beskrivning.',
    'ST-5 VC Vågcell går bara att koppla till ST-5-maskiner.',
    'Maskinkorten är rättade när en maskin har utrustning, och ST-5 visas hel med nya bilder från 3D-modellen.',
    'Knappen på utrustningens sida heter nu "Hyr ut med …".',
    'Skärpt säkerhet: utloggning rensar det som sparats på enheten, och utskick kräver rätt behörighet.',
  ] },
  { id: '2026-12-18', title: 'Utrustning, meddelanden och en klokare assistent', items: [
    'Utrustning (dataloggare, flödesmätare och vågcell) visas under maskinerna och kan kopplas till en maskin med plusknappen vid maskinens bild. Sitter utrustningen redan på en annan maskin får du veta vilken och kan flytta den.',
    'Du kan hyra en maskin direkt från utrustningens sida: "Passar bra med" visar maskinerna den hör ihop med.',
    'Nytt i listan: ST-5 VC Vågcell.',
    'Meddelanden: gruppchattar, bilder (sparas i cirka 3 månader), emojis och reaktioner, och avsändarens namn syns.',
    'Assistenten tänker först: den tolkar frågan, väljer var svaret finns och visar under "Så tänkte jag" hur den kom fram till det.',
    'Maskinkorten visar bilder på modellerna. ST-5, flödesmätaren och vågcellen visas med bilder från 3D-modellen i appens tema.',
    'Bilder i katalogen anpassas till skärmen och går att zooma och flytta.',
    'Villkor och personuppgifter finns som egen sida. Daglig säkerhetskopia har införts.',
    'Förbättringar i administrationen.',
  ] },
];

export const APP_VERSION = CHANGELOG[0].id;

/** the entries a person has not seen: everything newer than `lastSeen` (an id), or only the newest when nothing is known; at most `max` */
export function unseen(lastSeen, log = CHANGELOG, max = 4) {
  const at = log.findIndex((e) => e.id === lastSeen);
  const list = !lastSeen || at < 0 ? log.slice(0, 1) : log.slice(0, at);
  return list.slice(0, max);
}
