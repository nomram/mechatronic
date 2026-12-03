// Clickjacking guard: if this page is loaded inside another site's frame, break out of it (a <meta> CSP cannot set frame-ancestors).
try { if (window.top !== window.self) window.top.location = window.self.location; } catch (e) { document.documentElement.textContent = ''; }
