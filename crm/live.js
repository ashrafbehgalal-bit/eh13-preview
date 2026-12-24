// The CRM's live mode: the panel talking to the server's staff API (docs/api/openapi.yaml, /staff/*) instead of its demo
// data. One switch decides the source, the API base:
//   - empty (the default): crm.js works as it always has, on its accounts and demo data. This file then does nothing.
//   - production: <body data-api="/api/v1"> (same origin as the panel, so no CORS and the session cookie just works).
//   - a developer's machine: open the page as http://localhost:4176/?api=local (only on the host "localhost", never
//     127.0.0.1: the cookie is SameSite=Strict and the two names are different sites). ?api=off goes back to demo.
// The server is the authority: it signs the account in, says what its role may see and do (GET /staff/me), checks
// every route again, and says "not signed in" with a 401 (then the panel returns to the sign-in). The panel only hides
// what the role cannot use. The password is sent once and never kept; the CSRF token lives in memory only.
// Every call has a loading, a failure and a retry state, in the panel's own words.
window.EH13_LIVE = (() => {
  const LOCAL = 'http://localhost:8010/api/v1';
  const KEY = 'eh13-crm-api';

  const resolveBase = () => {
    // A packaged panel always uses the venue's own API. Preview switches belong to the demo only.
    const attr = String(document.body?.dataset.api || '').trim().replace(/\/+$/, '');
    if (/^\/[A-Za-z0-9][A-Za-z0-9/_-]*$/.test(attr)) return attr;
    const q = new URLSearchParams(location.search).get('api');
    const local = location.hostname === 'localhost';
    if (q === 'off') { try { sessionStorage.removeItem(KEY); } catch { /* fine */ } return ''; }
    if (local) {
      try {
        if (q === 'local') sessionStorage.setItem(KEY, LOCAL);
        if (sessionStorage.getItem(KEY) === LOCAL) return LOCAL;
      } catch { if (q === 'local') return LOCAL; }
    }
    return '';
  };
  const base = resolveBase();
  if (!base) return { base: '' };

  const origin = /^https?:\/\//.test(base) ? new URL(base).origin : '';

  // ----------------------------------------------------------------------------------------------------------------
  // The words, in the panel's voice
  // ----------------------------------------------------------------------------------------------------------------
  const WORDS = {
    loading: 'ثواني… بنجيب البيانات.',
    network: 'مش قادرين نوصل للسيرفر. اتأكد من النت وجرّب تاني.',
    server: 'السيرفر عنده مشكلة دلوقتي. جرّب تاني كمان شوية.',
    retry: 'جرّب تاني',
    expired: 'الجلسة خلصت. ادخل تاني.',
    busy: 'ثواني…',
  };

  class ApiError extends Error {
    constructor(status, code, message, extra = {}) {
      super(message);
      this.status = status;
      this.code = code;
      this.field = extra.field || '';
      this.amount = extra.amount || 0;
      this.retryAfter = extra.retryAfter || 0;
    }
  }

  const uuid = () => {
    if (crypto.randomUUID) return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16));
    return [...b].map((x, i) => (i === 4 || i === 6 || i === 8 || i === 10 ? '-' : '') + x.toString(16).padStart(2, '0')).join('');
  };
  // One Idempotency-Key per distinct request, so a retry of the same thing is the same thing to the server, and a
  // changed form is a new one.
  const keyed = () => {
    let last = '';
    let key = '';
    return (payload) => {
      const s = JSON.stringify(payload);
      if (s !== last) { last = s; key = uuid(); }
      return key;
    };
  };

  // ----------------------------------------------------------------------------------------------------------------
  // The client
  // ----------------------------------------------------------------------------------------------------------------
  let csrf = '';
  let onExpired = () => {};
  // The server wants a new password, or the second factor, before anything else (403 on every other route).
  let onNeeded = () => {};
  const setCsrf = (t) => { if (t) csrf = t; };

  async function send(method, url, { body, idem, signal, auth = true, creds = true, referrerPolicy } = {}) {
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (method !== 'GET' && csrf) headers['X-CSRF-Token'] = csrf;
    if (idem) headers['Idempotency-Key'] = idem;
    let res;
    try {
      res = await fetch(url, { method, headers, credentials: creds ? 'include' : 'omit', cache: 'no-store', signal, referrerPolicy, body: body !== undefined ? JSON.stringify(body) : undefined });
    } catch (e) {
      if (e && e.name === 'AbortError') throw e;
      throw new ApiError(0, 'network', WORDS.network);
    }
    if (res.status === 204) return null;
    const data = await res.json().catch(() => null);
    if (res.ok) return data;
    const err = data && data.error;
    const wait = Number(res.headers.get('Retry-After')) || 0;
    const e = new ApiError(res.status, (err && err.code) || (res.status >= 500 ? 'server_error' : 'error'), (err && err.message) || (res.status >= 500 ? WORDS.server : 'حصلت مشكلة. جرّب تاني.'), { field: err && err.field, amount: err && err.amount, retryAfter: wait });
    e.body = data;
    throw e;
  }

  async function call(method, path, opts = {}, again = true) {
    try {
      return await send(method, `${base}/staff${path}`, opts);
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      // A page left open past its token: fetch a fresh one and try once more.
      if (e.status === 403 && e.code === 'csrf_failed' && again && method !== 'GET') {
        const me = await send('GET', `${base}/staff/me`, {}).catch(() => null);
        if (me && me.csrfToken) { setCsrf(me.csrfToken); return call(method, path, opts, false); }
      }
      if (e.status === 401 && e.code === 'not_signed_in' && opts.auth !== false) onExpired();
      if (e.status === 403 && ['password_change_needed', 'two_factor_needed'].includes(e.code) && opts.auth !== false) onNeeded();
      throw e;
    }
  }

  // The public catalogue (houses' limits, the price table, the deposit): no cookie, read once.
  let catalogueP = null;
  const catalogue = () => {
    if (!catalogueP) catalogueP = send('GET', `${base}/catalogue`, { creds: false }).catch((e) => { catalogueP = null; throw e; });
    return catalogueP;
  };

  const api = {
    base,
    ApiError,
    WORDS,
    keyed,
    catalogue,
    get: (path, opts) => call('GET', path, opts),
    post: (path, body, opts = {}) => call('POST', path, { ...opts, body: body === undefined ? {} : body }),
    patch: (path, body, opts = {}) => call('PATCH', path, { ...opts, body }),
    put: (path, body, opts = {}) => call('PUT', path, { ...opts, body: body === undefined ? {} : body }),
    del: (path, opts) => call('DELETE', path, opts),
    onExpired: (fn) => { onExpired = fn; },
    onNeeded: (fn) => { onNeeded = fn; },
    // A «me» answer that came back from an act (a new password, the app switched on) carries the session's new token.
    adopt: (me) => setCsrf(me?.csrfToken),
    async signIn(username, password) {
      const r = await call('POST', '/session', { body: { username, password }, auth: false });
      setCsrf(r.csrfToken);
      return r;
    },
    async signInFromDoor() {
      const r = await call('POST', '/session/door', { body: {}, auth: false, referrerPolicy: 'same-origin' });
      setCsrf(r.csrfToken);
      return r;
    },
    async twoFactor(code, trustDevice = false) {
      const r = await call('POST', '/session/two-factor', { body: { code, trustDevice }, auth: false });
      setCsrf(r.csrfToken);
      return r;
    },
    async me() {
      const r = await call('GET', '/me', { auth: false });
      setCsrf(r.csrfToken);
      return r;
    },
    async signOut() {
      await call('DELETE', '/session', { auth: false }).catch((e) => { if (!(e instanceof ApiError) || (e.status !== 401)) throw e; });
      csrf = '';
    },
    // Where a transfer's picture lives: the server gives a signed path from its own root.
    pictureUrl: (path) => (String(path).startsWith('/') ? origin + path : path),
    pictureBlob: async (path, signal) => {
      let res;
      try { res = await fetch(api.pictureUrl(path), { credentials: 'include', cache: 'no-store', signal }); }
      catch (e) { if (e && e.name === 'AbortError') throw e; throw new ApiError(0, 'network', WORDS.network); }
      if (res.status === 401) onExpired();
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new ApiError(res.status, (data && data.error && data.error.code) || 'error', (data && data.error && data.error.message) || 'مقدرناش نفتح الصورة.');
      }
      return res.blob();
    },
  };

  // The panel's menu in this mode: what the server serves today first, then the screens that come later.
  api.nav = [
    { key: 'today', name: 'النهارده', tab: true },
    { key: 'bookings', name: 'الحجوزات', tab: true },
    { key: 'transfers', name: 'التحويلات', tab: true },
    { key: 'customers', name: 'العملاء', tab: true },
    { key: 'inbox', name: 'رسايل واتساب', tab: true },
    { sep: true },
    { key: 'games', name: 'سجل الرحلات', soon: 'قريب' },
    { key: 'shift', name: 'الوردية والخزنة' },
    { key: 'campaigns', name: 'الرسايل والحملات', soon: 'قريب' },
    { key: 'feedback', name: 'الآراء والتقييمات', soon: 'قريب' },
    { key: 'loyalty', name: 'بيت ورا بيت', soon: 'قريب' },
    { key: 'codes', name: 'الكروت والأكواد', soon: 'قريب' },
    { sep: true },
    { key: 'team', name: 'الحسابات والأمان' },
    { key: 'numbers', name: 'لوحة الأرقام', soon: 'قريب' },
  ];

  api.views = (kit) => build(kit, api);
  return api;
})();

