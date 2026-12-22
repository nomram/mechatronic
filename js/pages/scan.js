// Skanna: opens the camera and reads a machine's QR code (BarcodeDetector where the browser has it, jsQR otherwise).
// Staff can also just use the phone's own camera app - the QR holds an ordinary link - this page is for scanning from inside the app.
import { html, delegate, $, formField } from '../util.js';
import { icon, toast } from '../ui.js';
import { looseMachineNumber } from '../../modules/machine-number.js';
import * as logger from '../logger.js';

/** A scanned text -> a machine number, from either our link (#/m/IC325-1) or the bare number. */
export function numberFromScan(text) {
  const t = String(text || '').trim();
  const m = /#\/m\/([^/?#\s]+)/.exec(t);
  let cand = m ? m[1] : t; try { cand = decodeURIComponent(cand); } catch { /* typed text with a % in it */ }
  return looseMachineNumber(cand);
}

/** A scanned customer label (#/q/<token>) -> the token */
export function tokenFromScan(text) {
  const m = /#\/q\/([0-9a-f]{24})(?![0-9a-f])/.exec(String(text || ''));
  return m ? m[1] : '';
}

export async function render(ctx) {
  return {
    title: 'Skanna',
    html: html`<div class="stack" style="max-width:560px;margin:0 auto"><h1>Skanna QR-kod</h1>
      <div class="card" style="padding:0;overflow:hidden;position:relative;background:#000;min-height:260px"><video id="v" playsinline muted style="width:100%;display:block"></video>
        <div id="vmsg" class="muted" style="position:absolute;inset:0;display:grid;place-items:center;color:#fff;text-align:center;padding:16px">Kameran är avstängd</div></div>
      <div class="row wrap scan-actions"><button class="btn primary big" data-act="start">${icon('camera', 20)} Starta kameran</button><button class="btn text" data-act="stop">Stäng av</button></div>
      <form id="mf" class="row" autocomplete="off"><label class="field grow"><span>...eller skriv maskinnumret</span><input type="text" name="n" placeholder="IC325-1" autocapitalize="characters"></label><button class="btn primary" type="submit" style="align-self:end">Öppna</button></form></div>`,
    mount(root) {
      const video = $('#v', root); const msg = $('#vmsg', root);
      let stream = null; let raf = 0; let detector = null; let canvas = null; let found = false;
      const stop = () => { cancelAnimationFrame(raf); if (stream) stream.getTracks().forEach((t) => t.stop()); stream = null; video.srcObject = null; msg.style.display = 'grid'; msg.textContent = 'Kameran är avstängd'; };
      const hit = (text) => {
        if (found) return false;
        const token = tokenFromScan(text);
        if (token) { found = true; stop(); logger.info('QR-kod skannad'); ctx.go(`#/q/${token}`); return true; }      // the route sends staff on to the machine
        const n = numberFromScan(text); if (!n) return false;
        found = true; stop(); logger.info('QR-kod skannad:', n); ctx.go(`#/m/${encodeURIComponent(n)}`); return true;
      };
      const tick = async () => {
        if (!stream || found) return;
        try {
          if (video.readyState >= 2) {
            if (detector) { const r = await detector.detect(video); if (r[0] && hit(r[0].rawValue)) return; }
            else if (window.jsQR) {
              canvas = canvas || document.createElement('canvas');
              const w = video.videoWidth; const h = video.videoHeight; if (w && h) {
                canvas.width = w; canvas.height = h; const g = canvas.getContext('2d', { willReadFrequently: true }); g.drawImage(video, 0, 0, w, h);
                const img = g.getImageData(0, 0, w, h); const c = window.jsQR(img.data, w, h, { inversionAttempts: 'dontInvert' }); if (c && hit(c.data)) return;
              }
            }
          }
        } catch { /* a bad frame: try the next one */ }
        raf = requestAnimationFrame(tick);
      };
      delegate(root, {
        start: async () => {
          if (stream) return;
          if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return toast('Kameran stöds inte här (kräver https).', { error: true });
          try {
            stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
            video.srcObject = stream; await video.play(); msg.style.display = 'none'; found = false;
            if ('BarcodeDetector' in window) { try { detector = new window.BarcodeDetector({ formats: ['qr_code'] }); } catch { detector = null; } }
            raf = requestAnimationFrame(tick);
          } catch (e) { logger.warn('Kameran kunde inte startas:', e && e.name); toast('Kameran kunde inte startas. Tillåt kameraåtkomst eller skriv numret.', { error: true }); }
        },
        stop,
      });
      $('#mf', root).addEventListener('submit', (e) => { e.preventDefault(); const n = numberFromScan(formField(e.target).n); if (n) { stop(); ctx.go(`#/m/${encodeURIComponent(n)}`); } else toast('Ogiltigt maskinnummer.', { error: true }); });
      const leave = () => { stop(); window.removeEventListener('hashchange', leave); };
      window.addEventListener('hashchange', leave);
    },
  };
}
