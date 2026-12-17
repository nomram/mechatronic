// A link from Supabase's own mail (an invitation sent from the dashboard, a magic link) ends on the START page with the one-time session in the
// address: index.html#access_token=...&type=invite   (or #error=access_denied&error_code=otp_expired when the link is old or already used).
// The app's own routes all look like #/something, so such an address would show "Sidan finns inte". It is sent on to reset.html, which turns the
// session into "choose your password" (or says why the link does not work). Runs before anything else; no module, no network.
(function () {
  var h = location.hash || '';
  if (h.length < 2 || h.charAt(1) === '/') return;                       // normal app routes
  if (/(^#|&)(access_token|error_code|error)=/.test(h)) location.replace('reset.html' + h);
})();
