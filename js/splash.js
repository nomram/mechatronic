// The faint moving background of the loading screen: a maze of short diagonals laid out in rings that drift slowly outwards and turn, so it is
// plain that something is happening. Our own drawing on a 2D canvas; the idea of "10 PRINT" in polar coordinates is from Alexander Korotaev's
// pen (codepen.io/lekzd/pen/ByzLOxx). A classic script, so it runs before the app has loaded. It stops by itself when the screen is taken away,
// and draws one still picture for people who have asked for less motion.
(function () {
  'use strict';
  var CELLS = 36;                                   // diagonals around one turn
  var GROW = 1 + (2 * Math.PI) / CELLS;             // each ring this much further out than the one inside it, so that the cells stay square
  var INNER = 40;                                   // nothing closer to the middle than this: the mark is there
  var FRAME = 1000 / 24;                            // twenty-four pictures a second is plenty for something this slow

  function leansRight(ring, cell) { var h = Math.imul((ring * 73856093) ^ (cell * 19349663), 0x5bd1e995); return (h >>> 15) & 1; }

  window.__mpSplash = function (splash) {
    if (!splash || splash.querySelector('canvas')) return;
    var canvas = document.createElement('canvas');
    var pen = canvas.getContext && canvas.getContext('2d');
    if (!pen) return;                               // no canvas: the screen is as it was
    canvas.className = 'boot-bg'; canvas.setAttribute('aria-hidden', 'true');
    splash.insertBefore(canvas, splash.firstChild);

    var still = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    var started = 0, drawn = -FRAME;

    function draw(seconds) {
      var w = canvas.clientWidth, h = canvas.clientHeight;
      if (!w || !h) return;
      var scale = Math.min(window.devicePixelRatio || 1, 1);         // at this faintness sharper is not seen, only paid for
      if (canvas.width !== Math.round(w * scale) || canvas.height !== Math.round(h * scale)) { canvas.width = Math.round(w * scale); canvas.height = Math.round(h * scale); }
      pen.setTransform(scale, 0, 0, scale, 0, 0);
      pen.clearRect(0, 0, w, h);
      pen.strokeStyle = getComputedStyle(canvas).color;           // the theme's blue (see .boot-bg), followed if the theme changes meanwhile
      pen.lineCap = 'round';
      var reach = Math.sqrt(w * w + h * h) / 2;
      var flow = seconds * 0.35, turn = seconds * 0.05, step = (2 * Math.PI) / CELLS;
      var whole = Math.floor(flow), part = flow - whole;
      for (var k = 0; ; k++) {
        var near = INNER * Math.pow(GROW, k + part - 1), far = near * GROW;
        if (near > reach) break;
        var ring = k - whole;                                     // the ring's own number, which it keeps while it travels outwards
        pen.globalAlpha = Math.min(1, Math.max(0, (k + part - 1) / 4));      // rings appear gently in the middle
        pen.lineWidth = (far - near) * 0.15;
        pen.beginPath();
        for (var c = 0; c < CELLS; c++) {
          var a = c * step + turn, b = a + step, from = leansRight(ring, c) ? a : b, to = from === a ? b : a;
          pen.moveTo(w / 2 + near * Math.cos(from), h / 2 + near * Math.sin(from));
          pen.lineTo(w / 2 + far * Math.cos(to), h / 2 + far * Math.sin(to));
        }
        pen.stroke();
      }
    }

    function tick(now) {
      if (!canvas.isConnected) return;              // the app has taken the screen's place
      if (!started) started = now;
      if (now - drawn >= FRAME - 1) { drawn = now; draw((now - started) / 1000); }
      window.requestAnimationFrame(tick);
    }

    if (still) window.requestAnimationFrame(function () { if (canvas.isConnected) draw(0); });
    else window.requestAnimationFrame(tick);
  };

  window.__mpSplash(document.querySelector('.boot-splash'));
}());