// ------------------------------------------------------------------------------------------------------------------
// The screens. `kit` is what crm.js lends: its helpers, its sheet, its toast. Each view returns what crm.js's router
// takes ({ title, sub, html, after }); `after` starts the calls, and every call paints into a region that shows
// "loading", then the data, or the failure with its retry.
// ------------------------------------------------------------------------------------------------------------------
function build(kit, api) {
  const { $, $$, esc, fmt, t12, dateAr, I, toast } = kit;
  const { ApiError, WORDS } = api;
  const HOUSE_SHORT = { tomb: 'المقبرة', case: 'الحالة 404', morgue: 'المشرحة' };
  const houseName = (slug, names) => (names && names[slug]) || HOUSE_SHORT[slug] || slug;
  const piastres = (n) => { const x = (Number(n) || 0) / 100; return `${Number.isInteger(x) ? fmt(x) : x.toLocaleString('en-US', { maximumFractionDigits: 2 })} ج`; };
  const toPiastres = (egp) => Math.round(Number(egp) * 100);
  const cairoFormat = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const cairo = (iso) => {
    const p = Object.fromEntries(cairoFormat.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
    return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
  };
  const clockAt = (iso) => t12(cairo(iso).time);
  const actualDay = (item) => item.startsAt ? cairo(item.startsAt).date : item.businessDate;
  const tripDate = (item) => {
    const date = actualDay(item);
    return dateAr(date) + (date === item.businessDate ? '' : ` (وردية ${dateAr(item.businessDate)})`);
  };
  const shortTripTime = (item) => t12(item.localTime) + (actualDay(item) === item.businessDate ? '' : ` · ${tripDate(item)}`);
  const boardTime = (item) => t12(item.localTime) + (actualDay(item) === item.businessDate ? '' : `<small>بعد نص الليل<br>${dateAr(actualDay(item))}</small>`);
  const addDays = (s, n) => { const [y, m, d] = s.split('-').map(Number); const t = new Date(Date.UTC(y, m - 1, d + n)); return t.toISOString().slice(0, 10); };
  const may = (action) => kit.me()?.actions.includes(action);
  const phoneDigits = (p) => String(p || '').replace(/\D/g, '');
  let houseNames = null;
  let serverToday = '';
  // What waits for a hand, shown beside the menu: the transfers to check and the messages to send.
  // The shift's number is the requests waiting for a yes and the handovers of cash waiting for this account.
  const nums = { bookings: 0, transfers: 0, inbox: 0, shift: 0, requests: 0, handovers: 0 };
  const boss = () => ['owner', 'manager'].includes(kit.me()?.staff?.role);
  let msgMode = 'manual';
  let countsAt = 0;
  let counted = false;
  async function counts() {
    countsAt = Date.now();
    const jobs = [];
    // Bookings whose money waits for someone, whatever their day.
    if (kit.can('money')) jobs.push(api.get('/attention').then((r) => { nums.bookings = r.count; }));
    if (may('check_transfers')) jobs.push(api.get('/transfers').then((r) => { nums.transfers = r.transfers.length; }));
    if (may('send_messages')) jobs.push(api.get('/messages').then((r) => { nums.inbox = r.total; msgMode = r.mode; }));
    // Signing in brought «me» with it, and the board brings both every 15 seconds; on any other screen the alerts'
    // number and the site's pause are asked for again here.
    if (counted && !stopBoard) jobs.push(api.me().then((me) => kit.standing(me)));
    counted = true;
    // What waits for the owner's or the manager's yes in the drawer; the shift screen keeps it up to date as it reads.
    if (boss()) jobs.push(api.get('/shift').then((r) => {
      nums.requests = r.requests.filter((x) => x.status === 'pending').length;
      nums.handovers = (r.handoversWaiting || []).filter((x) => x.mine || x.canAnswerInPlace).length;
      nums.shift = nums.requests + nums.handovers;
    }));
    await Promise.allSettled(jobs);
    kit.renderNav();
  }
  const setCount = (key, n) => { if (nums[key] === n) return; nums[key] = n; nums.shift = nums.requests + nums.handovers; kit.renderNav(); };

  // ---- calls into a region of the page ----------------------------------------------------------------------------
  let epoch = 0;
  let ctl = new AbortController();
  let stopBoard = null;
  const leave = () => {
    epoch += 1;
    ctl.abort();
    ctl = new AbortController();
    if (stopBoard) stopBoard();
    stopBoard = null;
  };
  const loadingHtml = (text = WORDS.loading) => `<div class="live-state" role="status"><span class="live-dot" aria-hidden="true"></span><p>${esc(text)}</p></div>`;
  const failHtml = (text) => `<div class="live-state live-state--bad" role="alert"><span class="live-dot" aria-hidden="true"></span><p>${esc(text)}</p><button class="btn btn--small" type="button" data-retry>${WORDS.retry}</button></div>`;
  let reloadCurrent = null;

  // Fetch, then paint. `soft` runs (after an act, or by the refresh button) keep what is on screen and only say so
  // with a toast when they fail. Returns the function that runs it again. `track: false` for a part of a sheet or of a
  // screen, so the screen's own refresh stays the one that was set.
  function region(el, fetcher, paint, { track = true } = {}) {
    const mine = epoch;
    const signal = ctl.signal;
    const run = async (soft = false) => {
      if (!soft) el.innerHTML = loadingHtml();
      try {
        const data = await fetcher(signal);
        if (mine !== epoch) return;
        paint(data, el);
      } catch (e) {
        if (mine !== epoch || (e && e.name === 'AbortError')) return;
        if (e instanceof ApiError && e.code === 'not_signed_in') return;
        const text = e instanceof ApiError ? e.message : WORDS.server;
        if (soft) { toast(text); return; }
        el.innerHTML = failHtml(text);
        $('[data-retry]', el).addEventListener('click', () => run(false));
      }
    };
    run(false);
    if (track) reloadCurrent = () => run(true);
    return run;
  }
  const refresh = () => (reloadCurrent ? reloadCurrent() : undefined);
  const isCurrentSheet = (body) => kit.sheet.open && body === $('[data-sheet-body]');

  // A sheet whose act calls the server: it keeps its buttons while it waits, says what went wrong inside itself, and
  // the same button tries again.
  function actSheet({ title, body, ok, run, onOpen }) {
    kit.openSheet({
      title,
      body: `${body}<p class="gate__help" data-sheet-msg role="alert"></p>`,
      foot: `<button class="btn" value="ok" data-ok>${ok}</button><button class="btn btn--ghost" value="cancel" formnovalidate>رجوع</button>`,
      onOpen,
      onSubmit: (f) => {
        const sheetBody = $('[data-sheet-body]');
        const go = $('[data-ok]', kit.sheet);
        const msg = $('[data-sheet-msg]', sheetBody);
        if (go.disabled) return false;
        const fields = $$('input:not(:disabled), textarea:not(:disabled), select:not(:disabled)', sheetBody);
        fields.forEach((field) => { field.disabled = true; });
        go.disabled = true;
        go.textContent = WORDS.busy;
        msg.textContent = '';
        Promise.resolve().then(() => run(f)).then(() => {
          if (isCurrentSheet(sheetBody)) kit.sheet.close();
        }).catch((e) => {
          if (!isCurrentSheet(sheetBody) || (e instanceof ApiError && e.code === 'not_signed_in')) return;
          fields.forEach((field) => { field.disabled = false; });
          msg.textContent = e instanceof ApiError ? e.message : WORDS.server;
          go.disabled = false;
          go.textContent = WORDS.retry;
        });
        return false;
      },
    });
  }
  // The sheet's body and foot written after the sheet is open (a call has to finish first).
  const sheetWrite = (body, foot) => { $('[data-sheet-body]').innerHTML = body; if (foot !== undefined) $('[data-sheet-foot]').innerHTML = foot; };

  const statusBadge = (b) => `<span class="badge badge--${esc(b.crmStatus)}">${esc(b.statusLabel)}</span>`;
  const ATTENTION = { duplicate_payment: 'اتدفع مرتين', paid_without_slot: 'اتدفع والميعاد ما بقاش متاح', refund_pending: 'فيه استرداد مستني', amount_mismatch: 'المبلغ اللي اتدفع مش مظبوط', paid_late: 'العربون وصل بعد ما الحجز راح. اختار له ميعاد، أو رجّع العربون من «الوردية والخزنة»', venue_cancelled: 'المكان لغاه والفلوس لسه عندنا. احجز له ميعاد تاني، أو رجّع الفلوس من «الوردية والخزنة»' };
  const CANCELLED_BY = { venue: 'اتلغى من المكان', customer: 'اتلغى من العميل' };
  const cancelledBy = (b) => CANCELLED_BY[b.cancelledBy] || '';
  // A picture of the transfer nobody has answered, on a booking still waiting or cancelled since.
  const pictureWaits = (b) => b.crmStatus === 'awaiting' || (b.crmStatus === 'cancelled' && !!b.transferWaiting);
  const PICTURE_LEFT = 'صورة التحويل لسه في «التحويلات»';
  // Its money is here and its slot is not: it waits for another time, or to be given back.
  const waits = (b) => ['paid_late', 'venue_cancelled'].includes(b.needsAttention) && ['expired', 'cancelled'].includes(b.crmStatus);
  const attention = (b) => (b.needsAttention && b.needsAttention !== 'none' ? ATTENTION[b.needsAttention] || 'محتاج مراجعة' : '');
  const SOURCE = { web: 'الموقع', staff: 'حجز يدوي' };
  // What is owed is the server's sum (b.due), shown for a visit that is still on or was played.
  const due = (b) => (['confirmed', 'arrived', 'completed'].includes(b.crmStatus) ? b.due || 0 : 0);
  // Who reads what is typed here (the server's rules), said under the field.
  const NOTE_READERS = 'بيقراها الأونر والمدير والاستقبال والـ Game Master، والأرقام الطويلة بتتخبّى عن الـ Game Master. العميل ما بيشوفهاش.';
  const PROOF_READERS = 'بتتحفظ في سجل التحويل باسمك. مش بتظهر على شاشات اللوحة، ولا للعميل.';
  const stamp = (iso) => `${dateAr(cairo(iso).date)} ${clockAt(iso)}`;
  const agreed = (b) => (b.agreedPriceReason ? `<p class="note" data-agreed>سعر متفق عليه: ${esc(b.agreedPriceReason)}</p>` : '');
  const who = (b) => {
    if (!b.customer) return `<span class="trip__name">فريق ${b.teamSize}</span>`;
    return kit.sees('customers') ? `<a class="trip__name" href="#/customer/${esc(b.customer.id)}">${esc(b.customer.name)}</a>` : `<span class="trip__name">${esc(b.customer.name)}</span>`;
  };
  const known = new Map();
  const remember = (b) => { if (b && b.id) known.set(b.id, b); return b; };
  const pendingBookings = new Set();
  const CHECK_IN_EARLY = 15 * 60 * 1000;

  // The acts a booking offers its viewer: the buttons follow the server's answer for the role (actions) and the
  // booking's own state; the server checks all of it again.
  function actions(b, serverNow) {
    const out = [];
    const untilStart = Date.parse(b.startsAt) - Date.parse(serverNow);
    const btn = (act, label, ghost = false) => out.push(`<button class="btn btn--small${ghost ? ' btn--ghost' : ''}" type="button" data-do="${act}" data-id="${esc(b.id)}">${label}</button>`);
    if (pictureWaits(b) && may('check_transfers')) btn('transfer', 'راجع التحويل');
    if (b.crmStatus === 'confirmed' && may('check_in') && untilStart <= CHECK_IN_EARLY) btn('check_in', 'وصلوا');
    if (b.crmStatus === 'arrived' && may('complete') && untilStart < 0) btn('complete', 'خلصت الرحلة');
    if (b.crmStatus === 'confirmed' && may('no_show') && untilStart <= 0) btn('no_show', 'ما جوش', true);
    // With part of the deposit given back, it is collected first (the shift's own button below).
    if (waits(b) && may('reschedule')) { if (!b.depositShort) btn('reschedule', 'احجز له ميعاد تاني'); }
    else if (b.crmStatus === 'confirmed' && may('reschedule')) btn('reschedule', 'غيّر الميعاد', true);
    if (['confirmed', 'arrived'].includes(b.crmStatus) && may('team_size')) btn('team_size', 'غيّر العدد', true);
    if (b.transferChangeable && may('check_transfers')) btn('arrived_after', 'الفلوس وصلت بعد كده', true);
    if (b.crmStatus === 'no_show' && may('undo_no_show')) btn('undo_no_show', 'رجّعه متأكد', true);
    if (['held', 'awaiting', 'confirmed'].includes(b.crmStatus) && may('cancel')) btn('cancel', 'الغي الحجز', true);
    for (const module of Object.values(modules)) {
      const extra = module.actions?.(b);
      if (extra) out.push(extra);
    }
    return out.length ? `<div class="trip__acts">${out.join('')}</div>` : '';
  }

  function tripCard(b, serverNow, { dated = false, today = '' } = {}) {
    remember(b);
    const past = !dated && ['completed', 'no_show', 'cancelled', 'expired'].includes(b.crmStatus);
    const late = !!(b.attentionDue && today && b.attentionDue < today);
    const left = due(b);
    const note = attention(b);
    const facts = [
      `<span><b class="num">${b.teamSize}</b> لاعبين</span>`,
      `<span>${SOURCE[b.source] || ''}</span>`,
      b.customer && b.customer.phone ? `<span class="ltr">${esc(b.customer.phone)}</span>` : '',
      b.quote && ['held', 'awaiting'].includes(b.crmStatus) ? `<span>العربون <b class="num">${piastres(b.quote.deposit)}</b></span>` : '',
      left ? `<span>الباقي <b class="num">${piastres(left)}</b></span>` : '',
      b.holdExpiresAt && ['held', 'awaiting'].includes(b.crmStatus) ? `<span>الحجز المؤقت لحد ${clockAt(b.holdExpiresAt)}</span>` : '',
      b.homeArea ? `<span>${esc(b.homeArea)}</span>` : '',
      b.postponed ? '<span data-postponed>اتأجل مرة</span>' : '',
      cancelledBy(b) ? `<span data-cancelled-by>${cancelledBy(b)}</span>` : '',
      b.crmStatus === 'cancelled' && b.transferWaiting ? `<span data-picture-left>${PICTURE_LEFT}</span>` : '',
      waits(b) && b.paid != null ? `<span>معانا <b class="num">${piastres(b.paid - (b.refunded || 0))}</b></span>` : '',
      waits(b) && b.depositShort ? `<span data-short>ناقص من العربون <b class="num">${piastres(b.depositShort)}</b></span>` : '',
    ].filter(Boolean).join('');
    const back = b.attentionDue ? `<p class="${late ? 'owe-by owe-by--late' : 'owe-by'}" data-owe-by>${late ? '<b>متأخر.</b> ' : ''}ترجع الفلوس أو ياخد ميعاد تاني لحد <b>${dateAr(b.attentionDue)}</b></p>` : '';
    return `<article class="trip${past ? ' trip--past' : ''}${late ? ' trip--late' : ''}" data-trip="${esc(b.id)}">
      <div class="trip__time">${dated ? t12(b.localTime) : boardTime(b)}<small class="ltr">${esc(b.code)}</small></div>
      <div class="trip__body">
        <div class="trip__top">${who(b)}${statusBadge(b)}</div>
        ${dated ? `<p class="note">${esc(houseName(b.house, houseNames))} · ${tripDate(b)}</p>` : ''}
        <div class="trip__facts">${facts}</div>
        ${agreed(b)}
        ${b.note ? `<p class="note">${esc(b.note)}</p>` : ''}
        ${note ? `<p class="err">${esc(note)}</p>` : ''}
        ${back}
        ${actions(b, serverNow)}
      </div></article>`;
  }

  // ---- the acts ---------------------------------------------------------------------------------------------------
  async function patchBooking(b, body) {
    if (pendingBookings.has(b.id)) throw new ApiError(0, 'booking_busy', 'فيه تعديل على الحجز ده لسه بيتسجّل.');
    pendingBookings.add(b.id);
    try {
      const updated = await api.patch(`/bookings/${b.id}`, { ...body, expectedStartsAt: b.startsAt });
      known.delete(b.id);
      return updated;
    } catch (e) {
      if (e instanceof ApiError && e.code === 'slot_taken') refresh();
      throw e;
    } finally {
      pendingBookings.delete(b.id);
    }
  }
  async function quickAct(btn, b, action, done) {
    btn.disabled = true;
    const label = btn.textContent;
    btn.textContent = WORDS.busy;
    try {
      await patchBooking(b, { action });
      toast(done);
      refresh();
      counts();
    } catch (e) {
      if (!(e instanceof ApiError && e.code === 'not_signed_in')) toast(e instanceof ApiError ? e.message : WORDS.server);
      btn.disabled = false;
      btn.textContent = label;
    }
  }

  const whoLine = (b) => `<p>${esc(b.customer ? b.customer.name : b.name || `فريق ${b.teamSize}`)}${b.localTime ? ` · ${t12(b.localTime)} · ${tripDate(b)}` : b.businessDate ? ` · ${dateAr(b.businessDate)}` : ''}</p>`;
  // A sheet that only says no: what stopped the act, and the way back.
  const stopSheet = (title, lines, mark) => kit.openSheet({
    title,
    body: `<div class="stack" ${mark} role="alert">${lines}</div>`,
    foot: '<button class="btn btn--ghost" value="cancel" formnovalidate>رجوع</button>',
  });

  // Whose doing a cancel is must be said for a confirmed booking and for one whose picture still waits; a hold let go
  // needs no answer. A visit that began, or that anyone signed for, is cancelled only with a reason: the server says so.
  function cancelSheet(b) {
    let asks = b.crmStatus === 'confirmed' || pictureWaits(b);
    let reasonNeeded = false;
    const picture = pictureWaits(b);
    const held = (b.paid || 0) - (b.refunded || 0);
    const causes = `<div class="field"><span>الإلغاء من مين؟</span><div class="seg" role="radiogroup">${[['customer', 'من العميل'], ['venue', 'من المكان']].map(([v, n]) => `<label><input type="radio" name="cause" value="${v}"><span>${n}</span></label>`).join('')}</div><small data-cause-note></small></div>`;
    const causeNote = (cause) => {
      if (picture) return cause === 'venue'
        ? 'لو الفلوس طلعت وصلت: ترجع له أو ياخد ميعاد تاني خلال 7 أيام من الإلغاء.'
        : 'لو الفلوس طلعت وصلت: بتتسجل، والعربون ما بيرجعش.';
      return cause === 'venue' && held > 0
        ? `معانا ${piastres(held)}: ترجع له أو ياخد ميعاد تاني خلال 7 أيام، والحجز بيفضل ظاهر في «محتاجة متابعة» لحد ما يحصل.` : '';
    };
    actSheet({
      title: `إلغاء الحجز ${b.code}`,
      body: `${whoLine(b)}
        ${picture ? '<p class="err" data-picture-waits>فيه صورة تحويل مستنية على الحجز ده. الإلغاء ما بيشيلهاش: هتفضل في «التحويلات» لحد ما حد يدوّر على الفلوس.</p>' : ''}
        <div data-causes>${asks ? causes : ''}</div>
        <label class="field"><span data-reason-label>السبب (اختياري)</span><textarea name="reason" maxlength="300" placeholder="مثلاً: العميل طلب يلغي"></textarea></label>
        <p class="note">الميعاد بيرجع متاح. الإلغاء بيتسجل باسمك.</p>`,
      ok: 'أيوه، الغي الحجز',
      onOpen: (body) => body.addEventListener('change', (e) => {
        if (e.target.name === 'cause') $('[data-cause-note]', body).textContent = causeNote(e.target.value);
      }),
      run: async (f) => {
        const reason = String(f.get('reason') || '').trim();
        const cause = f.get('cause');
        if (asks && !cause) throw new ApiError(422, 'validation_failed', 'اختار الإلغاء من مين الأول.');
        if (reasonNeeded && !reason) throw new ApiError(422, 'validation_failed', 'اكتب سبب الإلغاء.');
        let after;
        try {
          after = await patchBooking(b, { action: 'cancel', ...(cause ? { cause } : {}), ...(reason ? { reason } : {}) });
        } catch (e) {
          if (e instanceof ApiError && e.field === 'reason' && ['players_signed', 'visit_started'].includes(e.code)) {
            reasonNeeded = true;
            const body = $('[data-sheet-body]');
            $('[data-reason-label]', body).textContent = 'سبب الإلغاء (مطلوب)';
            $('[name=reason]', body).required = true;
          }
          // It was a plain hold when the card was read; a picture or the money has arrived since.
          if (e instanceof ApiError && e.field === 'cause' && !asks) {
            asks = true;
            $('[data-sheet-body] [data-causes]').innerHTML = causes;
            refresh();
          }
          throw e;
        }
        const left = after?.transferWaiting;
        toast(left ? `الحجز اتلغى. ${PICTURE_LEFT}: دوّر على الفلوس.`
          : after?.needsAttention === 'venue_cancelled' ? 'الحجز اتلغى. فلوسه لسه معانا: هتلاقيه في «محتاجة متابعة».' : 'الحجز اتلغى والميعاد رجع متاح.');
        refresh();
        counts();
      },
    });
  }

  // Whoever signed the waiver was here: the server refuses, and lets only the owner or the manager go on with a reason.
  function noShowSheet(b) {
    let asked = false;
    actSheet({
      title: `ما جوش: ${b.code}`,
      body: `${whoLine(b)}<p class="note">الحجز بيتعلّم «ما جوش» وبيتسجل باسمك.</p>
        <label class="field" data-why hidden><span>السبب (مطلوب)</span><input class="input" name="reason" maxlength="300"></label>`,
      ok: 'أيوه، ما جوش',
      run: async (f) => {
        const reason = String(f.get('reason') || '').trim();
        if (asked && !reason) throw new ApiError(422, 'validation_failed', 'اكتب السبب.');
        try {
          await patchBooking(b, asked ? { action: 'no_show', reason } : { action: 'no_show' });
        } catch (e) {
          if (!(e instanceof ApiError) || e.code !== 'players_signed') throw e;
          if (e.field !== 'reason') { stopSheet(`ما جوش: ${b.code}`, `<p><b>مش هينفع تعلّمه «ما جوش».</b></p><p>${esc(e.message)}</p>`, 'data-signed-stop'); return; }
          asked = true;
          const why = $('[data-sheet-body] [data-why]');
          why.hidden = false;
          throw e;
        }
        toast('اتعلّم إنهم ما جوش.');
        refresh();
      },
    });
  }

  function undoNoShowSheet(b) {
    actSheet({
      title: `تراجع عن «ما جوش»: ${b.code}`,
      body: `${whoLine(b)}<p class="note">الحجز بيرجع «متأكد»، والباقي عليه بيرجع يتحصّل.</p>
        <label class="field"><span>السبب</span><input class="input" name="reason" maxlength="300" required></label>`,
      ok: 'رجّعه متأكد',
      run: async (f) => {
        const reason = String(f.get('reason') || '').trim();
        if (!reason) throw new ApiError(422, 'validation_failed', 'اكتب السبب.');
        await patchBooking(b, { action: 'undo_no_show', reason });
        toast(`الحجز ${b.code} رجع متأكد.`);
        refresh();
        counts();
      },
    });
  }

  // The team grew at the door, or came short. The server prices it and checks the house's limit.
  function teamSheet(b) {
    const lower = may('lower_team_size');
    actSheet({
      title: `غيّر العدد: ${b.code}`,
      body: `${whoLine(b)}
        ${kit.stepper('size', b.teamSize, lower ? 1 : b.teamSize, 50, `عدد الفريق كله (دلوقتي ${b.teamSize})`)}
        <label class="field"><span>السبب${lower ? ' (مطلوب لو العدد قلّ)' : ' (اختياري)'}</span><input class="input" name="reason" maxlength="300"></label>
        <p class="note">السعر بيتحسب للفرد زي ما اتحجز.${lower ? '' : ' تقليل العدد للأونر أو المدير.'}</p>`,
      ok: 'سجّل العدد',
      run: async (f) => {
        const teamSize = +f.get('size');
        const reason = String(f.get('reason') || '').trim();
        if (teamSize === b.teamSize) throw new ApiError(422, 'validation_failed', 'غيّر العدد الأول.');
        if (teamSize < b.teamSize && !reason) throw new ApiError(422, 'validation_failed', 'اكتب سبب تقليل العدد.');
        const after = await patchBooking(b, { action: 'team_size', teamSize, ...(reason ? { reason } : {}) });
        toast(`العدد بقى ${after.teamSize}${after.quote ? `. السعر ${piastres(after.quote.total)}، والباقي ${piastres(after.due || 0)}` : ''}.`);
        refresh();
      },
    });
  }

  // What an answer about a transfer came to, in words.
  function answered(r) {
    const due = r.booking?.attentionDue;
    const said = {
      confirmed: () => `الحجز ${r.code} اتأكد.${msgMode === 'manual' ? ' رسالة التأكيد مستنياك في «رسايل واتساب».' : ''}`,
      cancelled: () => `الحجز ${r.code} اتسيب والميعاد رجع متاح.${msgMode === 'manual' ? ' رسالة للعميل مستنياك في «رسايل واتساب».' : ''}`,
      cleared: () => `صورة الحجز ${r.code} اتشالت من القايمة. الحجز زي ما هو، ومفيش رسالة للعميل.`,
      paid_late: () => `العربون اتسجل للحجز ${r.code}، بس الحجز كان راح. اختار له ميعاد (ولو ميعاده لسه فاضي ينفع)، أو رجّع العربون من «الوردية والخزنة».`,
      venue_cancelled: () => `العربون اتسجل للحجز ${r.code}، والمكان هو اللي لغاه. احجز له ميعاد تاني، أو رجّع الفلوس من «الوردية والخزنة»${due ? ` لحد ${dateAr(due)}` : ''}.`,
      deposit_kept: () => `العربون اتسجل للحجز ${r.code}. العميل هو اللي لغاه، ومفيش حاجة تانية تتعمل.`,
    };
    return (said[r.outcome] || (() => `الرد على تحويل الحجز ${r.code} اتسجل.`))();
  }

  // "Not arrived" was said before and the money turned up: the answer changes, with where it was found.
  function arrivedAfterSheet(b) {
    const key = api.keyed();
    actSheet({
      title: `الفلوس وصلت: ${b.code}`,
      body: `${whoLine(b)}<p class="note">التحويل ده كان متسجل إنه ما وصلش. لو لقيت الفلوس في تطبيق البنك أو المحفظة، سجّلها هنا.</p>
        <label class="field"><span>لقيتها فين وإمتى؟ (مطلوب)</span><input class="input" name="note" maxlength="500" required><small>${PROOF_READERS}</small></label>`,
      ok: 'سجّل إن الفلوس وصلت',
      run: async (f) => {
        const note = String(f.get('note') || '').trim();
        if (!note) throw new ApiError(422, 'validation_failed', 'اكتب لقيتها فين وإمتى.');
        const body = { arrived: true, note };
        const r = await api.post(`/bookings/${b.id}/transfer`, body, { idem: key(body) });
        toast(answered(r));
        refresh();
        counts();
      },
    });
  }

  // Postponing: once, and 24 hours ahead (T46). The server decides; this says it before the form is filled. The front
  // desk stops there; the owner and the manager go on with a reason.
  const DAY_MS = 864e5;
  let skew = 0;
  const setClock = (serverNow) => { const t = Date.parse(serverNow); if (Number.isFinite(t)) skew = t - Date.now(); };
  const postponeLimits = (b) => (waits(b) ? [] : [
    b.postponed ? 'الحجز ده اتأجل مرة قبل كده، والتأجيل مرة واحدة بس.' : '',
    Date.parse(b.startsAt) - (Date.now() + skew) < DAY_MS ? 'فاضل أقل من 24 ساعة على الميعاد، والتأجيل لازم قبلها.' : '',
  ].filter(Boolean));
  const onlyBoss = 'الأونر أو المدير بس يقدروا ينقلوه.';
  function cannotPostpone(b, why) {
    stopSheet(`غيّر ميعاد ${b.code}`, `<p><b>مش هينفع تأجّل الحجز ده.</b></p>${why.map((w) => `<p>${esc(w)}</p>`).join('')}<p class="note">${onlyBoss}</p>`, 'data-postpone-stop');
  }

  function rescheduleSheet(b) {
    const limits = postponeLimits(b);
    if (limits.length && !boss()) { cannotPostpone(b, limits); return; }
    let reasonNeeded = limits.length > 0;
    // A move the venue itself needs: no limit, not counted on the customer, and always with its reason.
    const venueOffered = may('move_for_venue') && !waits(b);
    let forVenue = false;
    // It began, or someone signed for it: another day then takes the owner or the manager, and a reason.
    let played = false;
    const askReason = () => {
      const anotherDay = played && $('[data-sheet-body] [name=day]').value !== b.businessDate;
      const needed = reasonNeeded || forVenue || anotherDay;
      $('[data-sheet-body] [name=reason]').required = needed;
      $('[data-reason-label]').textContent = forVenue ? 'سبب النقل من المكان (مطلوب)' : anotherDay ? 'سبب النقل ليوم تاني (مطلوب)' : needed ? 'سبب التأجيل (مطلوب)' : 'السبب (اختياري)';
      const over = $('[data-postpone-over]');
      if (over) over.hidden = forVenue;
    };
    const needReason = () => {
      reasonNeeded = true;
      askReason();
    };
    // A visit whose day has gone is booked again from today on.
    const from = serverToday && b.businessDate < serverToday ? serverToday : b.businessDate;
    const slots = new Map();
    let sequence = 0;
    const draw = async (body, date) => {
      const mine = ++sequence;
      const box = $('[data-slots]', body);
      const go = $('[data-ok]', kit.sheet);
      const current = () => mine === sequence && isCurrentSheet(body) && $('[name=day]', body).value === date;
      slots.clear();
      go.disabled = true;
      if (!date) { box.innerHTML = ''; return; }
      box.innerHTML = loadingHtml();
      try {
        const s = await api.get(`/schedule?date=${encodeURIComponent(date)}`);
        if (!current()) return;
        setClock(s.serverNow);
        const open = s.slots.filter((x) => ['open', 'cutoff'].includes(x.state) && !x.booking);
        open.forEach((x) => slots.set(x.id, x));
        box.innerHTML = open.length
          ? s.houses.map((h) => {
            const houseSlots = open.filter((x) => x.house === h.slug);
            return houseSlots.length ? `<div class="field"><span>${esc(HOUSE_SHORT[h.slug] || h.name.ar)}</span><div class="seg" role="radiogroup">${houseSlots.map((x) => `<label><input type="radio" name="slot" value="${esc(x.id)}" required><span>${shortTripTime(x)}</span></label>`).join('')}</div></div>` : '';
          }).join('')
          : '<p class="empty">مفيش مواعيد فاضية في اليوم ده.</p>';
        go.disabled = !open.length;
      } catch (e) {
        if (!current() || (e instanceof ApiError && e.code === 'not_signed_in')) return;
        box.innerHTML = failHtml(e instanceof ApiError ? e.message : WORDS.server);
        $('[data-retry]', box).addEventListener('click', () => draw(body, date));
      }
    };
    actSheet({
      title: `غيّر ميعاد ${b.code}`,
      body: `<p class="note">${esc(b.customer ? b.customer.name : `فريق ${b.teamSize}`)} · دلوقتي ${esc(houseName(b.house, houseNames))} ${t12(b.localTime)} · ${tripDate(b)}. السعر بيفضل زي ما اتحجز بيه.</p>
        <label class="field"><span>يوم الوردية</span><input class="input" type="date" lang="en-GB" name="day" value="${esc(from)}" min="${esc(serverToday || from)}" required></label>
        ${venueOffered ? '<label class="check"><input type="checkbox" name="venue"><span>النقل بسبب من المكان (مش تأجيل من العميل، وما بيتحسبش عليه)</span></label>' : ''}
        <div data-slots></div>
        ${reasonNeeded ? `<div class="note" data-postpone-over>${limits.map((w) => `<p>${esc(w)}</p>`).join('')}<p>تقدر تنقله، واكتب السبب. هيتسجل باسمك.</p></div>` : ''}
        <label class="field"><span data-reason-label>${reasonNeeded ? 'سبب التأجيل (مطلوب)' : 'السبب (اختياري)'}</span><input class="input" name="reason" maxlength="300"${reasonNeeded ? ' required' : ''}></label>`,
      ok: 'انقله للميعاد ده',
      onOpen: (body) => {
        draw(body, from);
        $('[name=day]', body).addEventListener('change', (e) => {
          $('[data-sheet-msg]', body).textContent = '';
          if (played) askReason();
          draw(body, e.target.value);
        });
        $('[name=venue]', body)?.addEventListener('change', (e) => {
          forVenue = e.target.checked;
          $('[data-sheet-msg]', body).textContent = '';
          askReason();
        });
      },
      run: async (f) => {
        const slotId = f.get('slot');
        const slot = slots.get(slotId);
        if (!slot || slot.businessDate !== f.get('day')) throw new ApiError(0, 'validation_failed', 'اختار الميعاد الجديد الأول.');
        const reason = String(f.get('reason') || '').trim();
        if (forVenue && !reason) throw new ApiError(0, 'validation_failed', 'اكتب سبب النقل.');
        if (reasonNeeded && !reason) throw new ApiError(0, 'validation_failed', 'اكتب سبب التأجيل.');
        if (played && slot.businessDate !== b.businessDate && !reason) throw new ApiError(0, 'validation_failed', 'اكتب سبب النقل ليوم تاني.');
        try {
          await patchBooking(b, { action: 'reschedule', slotId, ...(forVenue ? { cause: 'venue' } : {}), ...(reason ? { reason } : {}) });
        } catch (e) {
          // Part of the deposit went back since the card was read: the card now offers to collect it.
          if (e instanceof ApiError && e.code === 'deposit_short') { refresh(); throw e; }
          if (e instanceof ApiError && ['players_signed', 'visit_started'].includes(e.code)) {
            if (e.field !== 'reason') { stopSheet(`غيّر ميعاد ${b.code}`, `<p><b>مش هينفع تنقله ليوم تاني.</b></p><p>${esc(e.message)}</p>`, 'data-played-stop'); return; }
            played = true;
            askReason();
            throw new ApiError(e.status, e.code, reason ? e.message : `${e.message} اكتب السبب وجرّب تاني.`);
          }
          if (!(e instanceof ApiError) || e.code !== 'postpone_limit') throw e;
          refresh();
          if (!boss()) { cannotPostpone(b, [e.message]); return; }
          needReason();
          throw new ApiError(e.status, e.code, reason ? e.message : `${e.message} اكتب السبب وجرّب تاني.`);
        }
        toast(`الحجز اتنقل لـ ${t12(slot.localTime)} · ${tripDate(slot)}.`);
        refresh();
        counts();
      },
    });
  }

  // A booking by hand, at a free slot.
  async function bookSheet(slot) {
    const house = slot.house;
    const title = `حجز يدوي: ${houseName(house, houseNames)} ${t12(slot.localTime)} · ${tripDate(slot)}`;
    const key = api.keyed();
    const paint = async () => {
      const sheetBody = $('[data-sheet-body]');
      sheetWrite(loadingHtml(), '');
      let cat;
      try { cat = await api.catalogue(); } catch (e) {
        if (!isCurrentSheet(sheetBody)) return;
        sheetWrite(failHtml(e instanceof ApiError ? e.message : WORDS.server), '<button class="btn btn--ghost" value="cancel" formnovalidate>رجوع</button>');
        $('[data-retry]', $('[data-sheet-body]')).addEventListener('click', paint);
        return;
      }
      if (!isCurrentSheet(sheetBody)) return;
      const h = cat.houses.find((x) => x.slug === house) || { minPlayers: 3, maxPlayers: 12 };
      const { tiers, deposit, offers = [] } = cat.pricing;
      const free = may('book_without_deposit');
      const agree = may('agree_price');
      const start = Math.min(Math.max(5, h.minPlayers), h.maxPlayers);
      const minimum = (size) => {
        if (!deposit) return 0;
        const tier = tiers.find((x) => x.teamSize === size);
        if (!tier) return 0;
        const percentOff = Math.max(0, ...offers.filter((offer) =>
          offer.startsOn <= slot.businessDate && slot.businessDate <= offer.endsOn && size >= offer.minTeamSize
          && (!offer.houses?.length || offer.houses.includes(house))).map((offer) => offer.percentOff));
        const subtotal = size * tier.perPerson;
        const total = subtotal - Math.round(subtotal * percentOff / 10000) * 100;
        return deposit.kind === 'percent' ? Math.round(total * deposit.value / 10000) * 100 : Math.min(deposit.value, total);
      };
      sheetWrite(`<label class="field"><span>الاسم</span><input class="input" name="name" required minlength="2" maxlength="80" autocomplete="off"></label>
        <label class="field"><span>رقم الواتساب</span><input class="input ltr" name="phone" required inputmode="tel" pattern="[0-9٠-٩+ ]{10,16}" placeholder="01xxxxxxxxx" autocomplete="off"><small>لو الرقم عندنا، الحجز بيتضاف على ملفه.</small></label>
        ${kit.stepper('size', start, h.minPlayers, h.maxPlayers, `عدد الفريق (من ${h.minPlayers} لـ ${h.maxPlayers})`)}
        <p class="note" data-price></p>
        <div class="field"><span>العربون</span>
          <div class="seg" role="radiogroup">${[['cash', 'كاش'], ['vodafone_cash', 'فودافون كاش'], ['instapay', 'InstaPay']].map(([v, n], i) => `<label><input type="radio" name="method" value="${v}"${i === 0 ? ' checked' : ''}><span>${n}</span></label>`).join('')}${free ? '<label><input type="radio" name="method" value="none"><span>من غير</span></label>' : ''}</div>
          <small>${free ? 'من غير عربون: للأونر والمدير بس، وبيبان «ما دفعش».' : 'لازم تاخد العربون عشان الحجز يتحفظ.'}</small></div>
        <label class="field" data-amount-row><span>العربون اللي اتاخد (بالجنيه)</span><input class="input num" name="amount" inputmode="decimal" required><small data-minimum></small></label>
        ${agree ? `<details class="field"><summary>سعر متفق عليه (للشركات وأعياد الميلاد والمجموعات الكبيرة)</summary>
          <label class="field"><span>السعر الكلي بالجنيه</span><input class="input num" name="override" inputmode="decimal"></label>
          <label class="field"><span>السبب</span><input class="input" name="why" maxlength="300"></label></details>` : ''}
        <label class="field"><span>ملاحظة (اختياري)</span><input class="input" name="note" maxlength="300"><small data-note-readers>${NOTE_READERS}</small></label>
        <p class="gate__help" data-sheet-msg role="alert"></p>`,
      `<button class="btn" value="ok" data-ok>احجز</button><button class="btn btn--ghost" value="cancel" formnovalidate>رجوع</button>`);
      const body = $('[data-sheet-body]');
      const amount = $('[name=amount]', body);
      let amountEdited = false;
      amount.addEventListener('input', () => { amountEdited = true; });
      const price = () => {
        const n = +$('[name=size]', body).value;
        const t = tiers.find((x) => x.teamSize === n);
        const min = minimum(n);
        $('[data-price]', body).textContent = t ? `السعر من الجدول: ${piastres(t.perPerson * n)} (${piastres(t.perPerson)} للفرد). السيرفر بيحسبه ويحفظه وقت الحجز.` : `العدد ده ملهوش سعر في الجدول${agree ? ': اكتب سعر متفق عليه.' : ': الأونر أو المدير بس يقدر يحجزه.'}`;
        $('[data-minimum]', body).textContent = !free && min ? `أقل عربون ${piastres(min)}.` : '';
        if (!amountEdited) amount.value = min ? min / 100 : '';
      };
      price();
      body.addEventListener('input', () => {
        price();
        const none = kit.sheetForm.elements.method.value === 'none';
        $('[data-amount-row]', body).hidden = none;
        amount.required = !none;
      });
      sheetSubmitWith(slot, tiers, key, free ? () => 0 : minimum);
    };
    kit.openSheet({ title, body: loadingHtml(), foot: '', onSubmit: () => false });
    paint();
  }

  // The booking sheet's submit, set once its form is written.
  function sheetSubmitWith(slot, tiers, key, minimum) {
    kit.setSheetSubmit((f) => {
      const sheetBody = $('[data-sheet-body]');
      const go = $('[data-ok]', kit.sheet);
      const msg = $('[data-sheet-msg]', sheetBody);
      if (go.disabled) return false;
      const n = +f.get('size');
      const method = f.get('method');
      const override = String(f.get('override') || '').trim();
      const body = {
        slotId: slot.id,
        teamSize: n,
        customer: { name: String(f.get('name')).trim(), phone: String(f.get('phone')).trim() },
        payment: { method, depositPaid: method === 'none' ? 0 : toPiastres(f.get('amount')) },
      };
      const note = String(f.get('note') || '').trim();
      if (note) body.note = note;
      if (override) body.priceOverride = { total: toPiastres(override), reason: String(f.get('why') || '').trim() };
      msg.textContent = '';
      if (method !== 'none' && !(Number.isSafeInteger(body.payment.depositPaid) && body.payment.depositPaid > 0)) { msg.textContent = 'اكتب العربون اللي اتاخد.'; return false; }
      if (!override && !tiers.some((x) => x.teamSize === n)) { msg.textContent = 'العدد ده ملهوش سعر في الجدول.'; return false; }
      const min = minimum(n);
      if (body.payment.depositPaid < min) { msg.textContent = `أقل عربون ${piastres(min)}. راجع المبلغ اللي اتاخد.`; return false; }
      go.disabled = true;
      go.textContent = WORDS.busy;
      api.post('/bookings', body, { idem: key(body) }).then((b) => {
        if (isCurrentSheet(sheetBody)) kit.sheet.close();
        toast(`اتحجز ${b.code} لـ ${b.customer ? b.customer.name : 'الفريق'}${b.quote ? ` بسعر ${piastres(b.quote.total)}` : ''}، واتأكد.`);
        refresh();
        counts();
      }).catch((e) => {
        if (!isCurrentSheet(sheetBody) || (e instanceof ApiError && e.code === 'not_signed_in')) return;
        msg.textContent = e instanceof ApiError ? e.message : WORDS.server;
        go.disabled = false;
        go.textContent = WORDS.retry;
      });
      return false;
    });
  }

  // ---- today ------------------------------------------------------------------------------------------------------
  let day = '';
  let shown = '';
  function viewToday() {
    return {
      title: 'النهارده',
      sub: '',
      html: `<div class="stack">
        <div class="live-bar">
          <div class="tools">
            <button class="btn btn--small btn--ghost" type="button" data-day="-1" aria-label="اليوم اللي قبله">‹ اللي قبله</button>
            <input class="input" type="date" lang="en-GB" data-day-input aria-label="اليوم" value="${esc(day)}">
            <button class="btn btn--small btn--ghost" type="button" data-day="1" aria-label="اليوم اللي بعده">اللي بعده ›</button>
            <button class="btn btn--small btn--ghost" type="button" data-day="0">النهارده</button>
          </div>
          <div class="tools">${kit.sees('night') ? `<a class="btn btn--small btn--ghost" href="#/night${day ? `?date=${encodeURIComponent(day)}` : ''}" data-night>ورقة الليلة</a>` : ''}<span class="note" role="status" data-board-stale></span><button class="btn btn--small btn--ghost" type="button" data-reload>حدّث</button></div>
        </div>
        <div data-live class="stack"></div></div>`,
      after: (el) => {
        const input = $('[data-day-input]', el);
        let displayedDay = input.value;
        const go = (d) => { day = d; route(); };
        const route = () => kit.route();
        $$('[data-day]', el).forEach((b) => b.addEventListener('click', () => {
          const n = +b.dataset.day;
          if (n !== 0 && !(shown || serverToday)) return;
          go(n === 0 ? '' : addDays(shown || serverToday, n));
        }));
        input.addEventListener('change', () => { if (input.value) go(input.value); });
        watchBoard(el, `/schedule${day ? `?date=${encodeURIComponent(day)}` : ''}`, (data) => {
          shown = data.businessDate;
          serverToday = data.businessToday;
          if ('onlineBooking' in data || 'alertCount' in data) kit.standing(data);
          setClock(data.serverNow);
          if (document.activeElement !== input && input.value === displayedDay && displayedDay !== shown) {
            input.value = shown;
            displayedDay = shown;
          }
          houseNames = Object.fromEntries(data.houses.map((h) => [h.slug, HOUSE_SHORT[h.slug] || h.name.ar]));
          const cairoToday = cairo(data.serverNow).date;
          kit.setHead('النهارده', `وردية ${dateAr(shown, true)}${shown === serverToday ? '' : ' · مش الوردية الحالية'}${cairoToday !== serverToday ? ` · النهارده في القاهرة ${dateAr(cairoToday, true)}` : ''}`);
          return paintToday(data);
        });
      },
    };
  }

  // ---- tonight's sheet ---------------------------------------------------------------------------------------------
  // To print and keep on the desk for a night the site is down. Four digits of a phone only: a sheet gets left around.
  // It is drawn from the board's own answer, and nothing of it is kept.
  const WALK_INS = 3;
  function nightSheet(data) {
    const row = (time, cells = ['', '', '', '', '']) => `<tr><th scope="row">${time}</th>${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`;
    const houses = data.houses.map((h) => {
      const rows = data.slots.filter((s) => s.house === h.slug).map((s) => {
        const b = s.booking;
        if (!b || ['cancelled', 'expired'].includes(b.crmStatus)) return row(boardTime(s), [s.blocked ? 'مقفول' : '', '', '', '', '']);
        const state = ['held', 'awaiting'].includes(b.crmStatus) ? 'لسه مستني العربون' : b.crmStatus === 'no_show' ? 'ما جوش' : '';
        return row(boardTime(s), [
          `${esc(b.customer ? b.customer.name : `فريق ${b.teamSize}`)}<small class="ltr">${esc(b.code)}</small>${state ? `<small>${state}</small>` : ''}`,
          `<span class="ltr">${esc(phoneDigits(b.customer?.phone).slice(-4))}</span>`,
          b.teamSize,
          b.paid == null ? '' : piastres(b.paid - (b.refunded || 0)),
          due(b) ? piastres(due(b)) : '',
        ]);
      }).join('');
      return `<section class="card night__house"><h2>${esc(h.name.ar)}</h2>
        <div class="night__scroll"><table class="night-table"><thead><tr><th>الوقت</th><th>الاسم والكود</th><th>آخر 4</th><th>العدد</th><th>دفع</th><th>الباقي</th></tr></thead>
        <tbody>${rows}${row('<small>من غير حجز</small>').repeat(WALK_INS)}</tbody></table></div></section>`;
    }).join('');
    return `<p class="night__day"><b>وردية ${dateAr(data.businessDate, true)}</b> · Escape Hub 13 · اتجهزت ${stamp(data.serverNow)}</p>${houses}`;
  }
  function viewNight(params) {
    const date = params.get('date') || '';
    return {
      title: 'ورقة الليلة',
      sub: '',
      html: `<div class="stack night">
        <div class="live-bar night__bar"><a class="btn btn--small btn--ghost" href="#/today">‹ ارجع للنهارده</a><button class="btn" type="button" data-print disabled>اطبع</button></div>
        <p class="note night__bar">اطبعها أول الوردية، للاحتياط لو الموقع وقف. ولما الوردية تقفل قطّعوها: فيها أسامي ناس.</p>
        <div data-live class="stack"></div></div>`,
      after: (el) => {
        const print = $('[data-print]', el);
        print.addEventListener('click', () => window.print());
        region($('[data-live]', el), (signal) => api.get(`/schedule${date ? `?date=${encodeURIComponent(date)}` : ''}`, { signal }), (data, box) => {
          box.innerHTML = nightSheet(data);
          print.disabled = false;
        });
      },
    };
  }

  function watchBoard(el, path, paint) {
    const box = $('[data-live]', el);
    const stale = $('[data-board-stale]', el);
    let request = null;
    let queued = false;
    let stopped = false;
    let lastHtml = null;
    const ready = () => !document.hidden && !kit.sheet.open;
    const update = async (force = false) => {
      if (stopped) return;
      if (force) queued = true;
      if (request || !ready()) return;
      queued = false;
      request = new AbortController();
      const { signal } = request;
      const timeout = setTimeout(() => request.abort(), 10000);
      try {
        const data = await api.get(path, { signal });
        if (stopped || !ready() || queued) return;
        const html = paint(data);
        if (html !== lastHtml) box.innerHTML = html;
        lastHtml = html;
        stale.textContent = '';
      } catch (e) {
        if (stopped || (e instanceof ApiError && e.code === 'not_signed_in')) return;
        if (lastHtml !== null) {
          stale.textContent = 'الجدول ما اتحدّثش.';
        } else if (ready()) {
          box.innerHTML = failHtml(e instanceof ApiError ? e.message : WORDS.network);
          $('[data-retry]', box).addEventListener('click', () => update(true));
        }
      } finally {
        clearTimeout(timeout);
        request = null;
        if (queued && ready()) update();
      }
    };
    const resume = () => update();
    const timer = setInterval(resume, 15000);
    window.addEventListener('focus', resume);
    document.addEventListener('visibilitychange', resume);
    kit.sheet.addEventListener('close', resume);
    stopBoard = () => {
      stopped = true;
      clearInterval(timer);
      if (request) request.abort();
      window.removeEventListener('focus', resume);
      document.removeEventListener('visibilitychange', resume);
      kit.sheet.removeEventListener('close', resume);
    };
    reloadCurrent = () => update(true);
    $('[data-reload]', el).addEventListener('click', reloadCurrent);
    box.innerHTML = loadingHtml();
    resume();
  }

  const kpi = (label, value, hint = '') => `<div class="kpi"><p class="kpi__label">${label}</p><p class="kpi__value">${value}</p>${hint ? `<p class="kpi__hint">${hint}</p>` : ''}</div>`;

  function paintToday(data) {
    const all = data.slots.map((s) => s.booking).filter(Boolean);
    const going = all.filter((b) => ['confirmed', 'arrived', 'completed'].includes(b.crmStatus));
    const waiting = all.filter((b) => ['held', 'awaiting'].includes(b.crmStatus));
    const players = going.reduce((s, b) => s + b.teamSize, 0);
    const money = kit.can('money');
    const left = going.reduce((s, b) => s + due(b), 0);
    const paid = all.reduce((s, b) => s + (b.paid || 0), 0);
    const awaiting = all.filter((b) => b.crmStatus === 'awaiting');
    const alerts = [];
    if (data.attentionCount != null) setCount('bookings', data.attentionCount);
    if (data.handoverCount != null) setCount('handovers', data.handoverCount);
    if (data.handoverCount) alerts.push(`<div class="alert" data-handover-line><span class="alert__icon">${I.alert}</span><div style="flex:1"><b class="num">${data.handoverCount}</b> تسليم كاش مستني تأكيدك.</div><a class="btn btn--small" href="#/shift">الوردية والخزنة</a></div>`);
    if (data.attentionCount) alerts.push(`<div class="alert" data-attention-line><span class="alert__icon">${I.alert}</span><div style="flex:1"><b class="num">${data.attentionCount}</b> حجز فلوسه مستنية حد، من كل الأيام.</div><a class="btn btn--small" href="#/bookings">محتاجة متابعة</a></div>`);
    for (const b of awaiting) {
      const at = `${houseName(b.house, houseNames)} ${shortTripTime(b)}`;
      alerts.push(`<div class="alert"><span class="alert__icon">${I.alert}</span><div style="flex:1">${b.customer ? `<b>${esc(b.customer.name)}</b>` : 'فريق'} بعت صورة تحويل لحجز ${at}: محتاج حد يتأكد إن الفلوس وصلت.</div>${may('check_transfers') ? '<a class="btn btn--small" href="#/transfers">راجع التحويل</a>' : ''}</div>`);
    }
    for (const b of all.filter((x) => attention(x))) {
      alerts.push(`<div class="alert"><span class="alert__icon">${I.alert}</span><div style="flex:1">حجز ${esc(b.code)} (${houseName(b.house, houseNames)} ${shortTripTime(b)}): ${esc(attention(b))}.</div></div>`);
    }
    for (const b of waiting.filter((x) => x.crmStatus === 'held')) {
      alerts.push(`<div class="alert"><span class="alert__icon">${I.note}</span><div style="flex:1">${houseName(b.house, houseNames)} ${shortTripTime(b)} ماسكه ${b.customer ? `<b>${esc(b.customer.name)}</b>` : 'عميل'} ومستني العربون${b.holdExpiresAt ? ` لحد ${clockAt(b.holdExpiresAt)}` : ''}.</div></div>`);
    }
    const lanes = data.houses.map((h) => {
      const slots = data.slots.filter((s) => s.house === h.slug);
      const sold = slots.filter((s) => s.booking).length;
      const rows = slots.map((s) => {
        if (s.booking) return tripCard(s.booking, data.serverNow);
        const t = boardTime(s);
        if (s.blocked) return `<div class="trip trip--free"><div class="trip__time">${t}</div><div class="split"><span>مقفول${s.blockNote ? `: ${esc(s.blockNote)}` : ''}</span>${may('block_slot') ? `<button class="link-quiet" type="button" data-do="unblock" data-slot="${esc(s.id)}">افتحه</button>` : ''}</div></div>`;
        if (s.state === 'past') return `<div class="trip trip--free trip--past"><div class="trip__time">${t}</div><div class="split"><span>فاضي، وعدّى</span></div></div>`;
        const buttons = [
          may('book') ? `<button class="btn btn--small btn--ghost" type="button" data-do="book" data-slot="${esc(s.id)}">+ حجز يدوي</button>` : '',
          may('block_slot') && s.state === 'open' ? `<button class="link-quiet" type="button" data-do="block" data-slot="${esc(s.id)}">اقفله</button>` : '',
        ].join('');
        return `<div class="trip trip--free"><div class="trip__time">${t}</div><div class="split"><span>فاضي${s.state === 'cutoff' ? ' (الحجز من الموقع وقف)' : ''}</span><span class="tools">${buttons}</span></div></div>`;
      }).join('');
      return `<section class="lane lane--${esc(h.slug)}"><header class="lane__head"><span class="house-dot house-dot--${esc(h.slug)}"></span><h2>${esc(h.name.ar)}</h2><span class="note num">${sold} من ${slots.length} محجوز</span></header>${rows || '<p class="empty">مفيش مواعيد في اليوم ده.</p>'}</section>`;
    }).join('');
    slotIndex.clear();
    data.slots.forEach((s) => slotIndex.set(s.id, s));
    return `
      <div class="kpis">
        ${kpi('رحلات اليوم', `${going.length}`, `<b>${all.filter((b) => b.crmStatus === 'completed').length}</b> خلصت · <b>${all.filter((b) => b.crmStatus === 'arrived').length}</b> وصلوا`)}
        ${kpi('لاعبين جايين', fmt(players), `${waiting.length ? `<b>${waiting.length}</b> حجز لسه مستني العربون` : 'كل الحجوزات مأكدة'}`)}
        ${kpi('مستني مراجعة تحويل', `${awaiting.length}`, awaiting.length ? 'افتح «التحويلات»' : 'مفيش')}
        ${money ? kpi('الباقي يتحصّل', piastres(left), 'بعد العربون، في المكان') + kpi('اتدفع لحد دلوقتي', piastres(paid), 'عرابين الحجوزات') : ''}
      </div>
      ${alerts.length ? `<section class="card"><div class="card__head"><h2>خلّي بالك</h2><p class="note">من حالة الحجوزات</p></div><div class="alerts">${alerts.slice(0, 8).join('')}</div></section>` : ''}
      <div class="board">${lanes}</div>`;
  }
  const slotIndex = new Map();

  // One handler for every act button on every live screen.
  async function onDo(e) {
    const trigger = e.target.closest('button[data-module]');
    if (trigger) {
      const booking = known.get(trigger.dataset.bid);
      if (trigger.disabled || !booking || pendingBookings.has(booking.id)) return;
      try {
        await modules[trigger.dataset.module]?.handle?.(trigger.dataset.op, booking, trigger);
      } catch (error) {
        if (error.code !== 'not_signed_in') toast(error instanceof ApiError ? error.message : WORDS.server);
      }
      return;
    }
    const btn = e.target.closest('[data-do]');
    if (!btn) return;
    const act = btn.dataset.do;
    const b = btn.dataset.id ? known.get(btn.dataset.id) : null;
    if (btn.disabled || (b && pendingBookings.has(b.id))) return;
    if (act === 'book') { const s = slotIndex.get(btn.dataset.slot); if (s) bookSheet(s); return; }
    if (act === 'block' || act === 'unblock') {
      btn.disabled = true;
      try {
        if (act === 'block') await api.put(`/slots/${btn.dataset.slot}/block`, {}); else await api.del(`/slots/${btn.dataset.slot}/block`);
        toast(act === 'block' ? 'الميعاد اتقفل ومش هيظهر للحجز.' : 'الميعاد اتفتح تاني.');
        refresh();
      } catch (er) {
        if (!(er instanceof ApiError && er.code === 'not_signed_in')) toast(er instanceof ApiError ? er.message : WORDS.server);
        btn.disabled = false;
      }
      return;
    }
    if (!b) return;
    if (act === 'transfer') kit.go('#/transfers');
    else if (act === 'check_in') quickAct(btn, b, 'check_in', `فريق ${b.customer ? b.customer.name : b.code} وصل. اتسجل باسمك.`);
    else if (act === 'complete') quickAct(btn, b, 'complete', 'الرحلة خلصت.');
    else if (act === 'no_show') noShowSheet(b);
    else if (act === 'cancel') cancelSheet(b);
    else if (act === 'reschedule') rescheduleSheet(b);
    else if (act === 'team_size') teamSheet(b);
    else if (act === 'arrived_after') arrivedAfterSheet(b);
    else if (act === 'undo_no_show') undoNoShowSheet(b);
  }

  // ---- bookings: the list and its search --------------------------------------------------------------------------
  const filters = { from: '', to: '', house: '', statuses: [], text: '' };
  const STATUS_CHIPS = [
    ['', 'الكل'], ['confirmed', 'متأكد'], ['held,awaiting_payment', 'مستني العربون'], ['checked_in', 'وصلوا'],
    ['completed', 'خلصت'], ['no_show', 'ما جوش'], ['cancelled', 'اتلغى'], ['expired', 'الحجز المؤقت خلص'],
  ];
  function viewBookings(params) {
    if (params.has('q')) Object.assign(filters, { from: '', to: '', house: '', statuses: [], text: params.get('q') });
    return {
      title: 'الحجوزات',
      sub: 'دوّر بالكود أو الاسم أو الرقم، واختار الأيام',
      html: `<div class="stack">
        <div data-attention></div>
        <form class="card live-filters" data-bk-form>
          <label class="field"><span>كود أو اسم أو رقم</span><input class="input" type="search" name="text" value="${esc(filters.text)}" maxlength="80" placeholder="EH-7K2QF أو 7K2 أو الاسم أو 010…" autocomplete="off"></label>
          <div class="row2"><label class="field"><span>من يوم</span><input class="input" type="date" lang="en-GB" name="from" value="${esc(filters.from)}"></label><label class="field"><span>لحد يوم</span><input class="input" type="date" lang="en-GB" name="to" value="${esc(filters.to)}"></label></div>
          <label class="field"><span>البيت</span><select name="house"><option value="">كل البيوت</option>${Object.entries(HOUSE_SHORT).map(([k, n]) => `<option value="${k}"${filters.house === k ? ' selected' : ''}>${n}</option>`).join('')}</select></label>
          <div class="scroll-x"><div class="chips" role="group" aria-label="الحالة">${STATUS_CHIPS.map(([v, n]) => `<button class="chip" type="button" data-chip="${v}" aria-pressed="${filters.statuses.join(',') === v}">${n}</button>`).join('')}</div></div>
          <div class="tools"><button class="btn" type="submit">دوّر</button><button class="btn btn--ghost" type="button" data-bk-today>النهارده بس</button></div>
          <p class="note">الكود الكامل بيدوّر في كل الأيام لو سيبت التواريخ فاضية. باقي البحث من غير تاريخ بيعرض النهارده بس. أقصى مدة 92 يوم.${kit.me()?.staff?.role === 'front_desk' ? ' الاستقبال بيرجع 31 يوم لورا بس: للأقدم اكتب الكود الكامل أو رقم الموبايل كله.' : ''}</p>
        </form>
        <div data-live class="stack"></div></div>`,
      after: (el) => {
        const form = $('[data-bk-form]', el);
        const read = () => {
          filters.text = form.text.value.trim();
          filters.from = form.from.value;
          filters.to = form.to.value;
          filters.house = form.house.value;
        };
        const run = () => { read(); loadBookings(el); };
        form.addEventListener('submit', (e) => { e.preventDefault(); run(); });
        $$('[data-chip]', el).forEach((c) => c.addEventListener('click', () => {
          filters.statuses = c.dataset.chip ? c.dataset.chip.split(',') : [];
          $$('[data-chip]', el).forEach((x) => x.setAttribute('aria-pressed', String(x === c)));
          run();
        }));
        $('[data-bk-today]', el).addEventListener('click', () => {
          form.from.value = serverToday;
          form.to.value = serverToday;
          run();
        });
        loadBookings(el);
      },
    };
  }

  // Every booking whose money waits for someone, whatever its day: the nearest day to settle first (the server's order).
  function paintAttention(att, serverNow, box) {
    if (!att) { box.innerHTML = ''; return; }
    if (att.error) {
      box.innerHTML = `<section class="card">${failHtml(att.error)}</section>`;
      $('[data-retry]', box).addEventListener('click', () => refresh());
      return;
    }
    setCount('bookings', att.count);
    box.innerHTML = att.bookings.length ? `<section class="card attention"><div class="card__head"><h2>محتاجة متابعة (${fmt(att.count)})</h2><p class="note">فلوس مستنية حد، من كل الأيام</p></div>
      <div class="attention__list">${att.bookings.map((b) => tripCard(b, serverNow, { dated: true, today: att.businessToday })).join('')}</div></section>` : '';
  }

  function loadBookings(el) {
    const box = $('[data-live]', el);
    const attBox = $('[data-attention]', el);
    let att = null;
    const rows = [];
    let cursor = null;
    let serverNow = '';
    let range = '';
    const body = () => {
      const b = {};
      if (filters.from) b.from = filters.from;
      if (filters.to || filters.from) b.to = filters.to || filters.from;
      if (filters.house) b.house = filters.house;
      if (filters.statuses.length) b.statuses = filters.statuses;
      if (filters.text) b.text = filters.text;
      if (cursor) b.cursor = cursor;
      return b;
    };
    const paint = () => {
      const money = kit.can('money');
      const list = rows.map((b) => {
        remember(b);
        const left = due(b);
        return `<tr>
          <td class="main-cell"><span class="house-dot house-dot--${esc(b.house)}"></span> ${tripDate(b)} · ${t12(b.localTime)} · ${esc(houseName(b.house, houseNames))}<br><span class="muted small ltr">${esc(b.code)}</span></td>
          <td data-label="العميل">${b.customer ? esc(b.customer.name) : `فريق ${b.teamSize}`}${b.customer && b.customer.phone ? `<br><span class="muted small ltr">${esc(b.customer.phone)}</span>` : ''}</td>
          <td data-label="العدد" class="num">${b.teamSize}</td>
          <td data-label="الحالة">${statusBadge(b)}${cancelledBy(b) ? `<br><span class="muted small" data-cancelled-by>${cancelledBy(b)}</span>` : ''}${b.crmStatus === 'cancelled' && b.transferWaiting ? `<br><span class="muted small" data-picture-left>${PICTURE_LEFT}</span>` : ''}${attention(b) ? `<br><span class="err">${esc(attention(b))}</span>` : ''}</td>
          ${money ? `<td data-label="الفلوس" class="small">${b.quote ? `${piastres(b.quote.total)}<br><span class="muted">دفع ${piastres(b.paid || 0)}${left ? ` · الباقي ${piastres(left)}` : ''}</span>` : '—'}${agreed(b)}</td>` : ''}
          <td class="end">${actions(b, serverNow).replace('trip__acts', 'tools')}</td></tr>`;
      }).join('');
      box.innerHTML = `<section class="card"><div class="card__head"><h2>${rows.length ? `${fmt(rows.length)} حجز${cursor ? ' (وفيه كمان)' : ''}` : 'الحجوزات'}</h2><p class="note">${esc(range)}</p></div>
        ${rows.length ? `<table class="table table--cards"><thead><tr><th>الميعاد</th><th>العميل</th><th>العدد</th><th>الحالة</th>${money ? '<th>الفلوس</th>' : ''}<th></th></tr></thead><tbody>${list}</tbody></table>` : '<p class="empty">مفيش حجوزات بالشروط دي.</p>'}
        ${cursor ? '<div class="more"><button class="btn btn--ghost" type="button" data-more-rows>اعرض كمان</button></div>' : ''}</section>`;
      const more = $('[data-more-rows]', box);
      if (more) more.addEventListener('click', async () => {
        more.disabled = true;
        more.textContent = WORDS.busy;
        try { await fetchPage(false); paint(); } catch (er) {
          if (er instanceof ApiError && er.code === 'not_signed_in') return;
          toast(er instanceof ApiError ? er.message : WORDS.server);
          more.disabled = false;
          more.textContent = WORDS.retry;
        }
      });
    };
    const fetchPage = async (first, signal) => {
      const r = await api.post('/bookings/search', body(), { signal });
      if (first) rows.length = 0;
      rows.push(...r.bookings);
      cursor = r.nextCursor;
      range = r.from === r.to ? dateAr(r.from, true) : `${dateAr(r.from)} لحد ${dateAr(r.to)}`;
    };
    // The act buttons act on `known`, and a soft reload repaints from page one.
    region(box, async (signal) => {
      cursor = null;
      const s = await api.get('/schedule', { signal }).catch(() => null);
      if (s) { setClock(s.serverNow); serverNow = s.serverNow; serverToday = s.businessToday; houseNames = Object.fromEntries(s.houses.map((h) => [h.slug, HOUSE_SHORT[h.slug] || h.name.ar])); }
      // The list that needs attention fails on its own: the search below stays usable.
      att = kit.can('money') ? await api.get('/attention', { signal }).catch((e) => {
        if (e && e.name === 'AbortError') throw e;
        return { error: e instanceof ApiError ? e.message : WORDS.server };
      }) : null;
      await fetchPage(true, signal);
    }, () => { paintAttention(att, serverNow, attBox); paint(); });
  }

  // ---- transfers --------------------------------------------------------------------------------------------------
  const METHOD = { instapay: 'InstaPay', vodafone_cash: 'فودافون كاش' };
  const CLEAR_MOST = 100;
  function viewTransfers() {
    return {
      title: 'التحويلات',
      sub: 'صور تحويل العربون، مستنية حد يدوّر على الفلوس',
      html: '<div class="stack"><div data-pause-control></div><div class="live-bar"><p class="note">الصورة لوحدها ما بتأكدش الحجز: افتح تطبيق البنك أو المحفظة، ودوّر على نفس المبلغ من رقم الراسل.</p><button class="btn btn--small btn--ghost" type="button" data-reload>حدّث</button></div><div data-live class="stack"></div></div>',
      after: (el) => {
        $('[data-reload]', el).addEventListener('click', () => refresh());
        modules.guard?.pauseControl($('[data-pause-control]', el));
        const paint = transfersList();
        region($('[data-live]', el), (signal) => api.get('/transfers', { signal }), paint);
      },
    };
  }

  // The list is kept, not drawn again from nothing: after an answer the other cards stay as they are, with their
  // pictures and whatever was typed on them. A picture is fetched only when its card comes near the screen.
  let dropList = null;
  function transfersList() {
    const entries = new Map();
    const picked = new Set();
    let picking = false;
    let all = [];
    let parts = null;
    const mine = epoch;
    const near = new IntersectionObserver((seen) => {
      for (const s of seen) {
        if (!s.isIntersecting) continue;
        near.unobserve(s.target);
        const entry = entries.get(s.target.closest('[data-xfer]')?.dataset.xfer);
        if (entry) loadPicture(entry, mine);
      }
    }, { rootMargin: '300px' });
    const forget = (entry) => {
      near.unobserve(entry.pic);
      if (entry.url) URL.revokeObjectURL(entry.url);
      entry.url = '';
    };
    dropList = () => {
      near.disconnect();
      entries.forEach((entry) => { if (entry.url) URL.revokeObjectURL(entry.url); });
      entries.clear();
    };

    const build = (box) => {
      box.innerHTML = '<div data-picker class="stack--tight"></div><div data-list class="stack"></div><section class="card" data-none hidden><p class="empty">مفيش تحويلات مستنية. أول ما حد يبعت صورة تحويل من الموقع، بتظهر هنا.</p></section>';
      parts = { picker: $('[data-picker]', box), list: $('[data-list]', box), none: $('[data-none]', box) };
      parts.list.addEventListener('change', (e) => {
        if (!e.target.matches('[data-pick]')) return;
        const id = e.target.closest('[data-xfer]').dataset.xfer;
        if (!e.target.checked) picked.delete(id);
        else if (picked.size < CLEAR_MOST) picked.add(id);
        else { e.target.checked = false; toast(`أقصى حاجة ${CLEAR_MOST} صورة في المرة.`); }
        picker();
      });
    };

    // Pictures that came together: from one connection (the server's number for it), or with one wallet's number.
    const groups = () => {
      const by = (key, label) => {
        const found = new Map();
        for (const t of all) if (t[key]) found.set(t[key], [...(found.get(t[key]) || []), t.bookingId]);
        return [...found].filter(([, ids]) => ids.length > 1).map(([value, ids]) => ({ name: label(value), ids }));
      };
      return [...by('network', (n) => `كل صور الشبكة ${n}`), ...by('sender', (n) => `كل صور رقم ${n}`)];
    };

    function tick() {
      entries.forEach((entry, id) => {
        $('[data-pick-row]', entry.card).hidden = !picking;
        $('[data-pick]', entry.card).checked = picked.has(id);
      });
    }
    function picker() {
      const host = parts.picker;
      if (!may('check_transfers') || !all.length) { host.replaceChildren(); return; }
      const sets = picking ? groups() : [];
      const sig = JSON.stringify([picking, picked.size, sets]);
      if (host.dataset.sig === sig && host.firstChild) return;
      host.dataset.sig = sig;
      const held = host.contains(document.activeElement) ? document.activeElement.dataset.key : '';
      host.innerHTML = `<div class="tools"><button class="btn btn--small btn--ghost" type="button" data-key="mode" aria-pressed="${picking}">${picking ? 'خلاص، بلاش اختيار' : 'اختار كذا صورة'}</button></div>
        ${picking ? `<div class="card stack--tight"><p class="note" role="status">اخترت ${fmt(picked.size)} من ${fmt(all.length)}</p>
          ${sets.length ? `<div class="chips" role="group" aria-label="اختار مجموعة">${sets.map((g, i) => `<button class="chip" type="button" data-key="set-${i}" data-set="${i}">${esc(g.name)} (${fmt(g.ids.length)})</button>`).join('')}</div>` : ''}
          <div class="tools"><button class="btn btn--small" type="button" data-key="go" data-clear-go${picked.size ? '' : ' disabled'}>شيلهم من القايمة (${fmt(picked.size)})</button>${picked.size ? '<button class="link-quiet" type="button" data-key="none" data-unpick>امسح الاختيار</button>' : ''}</div></div>` : ''}`;
      $('[data-key="mode"]', host).addEventListener('click', () => {
        picking = !picking;
        picked.clear();
        tick();
        picker();
      });
      $$('[data-set]', host).forEach((chip) => chip.addEventListener('click', () => {
        for (const id of sets[+chip.dataset.set].ids) if (picked.size < CLEAR_MOST) picked.add(id);
        tick();
        picker();
      }));
      $('[data-unpick]', host)?.addEventListener('click', () => { picked.clear(); tick(); picker(); });
      $('[data-clear-go]', host)?.addEventListener('click', clearSheet);
      if (held) $(`[data-key="${held}"]`, host)?.focus();
    }

    function clearSheet() {
      // Each with the picture its card shows: one that came later is not answered by this.
      const ids = [...picked];
      const seen = ids.map((id) => ({ id, pictureId: entries.get(id).picture }));
      const codes = new Map(all.map((t) => [t.bookingId, t.code]));
      actSheet({
        title: `شيل ${fmt(ids.length)} صورة من القايمة`,
        body: `<p><b>كل واحدة هتتسجل «الفلوس ما وصلتش»:</b> الحجز اللي لسه مستني بيتساب وميعاده يرجع متاح.</p>
          <p class="note">مفيش رسالة لأي عميل. اتأكد الأول إن مفيش فلوس وصلت من الأرقام دي.</p>
          <label class="field"><span>السبب (واحد ليهم كلهم)</span><input class="input" name="reason" maxlength="500" required placeholder="مثلاً: صور مكررة ومفيش فلوس"><small>${PROOF_READERS}</small></label>`,
        ok: 'أيوه، شيلهم',
        run: async (f) => {
          const reason = String(f.get('reason') || '').trim();
          if (!reason) throw new ApiError(422, 'validation_failed', 'اكتب السبب.');
          const r = await api.post('/transfers/clear', { bookings: seen, reason });
          picked.clear();
          picking = false;
          const left = r.left || [];
          toast(`اتشالت ${fmt(r.cleared)}.${left.length ? ` وفضلت ${fmt(left.length)}.` : ''}`);
          await counts();
          await refresh();
          if (left.length) {
            // The sheet that asked closes itself first.
            setTimeout(() => stopSheet('فيه صور فضلت', left.map((x) => `<p><b class="ltr">${esc(codes.get(x.id) || '')}</b> ${esc(x.why)}</p>`).join(''), 'data-left'), 0);
          }
        },
      });
    }

    const badge = (t) => (t.cancelled ? `<span class="badge badge--cancelled">${CANCELLED_BY[t.cancelledBy] || 'اتلغى'}</span>`
      : t.late ? '<span class="badge badge--cancelled">الميعاد فات</span>' : t.urgent ? '<span class="badge badge--arrived">مستعجل: الميعاد قرّب</span>' : '<span class="badge badge--awaiting">مستني مراجعة التحويل</span>');
    const after = { venue: 'لو وصلت سجّلها: الحجز بيفضل ملغي، وترجع له الفلوس أو ياخد ميعاد تاني خلال 7 أيام من الإلغاء.', customer: 'لو وصلت سجّلها: الحجز بيفضل ملغي، والعربون ما بيرجعش.' };
    const cancelledLine = (t) => `<p class="err" data-cancelled>الحجز ده ملغي والصورة لسه محدش راجعها. دوّر على الفلوس. ${after[t.cancelledBy] || 'لو وصلت سجّلها، والحجز بيفضل ملغي.'}</p>`;
    const seenWith = (t) => (t.seenWith || []).map((o) => (o.samePicture
      ? `<p class="err" data-seen-with>نفس الصورة اتبعتت مع حجز <bdi>${esc(o.code)}</bdi></p>`
      : `<p class="note" data-seen-with>نفس رقم المحفظة بعت لحجز <bdi>${esc(o.code)}</bdi></p>`)).join('');
    const info = (t) => `<div class="card__head"><h2>${esc(t.name)}</h2>${badge(t)}</div>
      ${t.cancelled ? cancelledLine(t) : ''}
      ${t.late ? '<p class="err" data-late>محدش راجع الصورة دي قبل ميعاد الرحلة، والميعاد ما بقاش محجوز له. دوّر على الفلوس: لو وصلت سجّلها. لو ميعاده لسه فاضي ورحلته ما خلصتش الحجز بيتأكد عليه، ولو لأ احجز له ميعاد تاني أو رجّع العربون.</p>' : ''}
      ${seenWith(t)}
      <dl class="facts">
        <dt>الحجز</dt><dd>${esc(t.house)} · ${t.startsAt ? tripDate(t) : `وردية ${dateAr(t.businessDate)}`} · ${t12(t.localTime)}</dd>
        <dt>الكود</dt><dd class="ltr">${esc(t.code)}</dd>
        <dt>المفروض يوصل</dt><dd><b>${piastres(t.deposit)}</b></dd>
        <dt>الطريقة</dt><dd>${esc(METHOD[t.method] || t.method)}</dd>
        ${t.sender ? `<dt>اتبعت من رقم</dt><dd class="ltr">${esc(t.sender)}</dd>` : ''}
        <dt>رقم العميل</dt><dd class="ltr">${esc(t.phone)}</dd>
        <dt>الصورة وصلت</dt><dd>${dateAr(cairo(t.sentAt).date)} · ${clockAt(t.sentAt)}</dd>
        ${t.network ? `<dt>الشبكة</dt><dd data-network>الشبكة ${esc(t.network)}: نفس النت اللي بعت صور تانية هنا</dd>` : ''}
      </dl>
      <label class="field"><span>ملاحظة (اختياري)</span><input class="input" data-note maxlength="500" placeholder="مثلاً: لقيته في الكشف الساعة 8"><small data-note-readers>${PROOF_READERS}</small></label>
      <div class="tools"><button class="btn" type="button" data-arrived="1">${t.late || t.cancelled ? 'الفلوس وصلت: سجّلها' : 'الفلوس وصلت: أكّد الحجز'}</button><button class="btn btn--ghost" type="button" data-arrived="0">ما وصلتش</button></div>
      <p class="err" data-err role="alert"></p>`;

    function cardFor(t) {
      const card = document.createElement('section');
      card.dataset.xfer = t.bookingId;
      card.innerHTML = `<div class="xfer__side"><label class="check xfer__pick" data-pick-row hidden><input type="checkbox" data-pick><span>اختارها</span></label><div class="pic" data-pic><span>${WORDS.loading}</span></div></div><div class="xfer__side" data-info></div>`;
      $('[data-pick]', card).setAttribute('aria-label', `اختار صورة ${t.name} (${t.code})`);
      return { card, pic: $('[data-pic]', card), side: $('[data-info]', card), url: '', picture: t.pictureId, t, html: '', key: api.keyed(), fresh: true };
    }

    return (data, box) => {
      all = data.transfers;
      setCount('transfers', all.length);
      if (!parts || !parts.list.isConnected) { entries.forEach(forget); entries.clear(); build(box); }
      // Pictures nobody looked at before their visit started lead the list; the order is otherwise the server's.
      const list = [...all].sort((a, b) => Number(!!b.late) - Number(!!a.late));
      const here = new Set(list.map((t) => String(t.bookingId)));
      entries.forEach((entry, id) => {
        if (here.has(id)) return;
        forget(entry);
        entry.card.remove();
        entries.delete(id);
        picked.delete(id);
      });
      list.forEach((t, i) => {
        const id = String(t.bookingId);
        let entry = entries.get(id);
        if (!entry) { entry = cardFor(t); entries.set(id, entry); }
        entry.t = t;
        entry.card.className = `card xfer${t.late || t.urgent ? ' xfer--now' : ''}`;
        const html = info(t);
        if (html !== entry.html && !entry.busy) {
          const typed = $('[data-note]', entry.side)?.value || '';
          entry.side.innerHTML = html;
          entry.html = html;
          if (typed) $('[data-note]', entry.side).value = typed;
          bindTransfer(entry);
        }
        if (parts.list.children[i] !== entry.card) parts.list.insertBefore(entry.card, parts.list.children[i] || null);
        if (entry.fresh || entry.picture !== t.pictureId) {
          if (!entry.fresh) {
            forget(entry);
            entry.pic.innerHTML = `<span>${WORDS.loading}</span>`;
            // The tick was for the one before it.
            if (picked.delete(id)) toast(`جت صورة أحدث للحجز ${t.code}، فاتشالت من الاختيار. بص عليها الأول.`);
          }
          entry.fresh = false;
          entry.picture = t.pictureId;
          near.observe(entry.pic);
        }
      });
      parts.none.hidden = !!list.length;
      if (!list.length) picking = false;
      tick();
      picker();
    };
  }

  async function loadPicture(entry, mine) {
    const { pic } = entry;
    const which = entry.picture;
    pic.innerHTML = `<span>${WORDS.loading}</span>`;
    try {
      // The latest address: the server signs it for a while only.
      const blob = await api.pictureBlob(entry.t.pictureUrl, ctl.signal);
      if (mine !== epoch || which !== entry.picture || !pic.isConnected) return;
      entry.url = URL.createObjectURL(blob);
      pic.innerHTML = `<a href="${entry.url}" target="_blank" rel="noopener"><img alt="صورة تحويل ${esc(entry.t.name)}" src="${entry.url}"></a>`;
    } catch (e) {
      if (mine !== epoch || (e && e.name === 'AbortError')) return;
      pic.innerHTML = `<span>${esc(e instanceof ApiError ? e.message : WORDS.server)}</span><button class="btn btn--small" type="button" data-retry>${WORDS.retry}</button>`;
      $('[data-retry]', pic).addEventListener('click', () => loadPicture(entry, mine));
    }
  }
  const dropPictures = () => { dropList?.(); dropList = null; };

  function bindTransfer(entry) {
    const { card, key } = entry;
    const err = $('[data-err]', card);
    let sure = false;
    const buttons = $$('[data-arrived]', card);
    const set = (busy) => { entry.busy = busy; buttons.forEach((b) => { b.disabled = busy; }); };
    buttons.forEach((b) => b.addEventListener('click', async () => {
      const t = entry.t;
      const arrived = b.dataset.arrived === '1';
      if (!arrived && !sure) {
        sure = true;
        err.textContent = '';
        b.textContent = t.late || t.cancelled ? 'أكيد؟ شيل الصورة من القايمة' : 'أكيد؟ سيب الحجز يروح والميعاد يرجع متاح';
        return;
      }
      const note = $('[data-note]', card).value.trim();
      const body = { arrived, ...(note ? { note } : {}), pictureId: entry.picture };
      err.textContent = '';
      set(true);
      const label = b.textContent;
      b.textContent = WORDS.busy;
      try {
        const r = await api.post(`/bookings/${t.bookingId}/transfer`, body, { idem: key(body) });
        await counts();
        toast(answered(r));
        // Answered: whatever the list says next, this card is drawn afresh.
        set(false);
        entry.html = '';
        // Money recorded and no slot for it: on to the booking itself, where both ways out are.
        if (['paid_late', 'venue_cancelled'].includes(r.outcome)) kit.go(`#/bookings?q=${encodeURIComponent(r.code)}`);
        else refresh();
      } catch (er) {
        if (er instanceof ApiError && er.code === 'not_signed_in') return;
        err.textContent = er instanceof ApiError ? er.message : WORDS.server;
        set(false);
        b.textContent = label;
        // Another picture came meanwhile: the card is drawn afresh with it, so the word is said beside it.
        const newer = er instanceof ApiError && er.code === 'newer_picture';
        if (newer) { toast(er.message); entry.html = ''; }
        // Nothing waiting any more (answered by someone else): the list is out of date.
        if (newer || (er instanceof ApiError && er.status === 404)) refresh();
      }
    }));
  }

  // ---- WhatsApp messages waiting (sent by hand) -------------------------------------------------------------------
  const KIND = { whatsapp_confirmation: 'تأكيد الحجز', whatsapp_transfer_received: 'وصلتنا صورة التحويل', whatsapp_transfer_not_found: 'التحويل ما وصلش', whatsapp_venue_cancelled: 'المكان لغى الحجز' };
  function viewInbox() {
    return {
      title: 'رسايل واتساب',
      sub: 'الرسايل اللي مستنية حد يبعتها من موبايل المكان',
      html: '<div class="stack"><div class="live-bar"><p class="note">افتح الرسالة على واتساب، ابعتها، وبعدين داس «اتبعتت» عشان تتشال من هنا.</p><button class="btn btn--small btn--ghost" type="button" data-reload>حدّث</button></div><div data-live class="stack"></div></div>',
      after: (el) => {
        $('[data-reload]', el).addEventListener('click', () => refresh());
        region($('[data-live]', el), (signal) => api.get('/messages', { signal }), (data, box) => {
          msgMode = data.mode;
          setCount('inbox', data.total);
          if (data.mode !== 'manual') { box.innerHTML = '<section class="card"><p class="empty">الرسايل دلوقتي بتتبعت لوحدها من السيرفر، ومفيش حاجة تتبعت بإيدك.</p></section>'; return; }
          if (!data.messages.length) { box.innerHTML = '<section class="card"><p class="empty">مفيش رسايل مستنية. لما حجز يتأكد أو تحويل يتراجع، رسالته بتظهر هنا.</p></section>'; return; }
          const after = data.total - data.messages.length;
          box.innerHTML = (after > 0 ? `<p class="note" data-more-messages>دي أقدم ${fmt(data.messages.length)}. فاضل ${fmt(after)} رسالة بعدهم، وبتظهر أول ما دول يتبعتوا.</p>` : '') + data.messages.map((m) => {
            const link = typeof m.link === 'string' && m.link.startsWith('https://wa.me/') ? m.link : '';
            return `<section class="card msg-card" data-msg="${m.id}">
              <div class="card__head"><h2>${esc(m.name || 'عميل')} <span class="muted small ltr">${esc(m.to || '')}</span></h2><span class="tag tag--new">${esc(KIND[m.kind] || m.kind)}</span></div>
              <p class="note">${m.code ? `حجز <span class="ltr">${esc(m.code)}</span> · ` : ''}${dateAr(cairo(m.createdAt).date)} · ${clockAt(m.createdAt)}</p>
              <div class="phone"><div class="phone__bubble">${esc(m.text)}</div></div>
              <div class="tools">${link ? `<a class="btn" href="${esc(link)}" target="_blank" rel="noopener">${I.msg} افتح واتساب</a>` : '<span class="muted small">مفيش رقم للرسالة دي.</span>'}<button class="btn btn--ghost" type="button" data-sent>اتبعتت</button></div>
              <p class="err" data-err role="alert"></p></section>`;
          }).join('');
          $$('[data-msg]', box).forEach((card) => {
            const btn = $('[data-sent]', card);
            btn.addEventListener('click', async () => {
              btn.disabled = true;
              btn.textContent = WORDS.busy;
              $('[data-err]', card).textContent = '';
              try {
                await api.post(`/messages/${card.dataset.msg}/sent`);
                toast('اتسجلت إنها اتبعتت.');
                await counts();
                refresh();
              } catch (er) {
                if (er instanceof ApiError && er.code === 'not_signed_in') return;
                if (er instanceof ApiError && er.status === 409) { toast(er.message); refresh(); return; }
                $('[data-err]', card).textContent = er instanceof ApiError ? er.message : WORDS.server;
                btn.disabled = false;
                btn.textContent = WORDS.retry;
              }
            });
          });
        });
      },
    };
  }

  // ---- customers --------------------------------------------------------------------------------------------------
  let custText = '';
  const initials = (name) => String(name).split(' ').map((w) => w[0]).slice(0, 2).join(' ');
  function viewCustomers() {
    return {
      title: 'العملاء',
      sub: 'كل اللي حجز، من الأحدث',
      html: `<div class="stack">
        <form class="card live-filters" data-cu-form><label class="field"><span>دوّر باسم أو رقم</span><input class="input" type="search" name="text" value="${esc(custText)}" maxlength="80" autocomplete="off" placeholder="الاسم أو 3 أرقام من الموبايل"></label><div class="tools"><button class="btn" type="submit">دوّر</button></div></form>
        <div data-live class="stack"></div></div>`,
      after: (el) => {
        const form = $('[data-cu-form]', el);
        const box = $('[data-live]', el);
        const start = () => {
          custText = form.text.value.trim();
          const rows = [];
          let cursor = null;
          let total = '';
          const page = async (first, signal) => {
            const r = await api.post('/customers/search', { ...(custText ? { text: custText } : {}), ...(cursor ? { cursor } : {}) }, { signal });
            if (first) rows.length = 0;
            rows.push(...r.customers);
            cursor = r.nextCursor;
            total = '';
          };
          const paint = () => {
            const money = kit.can('money');
            const list = rows.map((c) => `<tr data-href="#/customer/${esc(c.id)}">
              <td class="main-cell"><a class="who" href="#/customer/${esc(c.id)}" style="text-decoration:none"><span class="avatar">${esc(initials(c.name))}</span><span><span class="who__name">${esc(c.name)}</span><br><span class="who__sub ltr">${esc(c.phone)}</span></span></a></td>
              <td data-label="زيارات" class="num">${c.visits}</td>
              ${money ? `<td data-label="دفع" class="num">${piastres(c.totalPaid)}</td>` : ''}
              <td data-label="آخر زيارة">${c.lastVisit ? kit.ago(c.lastVisit) : '—'}</td>
              <td class="hide-sm"><span class="tags">${(c.tags || []).slice(0, 3).map((t) => `<span class="tag tag--co">${esc(t)}</span>`).join('')}</span></td></tr>`).join('');
            box.innerHTML = `<section class="card"><div class="card__head"><h2>${rows.length ? `${fmt(rows.length)} عميل${cursor ? ' (وفيه كمان)' : ''}` : 'العملاء'}</h2><p class="note">${total}</p></div>
              ${rows.length ? `<table class="table table--cards"><thead><tr><th>العميل</th><th>زيارات</th>${money ? '<th>دفع</th>' : ''}<th>آخر زيارة</th><th class="hide-sm">علامات</th></tr></thead><tbody>${list}</tbody></table>` : `<p class="empty">${custText ? 'مفيش حد بالاسم أو الرقم ده.' : 'لسه مفيش عملاء. أول ما حد يحجز من الموقع أو يتعمل له حجز يدوي، بيتعمل له ملف هنا لوحده.'}</p>`}
              ${cursor ? '<div class="more"><button class="btn btn--ghost" type="button" data-more-rows>اعرض كمان</button></div>' : ''}</section>`;
            $$('tr[data-href]', box).forEach((tr) => tr.addEventListener('click', (e) => { if (!e.target.closest('a')) kit.go(tr.dataset.href); }));
            const more = $('[data-more-rows]', box);
            if (more) more.addEventListener('click', async () => {
              more.disabled = true;
              more.textContent = WORDS.busy;
              try { await page(false); paint(); } catch (er) {
                if (er instanceof ApiError && er.code === 'not_signed_in') return;
                toast(er instanceof ApiError ? er.message : WORDS.server);
                more.disabled = false;
                more.textContent = WORDS.retry;
              }
            });
          };
          region(box, async (signal) => { cursor = null; await page(true, signal); }, paint);
        };
        form.addEventListener('submit', (e) => { e.preventDefault(); start(); });
        start();
      },
    };
  }

  const CONSENT = { terms: 'الشروط', privacy: 'الخصوصية', safetyWaiver: 'قواعد السلامة والإقرار', ageAndGuardian: 'السن وولي الأمر', filming: 'التصوير والنشر', marketing: 'رسايل العروض' };
  function viewCustomer(id) {
    return {
      title: 'العميل',
      sub: '',
      html: '<div data-live class="stack"></div>',
      after: (el) => {
        region($('[data-live]', el), (signal) => api.get(`/customers/${encodeURIComponent(id)}`, { signal }), (c, box) => {
          kit.setHead(c.name, c.createdAt ? `عميل من ${dateAr(cairo(c.createdAt).date)}` : '');
          const money = kit.can('money');
          const seen = new Set();
          const consents = (c.consents || []).filter((k) => (seen.has(k.kind) ? false : seen.add(k.kind)));
          const list = (c.bookings || []).map(remember);
          box.innerHTML = `<div class="stack">
            <section class="card"><div class="person">
              <span class="avatar avatar--big">${esc(initials(c.name))}</span>
              <div style="display:grid;gap:6px;min-width:0"><h2 class="person__name">${esc(c.name)}</h2>
                <p class="person__meta"><span class="ltr">${esc(c.phone)}</span>${c.homeArea ? `<span>${esc(c.homeArea)}</span>` : ''}</p>
                ${(c.tags || []).length ? `<span class="tags">${c.tags.map((t) => `<span class="tag tag--co">${esc(t)}</span>`).join('')}</span>` : ''}</div>
              <div class="person__acts"><a class="btn btn--ghost btn--small" href="https://wa.me/${phoneDigits(c.phone)}" target="_blank" rel="noopener">${I.msg} واتساب</a></div>
            </div></section>
            <div class="kpis">
              ${kpi('زيارات', c.visits, c.lastVisit ? `آخرها ${kit.ago(c.lastVisit)}` : 'لسه ما جاش')}
              ${kpi('حجوزات', list.length, 'في ملفه')}
              ${money ? kpi('دفع', piastres(c.totalPaid), 'بعد أي استرداد') : ''}
            </div>
            <div class="profile">
              <section class="card"><div class="card__head"><h2>حجوزاته</h2><p class="note">من الأحدث</p></div>
                ${list.length ? `<ol class="timeline">${list.map((b) => `<li><span class="timeline__dot"><span class="house-dot house-dot--${esc(b.house)}"></span></span><div><p class="timeline__when">${tripDate(b)} · ${t12(b.localTime)}</p><p class="timeline__what">${esc(houseName(b.house, houseNames))} · ${b.teamSize} لاعبين · ${statusBadge(b)}${cancelledBy(b) ? ` <span class="muted small">${cancelledBy(b)}</span>` : ''}</p><p class="timeline__more"><span class="ltr">${esc(b.code)}</span> · ${SOURCE[b.source] || ''}${b.quote ? ` · ${piastres(b.quote.total)}، دفع ${piastres(b.paid || 0)}${due(b) ? `، الباقي ${piastres(due(b))}` : ''}` : ''}${b.note ? `<br>${esc(b.note)}` : ''}</p></div></li>`).join('')}</ol>` : '<p class="empty">لسه مفيش حجوزات.</p>'}
              </section>
              <div class="stack">
                <section class="card"><h2 style="margin-bottom:10px">الموافقات</h2>
                  ${consents.length ? `<dl class="facts">${consents.map((k) => `<dt>${esc(CONSENT[k.kind] || k.kind)}</dt><dd>${k.granted ? 'وافق' : '<span class="muted">ما وافقش</span>'} <span class="muted small">${dateAr(cairo(k.at).date)}</span></dd>`).join('')}</dl><p class="note" style="margin-top:8px">من آخر حجز اتسأل فيه عن كل واحدة.</p>` : '<p class="muted">مفيش موافقات متسجلة.</p>'}
                </section>
                <section class="card"><div class="card__head"><h2>ملاحظات الفريق</h2></div>
                  <p>${c.notes ? esc(c.notes) : '<span class="muted">مفيش ملاحظات.</span>'}</p>
                  <p class="note" style="margin-top:6px">تعديل الملاحظات والعلامات جاي في دفعة جاية.</p></section>
              </div>
            </div></div>`;
        });
      },
    };
  }

  // ---- the screens that come later ---------------------------------------------------------------------------------
  const SOON = {
    games: ['سجل الرحلات', 'الـ Game Master هيسجّل منها كل رحلة: هربوا ولا لأ، وكام hint، وأي حاجة حصلت.'],
    campaigns: ['الرسايل والحملات', 'الحملات للشرايح، وجماهير الإعلانات.'],
    feedback: ['الآراء والتقييمات', 'رأي كل فريق بعد الرحلة، وطلب تقييم جوجل.'],
    loyalty: ['بيت ورا بيت', 'كارت الولاء والترشيحات.'],
    codes: ['الكروت والأكواد', 'كروت الهدايا وأكواد الخصم.'],
    numbers: ['لوحة الأرقام', 'الزيارات والحجوزات والقمع، من الموقع الحقيقي.'],
  };
  const soon = (key) => () => ({
    title: SOON[key][0],
    sub: '',
    html: `<section class="card soon-line"><h2>القسم ده جاي في دفعة جاية</h2><p>${esc(SOON[key][1])}</p><p>لسه مش متوصل بالسيرفر. اللي شغال دلوقتي: جدول النهارده، والحجوزات، والتحويلات، ورسايل واتساب، والعملاء، والوردية والخزنة، وإقرارات الفريق.</p><a class="btn btn--small btn--ghost" href="#/today">ارجع للنهارده</a></section>`,
  });

  const shared = { kit, api, region, houseName: (slug) => houseName(slug, houseNames), actSheet, refresh, due, waits, undoNoShow: undoNoShowSheet, esc, fmt, t12, dateAr, toast, money: piastres, addDays, tripDate, may, setCount, stamp, standing: (patch) => kit.standing(patch) };
  const modules = {};
  const views = { today: viewToday, bookings: viewBookings, transfers: viewTransfers, inbox: viewInbox, customers: viewCustomers, night: viewNight, ...Object.fromEntries(Object.keys(SOON).map((k) => [k, soon(k)])) };
  for (const [name, factory] of Object.entries({ shift: window.EH13_SHIFT, players: window.EH13_PLAYERS, guard: window.EH13_GUARD })) {
    if (!factory) continue;
    modules[name] = factory(shared);
    Object.assign(views, modules[name].views);
  }
  return {
    VIEWS: views,
    customer: viewCustomer,
    first: (screen, me, done) => modules.guard.first(screen, me, done),
    pauseControl: (host) => modules.guard?.pauseControl(host),
    leave: () => {
      leave();
      known.clear();
      for (const module of Object.values(modules)) module.leave?.();
      reloadCurrent = null;
      dropPictures();
      // Not before the first count: signing in takes that one itself (crm.js), and this would ask a second time.
      if (countsAt && kit.me() && Date.now() - countsAt > 20000) counts();
    },
    onDo,
    counts,
    nums: () => nums,
    loadingHtml,
    failHtml,
  };
}
