// Villkor och personuppgifter (GDPR): a short plain-Swedish page. Reached from the footer, the login page, the user menu and Meddelanden.
// The contact address is never written in one piece in the HTML or in this file: the page shows "johnny [snabel-a] betongakuten [punkt] se" and, once it is
// on screen, JavaScript puts the real address together from its parts and turns that text into a working mailto link. A program that only reads the
// source (the usual address harvester) finds no address; a person with a browser gets a normal link; a screen reader reads either form.
import { html } from '../util.js';
import { IMAGE_KEEP_DAYS } from '../../modules/messages-view.js';

const PARTS = ['johnny', 'betongakuten', 'se'];
/** the address, put together only when it is needed */
export const contactAddress = () => `${PARTS[0]}${String.fromCharCode(64)}${PARTS[1]}${String.fromCharCode(46)}${PARTS[2]}`;
/** the spelled-out form that is safe to have in the page source */
export const contactSpelled = () => `${PARTS[0]} [snabel-a] ${PARTS[1]} [punkt] ${PARTS[2]}`;

export async function render(ctx) {
  return {
    title: 'Villkor och personuppgifter',
    html: html`<article class="terms">
      <p><a href="${ctx.isStaff ? '#/' : '#/login'}">&larr; Tillbaka</a></p>
      <h1>Villkor och personuppgifter</h1>
      <p class="muted">Kort och på vanlig svenska. Det här gäller för Maskinpark, Betongåkutens verktyg för service, besiktning, bokning och meddelanden.</p>

      <h2>Vad vi sparar</h2>
      <ul>
        <li><b>Kontaktuppgifter</b>: namn, e-postadress och (om du vill) mobilnummer. De används i huvudsak för att du ska kunna logga in och för att vi ska kunna skicka notiser, till exempel när en maskin byter status.</li>
        <li><b>Meddelanden</b>: text i chattar och grupper, vilka du skriver till, vilken maskin det gäller, reaktioner (emojis) och hur långt du har läst.</li>
        <li><b>Bilder</b> som du skickar i meddelanden. De görs mindre i din webbläsare och sparas i cirka 3 månader (${IMAGE_KEEP_DAYS} dagar). Därefter tas bilden bort automatiskt. Texten i meddelandet finns kvar, och på bilden står det att den är borttagen.</li>
        <li><b>Granskningsloggen</b>: en logg över vem som har gjort vad och när (inloggningar, ändringar, bokningar, att ett meddelande skickats). Den är gjord så att den inte går att ändra i efterhand. Där står aldrig meddelandenas text, bilder eller lösenord.</li>
        <li><b>Maskindata</b> som du lägger in: bokningar, service, besiktningar och anteckningar.</li>
        <li>Om du prenumererar på statusmejl sparas din e-postadress för det.</li>
      </ul>

      <h2>Varför</h2>
      <p>För att verksamheten ska fungera: logga in, boka och serva maskiner, nå rätt person och skicka notiser. Uppgifterna används inte till reklam och säljs inte. Appen använder webbläsarens lokala lagring för inloggning och inställningar, inte för spårning.</p>

      <h2>Vem kan se vad</h2>
      <ul>
        <li>En privat chatt kan läsas av de två som skriver i den. En gruppchatt kan läsas av gruppens medlemmar. Meddelanden "till alla" kan alla i teamet läsa.</li>
        <li><b>Administratörer kan läsa alla chattar</b>, även dem de inte är med i, via valet "Visa alla chattar". Det är bara för läsning. <b>Varje sådan läsning sparas i granskningsloggen</b> (vem, när och hur många meddelanden, aldrig själva texten), och att öppna en bild i någon annans chatt loggas varje gång.</li>
        <li>Administratörer ser också användarlistan med namn, e-postadresser och mobilnummer.</li>
        <li>Uppgifterna lagras hos våra tekniska leverantörer för databas, webbhotell och krypterad säkerhetskopia.</li>
      </ul>

      <h2>Hur länge</h2>
      <p>Bilder i meddelanden: cirka 3 månader. Meddelandetexter, kontaktuppgifter och maskindata: så länge du har ett konto eller tills du ber oss ta bort dem. Granskningsloggen sparas längre, eftersom den ska gå att lita på. Den innehåller inga meddelandetexter. Säkerhetskopior tas varje natt.</p>

      <h2>Dina rättigheter (GDPR)</h2>
      <p>Du har rätt att få veta vad vi har om dig, få fel rättade, få uppgifter raderade, invända mot hur de används och få ut dem. Du kan också klaga hos Integritetsskyddsmyndigheten (IMY).</p>
      <p>Frågor om personuppgifter och GDPR går till: <span id="mailbox" data-mail><span>${contactSpelled()}</span></span></p>
      <p class="muted small">Senast uppdaterad 2026-12-18. Texten är en kortfattad sammanfattning och ändras om appen eller reglerna ändras.</p>
    </article>`,
    mount(root) {
      // the real address exists only from here on, and only in the page the visitor sees
      const box = root.querySelector('[data-mail]'); if (!box) return;
      const addr = contactAddress();
      const a = document.createElement('a');
      a.href = `mailto:${addr}?subject=${encodeURIComponent('Personuppgifter i Maskinpark')}`;
      a.textContent = addr;
      box.replaceChildren(a);
    },
  };
}
