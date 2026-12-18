// The light / dark switch in the top bar: a day/night pill. Light: a sun on a sky with clouds. Dark: a moon with craters and trailing rings on a starry night.
// Pressing it slides the knob across with a little overshoot, the clouds sink away, the sun turns into the moon and the stars twinkle in. It sets light or dark explicitly (what you see is what you get); "Följ systemet" is in the account menu.
// Only the markup and the small wiring live here; the look is in css/app.css (.theme-toggle).
import { isDark, setTheme } from './theme.js';

export const themeToggleHtml = () => {
  const dark = isDark();
  return `<button type="button" class="theme-toggle" role="switch" aria-checked="${dark}" data-act="theme" aria-label="Mörkt läge" title="${dark ? 'Byt till ljust läge' : 'Byt till mörkt läge'}">`
    + '<span class="tt-track" aria-hidden="true"><i class="tt-star big s1"></i><i class="tt-star big s2"></i><i class="tt-star dot s3"></i><i class="tt-star dot s4"></i><i class="tt-star dot s5"></i><i class="tt-cloud c1"></i><i class="tt-cloud c2"></i><span class="tt-knob"><i class="tt-cr a"></i><i class="tt-cr b"></i><i class="tt-cr c"></i></span></span></button>';
};

/** one press: the other appearance, and the whole page fades its colours (not jumps) */
export function flipTheme() {
  const root = document.documentElement;
  root.classList.add('theme-fade'); setTimeout(() => root.classList.remove('theme-fade'), 500);
  setTheme(isDark() ? 'light' : 'dark');
}

export function syncThemeToggle() {
  const dark = isDark();
  document.querySelectorAll('.theme-toggle').forEach((b) => { b.setAttribute('aria-checked', String(dark)); b.title = dark ? 'Byt till ljust läge' : 'Byt till mörkt läge'; });
}
window.addEventListener('mp:theme', syncThemeToggle);
