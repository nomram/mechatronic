// "Visa sidan som": an administrator looks at the app the way a mechanic, a customer or a partner gets it. It changes what is DRAWN in one tab and
// nothing else: the sign-in is still the administrator's own, and the database rules are not involved. It can only ever take rights away on the screen -
// for anyone who is not an active administrator every function here hands back exactly what it was given.
export const VIEWS = {
  mechanic: { label: 'Mekaniker', role: 'mechanic', partner: false },
  user: { label: 'Kund', role: 'user', partner: false },
  partner: { label: 'Partner', role: 'user', partner: true },
};
export const PREVIEW_TEXT = 'Det här är en förhandsvisning: inget skickas eller sparas.';

export const canPreview = (user) => !!user && user.active === true && user.role === 'admin';
export const validView = (user, as) => (canPreview(user) && Object.hasOwn(VIEWS, as) ? as : '');

/** The person as the pages should see them. */
export function viewedUser(user, as) {
  const v = validView(user, as);
  return v ? { ...user, role: VIEWS[v].role, partner: VIEWS[v].partner } : user;
}

const refuse = async () => { throw Object.assign(new Error(PREVIEW_TEXT), { code: 'forbidden' }); };

/** The customer side during a preview: the three things that show the park are the real ones (they hold only what a customer may see); the
 *  administrator has no bookings or notices of a customer's kind; everything that would send or save something is refused. */
function customerPreview(api, user, partner) {
  return {
    park: () => api.customer.park(),
    machine: (number) => api.customer.machine(number),
    calendar: (from, to) => api.customer.calendar(from, to),
    myRequests: async () => [],
    notices: async () => [],
    markNoticesRead: async () => {},
    info: async () => ({ email: user.email, name: user.display_name || '', partner, phone: '', company: '', email_optin: true, sms_optin: false }),
    request: refuse, cancelRequest: refuse, watch: refuse, unwatch: refuse, saveInfo: refuse, deleteAccount: refuse, dismissNotice: refuse,
  };
}

/** The backend as the pages should see it during a preview. */
export function viewedApi(api, user, as) {
  const v = validView(user, as);
  if (!v) return api;
  const { role, partner } = VIEWS[v];
  const over = {
    // whoever asks "who am I now?" (the assistant before it does something) gets the lowered role too
    auth: { value: Object.create(api.auth, { verify: { value: async () => { const f = await api.auth.verify(); return f ? { ...f, role } : f; } } }) },
  };
  if (role === 'user') {
    over.customer = { value: customerPreview(api, user, partner) };
    over.assistant = { value: Object.create(api.assistant, { customerQuota: { value: async () => null }, customerChat: { value: refuse } }) };
  }
  return Object.create(api, over);
}
