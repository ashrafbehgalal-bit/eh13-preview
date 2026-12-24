// The CRM prototype: the staff panel's customer side, on demo data (crm/demo.js). Every screen reads the same people
// and trips, and what staff do here (a team arrives, the rest is paid, the Game Master logs a trip) changes them for
// the visit, so the screens can be tried, not only looked at. Nothing is saved or sent: the real panel will call the
// engine (app/db) for every one of these acts, and the engine checks the role again (docs/plan.md, section 7).
(() => {
  // With an API base (crm/live.js) the panel signs in at the server and reads real data; with none it runs on its own
  // accounts and the demo data, exactly as before.
  const LIVE = window.EH13_LIVE && window.EH13_LIVE.base ? window.EH13_LIVE : null;
  let live = null; // the live screens, built once the helpers below exist
  let meData = null; // GET /staff/me: who is signed in and what the role may see and do (the server decides)
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const fmt = (n) => Math.round(n).toLocaleString('en-US');
  const money = (n) => `${fmt(n)} ج`;
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
  const pad = (n) => String(n).padStart(2, '0');

  // ------------------------------------------------------------------------------------------------------------------
  // Dates and times, in the way the desk says them
  // ------------------------------------------------------------------------------------------------------------------
  const MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
  const DAYS = ['الحد', 'الاتنين', 'التلات', 'الأربع', 'الخميس', 'الجمعة', 'السبت'];
  const parse = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const today = () => LIVE ? new Intl.DateTimeFormat('sv-SE', { timeZone: 'Africa/Cairo' }).format(new Date()) : window.EH13_CRM.TODAY;
  const daysFrom = (s) => Math.round((parse(today()) - parse(s)) / 864e5);
  const dateAr = (s, day = false) => { const d = parse(s); return `${day ? DAYS[d.getDay()] + ' ' : ''}${d.getDate()} ${MONTHS[d.getMonth()]}`; };
  const nDays = (n) => (n === 1 ? 'يوم' : n === 2 ? 'يومين' : n <= 10 ? `${n} أيام` : `${n} يوم`);
  const nMonths = (n) => (n === 1 ? 'شهر' : n === 2 ? 'شهرين' : n <= 10 ? `${n} شهور` : `${n} شهر`);
  const ago = (s) => {
    if (!s) return '—';
    const n = daysFrom(s);
    if (n === 0) return 'النهارده';
    if (n === 1) return 'امبارح';
    if (n === -1) return 'بكرة';
    if (n < 0) return `بعد ${nDays(-n)}`;
    if (n < 30) return `من ${nDays(n)}`;
    return `من ${nMonths(Math.round(n / 30))}`;
  };
  const t12 = (t) => { const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}:${pad(m)} ${h >= 12 ? 'م' : 'ص'}`; };
  const clockAr = (min) => t12(`${pad(Math.floor(min / 60) % 24)}:${pad(min % 60)}`);

  // ------------------------------------------------------------------------------------------------------------------
  // Who can do what. The owner's word, 2026-11-18: the owner and the CEO see and do everything (only the owner removes
  // an account); the marketer and the media buyer read every insight and run everything about ads: campaigns, promo
  // codes and the ad audiences, without the customers' personal files; the reception books and works the door
  // (arrivals, the rest of the money, the waiver link, the drawer); the Game Master sees the day and logs the trips.
  // ------------------------------------------------------------------------------------------------------------------
  const ALL = ['owner', 'manager', 'marketer', 'media_buyer', 'front_desk', 'game_master'];
  const INSIGHT = ['owner', 'manager', 'marketer', 'media_buyer'];
  const SEE = {
    today: ALL,
    customers: ['owner', 'manager'],
    games: ['owner', 'manager', 'game_master'],
    campaigns: INSIGHT,
    feedback: INSIGHT,
    loyalty: INSIGHT,
    codes: INSIGHT,
    shift: ['owner', 'manager', 'front_desk'],
    inbox: ['owner', 'manager', 'front_desk'],
    numbers: INSIGHT,
    team: ['owner', 'manager'],
  };
  const DO = {
    money: ['owner', 'manager', 'front_desk'],
    checkIn: ['owner', 'manager', 'front_desk', 'game_master'],
    collect: ['owner', 'manager', 'front_desk'],
    book: ['owner', 'manager', 'front_desk'],
    bookFree: ['owner', 'manager'],
    log: ['owner', 'manager', 'game_master'],
    editCustomer: ['owner', 'manager'],
    export: INSIGHT,
    follow: ['owner', 'manager'],
    makeCode: INSIGHT,
    sellGift: ['owner', 'manager'],
    names: ['owner', 'manager', 'front_desk', 'game_master'],
    removeAccount: ['owner'],
  };
  const ROLE_NAME = { owner: 'الأونر', manager: 'الـ CEO', marketer: 'الماركتير', media_buyer: 'الميديا باير', front_desk: 'الاستقبال', game_master: 'الـ Game Master' };
  // The signed-in account (crm/accounts.js). The owner can also look at the panel through any role's eyes.
  let account = null;
  let role = 'owner';
  const can = (act) => (DO[act] || SEE[act] || []).includes(role);

  const initials = (name) => name.split(' ').map((w) => w[0]).slice(0, 2).join(' ');

  // ------------------------------------------------------------------------------------------------------------------
  // Icons
  // ------------------------------------------------------------------------------------------------------------------
  const I = {
    today: '<svg viewBox="0 0 24 24"><rect x="4" y="5" width="16" height="15" rx="2"/><path d="M8 3v4M16 3v4M4 10h16"/></svg>',
    customers: '<svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3.5"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M18 14c2 .8 3 3 3 6"/></svg>',
    games: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 2"/></svg>',
    campaigns: '<svg viewBox="0 0 24 24"><path d="M4 10v4h3l6 4V6L7 10H4z"/><path d="M17 9a4 4 0 0 1 0 6"/></svg>',
    feedback: '<svg viewBox="0 0 24 24"><path d="m12 4 2.4 5 5.6.6-4.2 3.8 1.2 5.5L12 16l-5 2.9 1.2-5.5L4 9.6 9.6 9z"/></svg>',
    loyalty: '<svg viewBox="0 0 24 24"><rect x="3" y="6" width="18" height="13" rx="2"/><circle cx="8" cy="12.5" r="1.6"/><circle cx="12" cy="12.5" r="1.6"/><circle cx="16" cy="12.5" r="1.6"/></svg>',
    codes: '<svg viewBox="0 0 24 24"><path d="M20 12v8H4v-8M2 8h20v4H2zM12 20V8M12 8H8a2 2 0 1 1 2-3l2 3 2-3a2 2 0 1 1 2 3h-4"/></svg>',
    shift: '<svg viewBox="0 0 24 24"><rect x="3" y="7" width="18" height="12" rx="2"/><circle cx="12" cy="13" r="2.5"/><path d="M6 7V5h12v2"/></svg>',
    inbox: '<svg viewBox="0 0 24 24"><path d="M20 12a8 8 0 0 1-11.6 7.1L4 20l1-4.2A8 8 0 1 1 20 12z"/></svg>',
    numbers: '<svg viewBox="0 0 24 24"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/></svg>',
    more: '<svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/></svg>',
    msg: '<svg viewBox="0 0 24 24"><path d="M20 12a8 8 0 0 1-11.6 7.1L4 20l1-4.2A8 8 0 1 1 20 12z"/></svg>',
    key: '<svg viewBox="0 0 24 24"><circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M17 6l3 3"/></svg>',
    door: '<svg viewBox="0 0 24 24"><path d="M5 21V4h11v17M16 21h3M12 12h.01"/></svg>',
    star: '<svg viewBox="0 0 24 24"><path d="m12 4 2.4 5 5.6.6-4.2 3.8 1.2 5.5L12 16l-5 2.9 1.2-5.5L4 9.6 9.6 9z"/></svg>',
    note: '<svg viewBox="0 0 24 24"><path d="M5 4h14v16H5zM9 9h6M9 13h6"/></svg>',
    alert: '<svg viewBox="0 0 24 24"><path d="M12 4 2 20h20L12 4zM12 10v4M12 17h.01"/></svg>',
    cake: '<svg viewBox="0 0 24 24"><path d="M4 21h16v-8H4zM4 16c2 1.5 4 1.5 6 0s4-1.5 6 0 4 1.5 4 0M12 13V9M12 6v.01"/></svg>',
    crown: '<svg viewBox="0 0 24 24"><path d="m3 8 4 4 5-7 5 7 4-4-2 11H5z"/></svg>',
    team: '<svg viewBox="0 0 24 24"><rect x="5" y="10" width="14" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>',
    pen: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>',
    bookings: '<svg viewBox="0 0 24 24"><path d="M6 3h12v18l-6-3-6 3z"/><path d="M9 8h6M9 12h6"/></svg>',
    transfers: '<svg viewBox="0 0 24 24"><path d="M4 8h14l-3-3M20 16H6l3 3"/></svg>',
  };

  // ------------------------------------------------------------------------------------------------------------------
  // The shell: nav, role, drawer, sheet, toast, find
  // ------------------------------------------------------------------------------------------------------------------
  const view = $('[data-view]');
  const side = $('[data-side]');
  const scrim = $('[data-scrim]');
  const menu = $('[data-menu]');
  const toastEl = $('[data-toast]');
  let toastTimer = 0;
  const toast = (text) => {
    toastEl.textContent = text;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.hidden = true; }, 3200);
  };
  const drawer = (open) => {
    side.classList.toggle('is-open', open);
    scrim.hidden = !open;
    menu.setAttribute('aria-expanded', String(open));
  };
  menu.addEventListener('click', () => drawer(!side.classList.contains('is-open')));
  scrim.addEventListener('click', () => drawer(false));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && side.classList.contains('is-open')) drawer(false); });

  const counts = () => (LIVE ? (live ? live.nums() : {}) : demo.counts());
  let navKey = 'today';
  const navLinks = (current) => {
    navKey = current;
    const c = counts();
    const items = NAV.filter((n) => n.sep || SEE[n.key].includes(role));
    $('[data-nav]').innerHTML = items.map((n) => {
      if (n.sep) return '<div class="nav__sep" role="separator"></div>';
      const extra = n.soon ? `<span class="tag-soon">${n.soon}</span>` : c[n.key] && (n.key !== 'feedback' || can('follow')) ? `<span class="count num">${c[n.key]}</span>` : '';
      return `<a href="${n.href || '#/' + n.key}"${n.key === current ? ' aria-current="page"' : ''}>${I[n.key]}<span>${n.name}</span>${extra}</a>`;
    }).join('').replace(/^(<div class="nav__sep"[^>]*><\/div>)+|(<div class="nav__sep"[^>]*><\/div>)+$/g, '');
    const tabs = items.filter((n) => n.tab).slice(0, 4);
    // On the live panel the tabs carry the menu's numbers too: the desk works on a phone.
    $('[data-tabs]').innerHTML = tabs.map((n) => `<a href="#/${n.key}"${n.key === current ? ' aria-current="page"' : ''}>${I[n.key]}<span>${n.name.split(' ')[0] === 'سجل' ? 'الرحلات' : n.name.split(' ')[0]}</span>${LIVE && c[n.key] ? `<span class="count num">${c[n.key]}</span>` : ''}</a>`).join('')
      + `<a href="#" data-more>${I.more}<span>المزيد</span></a>`;
    $('[data-more]').addEventListener('click', (e) => { e.preventDefault(); drawer(true); });
  };
  const roleSelect = $('[data-role]');
  roleSelect.innerHTML = ALL.map((r) => `<option value="${r}">${ROLE_NAME[r]}</option>`).join('');
  roleSelect.addEventListener('change', () => {
    role = roleSelect.value;
    try { sessionStorage.setItem('eh13-crm-role', role); } catch { /* fine */ }
    drawer(false);
    route();
    toast(role === 'owner' ? 'رجعت لحسابك.' : `دلوقتي بتشوف اللوحة بعين ${ROLE_NAME[role]}، زي ما هيشوفها بالظبط.`);
  });

  const sheet = $('[data-sheet]');
  const sheetForm = $('[data-sheet-form]');
  let sheetSubmit = null;
  const openSheet = ({ title, body, foot = '', onOpen, onSubmit }) => {
    $('[data-sheet-title]').textContent = title;
    // A fresh body each time, so no listener of an earlier sheet stays on it.
    const old = $('[data-sheet-body]');
    const fresh = old.cloneNode(false);
    old.replaceWith(fresh);
    fresh.innerHTML = body;
    $('[data-sheet-foot]').innerHTML = foot;
    sheetSubmit = onSubmit || null;
    sheet.showModal();
    if (onOpen) onOpen($('[data-sheet-body]'));
  };
  sheetForm.addEventListener('submit', (e) => {
    const by = e.submitter;
    if (by && by.value === 'cancel') return;
    if (sheetSubmit) {
      e.preventDefault();
      const ok = sheetSubmit(new FormData(sheetForm), sheetForm);
      if (ok !== false) sheet.close();
    }
  });
  sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); });
  // A stepper: − and + around a number, its value in a hidden input of the same name.
  const stepper = (name, value, min, max, label) => `
    <div class="field"><span>${label}</span>
      <div class="stepper" data-stepper data-min="${min}" data-max="${max}">
        <button type="button" data-step="-1" aria-label="أقل">−</button>
        <output class="num">${value}</output>
        <button type="button" data-step="1" aria-label="أكتر">+</button>
        <input type="hidden" name="${name}" value="${value}">
      </div></div>`;
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-step]');
    if (!b) return;
    const box = b.closest('[data-stepper]');
    const input = $('input', box);
    const next = Math.max(+box.dataset.min, Math.min(+box.dataset.max, +input.value + +b.dataset.step));
    input.value = next;
    $('output', box).textContent = next;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });

  // With no server, every screen, name and number comes from crm/demo-screens.js; the live build has neither.
  const demo = LIVE ? null : window.EH13_DEMO({
    $, $$, esc, fmt, money, pct, pad, MONTHS, parse, today, daysFrom, dateAr, nDays, ago, t12, clockAr,
    ALL, SEE, DO, ROLE_NAME, can, I, initials, toast, openSheet, sheetForm, stepper,
    view: $('[data-view]'), find: $('[data-find]'), findList: $('[data-find-list]'), route: () => route(),
    role: () => role, account: () => account,
  });
  const NAV = LIVE ? LIVE.nav : demo.NAV;

  // Find: a person by name or number, or a booking by its code.
  const find = $('[data-find]');
  const findList = $('[data-find-list]');
  let requestedSearch = null;
  find.addEventListener('submit', (e) => {
    e.preventDefault();
    if (LIVE) {
      const text = find.q.value.trim();
      if (text.length >= 2) openBookingSearch(text);
      return;
    }
    const a = $('a', findList); if (a) a.click();
  });
  function openBookingSearch(text) {
    requestedSearch = text;
    find.q.value = '';
    findList.hidden = true;
    if (location.hash === '#/bookings') route();
    else location.hash = '#/bookings';
  }
  findList.addEventListener('click', () => { findList.hidden = true; find.q.value = ''; });
  document.addEventListener('click', (e) => { if (!find.contains(e.target)) findList.hidden = true; });

  // ------------------------------------------------------------------------------------------------------------------
  // The router
  // ------------------------------------------------------------------------------------------------------------------
  // What crm.js lends the live screens (crm/live.js): its helpers, its sheet, its toast.
  const setHead = (title, sub = '') => {
    $('[data-title]').textContent = title;
    $('[data-sub]').textContent = sub;
    document.title = `Escape Hub 13 · ${title}`;
  };
  if (LIVE) {
    live = LIVE.views({
      $, $$, esc, fmt, t12, dateAr, ago, I, toast, openSheet, sheet, sheetForm, stepper, can, setHead,
      route: () => route(),
      go: (h) => { location.hash = h; },
      sees: (k) => (SEE[k] || []).includes(role),
      me: () => meData,
      setSheetSubmit: (fn) => { sheetSubmit = fn; },
      renderNav: () => navLinks(navKey),
      roleName: (r) => ROLE_NAME[r] || r,
      standing: (patch) => standing(patch),
      signOut: (button) => liveOut(button),
    });
    view.addEventListener('click', live.onDo);
  }
  const VIEWS = LIVE ? live.VIEWS : demo.VIEWS;
  let lastPath = '';
  function route() {
    const raw = (location.hash || '#/today').slice(2);
    const [path, query = ''] = raw.split('?');
    const params = new URLSearchParams(query);
    if (LIVE && !account) return; // the gate is up: nothing to read
    if (LIVE) live.leave();
    const [section, id] = path.split('/');
    if (LIVE && section === 'bookings' && requestedSearch !== null) {
      params.set('q', requestedSearch);
      requestedSearch = null;
    }
    const key = section === 'customer' ? 'customers' : VIEWS[section] ? section : 'today';
    navLinks(key);
    let v;
    if (!SEE[key].includes(role)) {
      v = { title: NAV.find((n) => n.key === key)?.name || 'مش متاح', html: `<div class="locked">${I.key}<h2>القسم ده مش ضمن صلاحية ${ROLE_NAME[role]}</h2><p>${account && account.role === 'owner' ? 'غيّر «جرّب اللوحة بعين» من القايمة، أو ارجع' : 'ارجع'} <a href="#/today">للنهارده</a>.</p></div>` };
    } else v = section === 'customer' ? (LIVE ? live.customer(id) : demo.customer(+id)) : VIEWS[key](params);
    $('[data-title]').textContent = v.title;
    $('[data-sub]').textContent = v.sub || '';
    document.title = `Escape Hub 13 · ${v.title}`;
    find.hidden = !(LIVE ? SEE.bookings : SEE.customers).includes(role);
    view.innerHTML = v.html;
    if (v.after) v.after(view);
    drawer(false);
    if (raw !== lastPath) { window.scrollTo(0, 0); view.focus({ preventScroll: true }); lastPath = raw; }
  }
  window.addEventListener('hashchange', route);

  // ------------------------------------------------------------------------------------------------------------------
  // Signing in. With the server: a name and a password, checked there (crm/live.js). On demo data: no password until the
  // launch (the owner, 2026-12-23, T50): it opens as the owner, and after "اخرج" an account is only picked.
  // ------------------------------------------------------------------------------------------------------------------
  // What the tour (crm/tour.js) needs from the panel.
  window.EH13_CRM_UI = {
    sees: (key) => SEE[key].includes(role),
    owner: () => !!account && account.role === 'owner',
    user: () => (account ? account.user : ''),
    signedIn: () => !!account,
    drawer,
    live: !!LIVE,
  };
  const gate = $('[data-gate]');
  const app = $('[data-app]');
  // The accounts to pick from, so nobody has to remember a sign-in name.
  if (!LIVE) $('[data-users]').append(...(window.EH13_ACCOUNTS || []).map((x) => new Option(`${x.name} (${x.user})`, x.user)));
  if (!LIVE) {
    gate.elements.pass.required = false;
    gate.elements.pass.hidden = true;
    $('label[for="pass"]', gate).hidden = true;
  }
  const open = (a) => {
    account = a;
    role = a.role;
    if (a.role === 'owner' && !LIVE) {
      try { const r = sessionStorage.getItem('eh13-crm-role'); if (ALL.includes(r)) role = r; } catch { /* fine */ }
    }
    roleSelect.value = role;
    $('[data-preview]').hidden = LIVE || a.role !== 'owner';
    if (LIVE) {
      $('[data-demo-note]').innerHTML = '<span aria-hidden="true">◆</span> متوصلة بالسيرفر';
      $('[data-demo-note]').title = 'كل اللي هنا حقيقي، من السيرفر: اللي تعمله بيتسجل باسمك';
      $('[data-demo-switch]').hidden = true;
    } else demo.opened(a);
    const me = `<span class="avatar">${esc(initials(a.name))}</span><span><b>${esc(a.name)}</b><br><span class="muted small ltr">${esc(a.user)}</span></span>`;
    // On the live panel the name leads to «حسابي», for every role.
    $('[data-me]').innerHTML = LIVE ? `<a class="who me__link" href="#/account" aria-label="${esc(`حسابي: ${a.name}`)}">${me}</a>` : me;
    gate.hidden = true;
    app.hidden = false;
    document.body.classList.remove('is-gate');
    route();
    document.dispatchEvent(new Event('eh13:open'));
  };
  // ------------------------------------------------------------------------------------------------------------------
  // Signed in at the server (crm/live.js): the name and password go once to POST /staff/session; nothing of them is
  // kept. What the role sees and does comes from GET /staff/me, and a 401 anywhere brings the panel back to this gate.
  // ------------------------------------------------------------------------------------------------------------------
  const gateHelp = $('[data-gate-help]');
  const gateGo = $('[data-gate-go]');
  const codeRow = $('[data-code-row]');
  let second = false;
  // The second step takes the app's six digits, or one of the recovery codes (letters too).
  const trust = gate.elements.trust;
  const recovery = $('[data-recovery]');
  const codeKind = (byRecovery) => {
    recovery.setAttribute('aria-pressed', String(byRecovery));
    recovery.textContent = byRecovery ? 'ارجع لكود التطبيق' : 'الموبايل مش معاك؟ اكتب كود استرجاع';
    $('label[for=code]').textContent = byRecovery ? 'كود استرجاع (من اللي حفظتهم)' : 'كود التحقق من تطبيق المصادقة';
    gate.elements.code.inputMode = byRecovery ? 'text' : 'numeric';
    gate.elements.code.value = '';
  };
  const noSecond = () => {
    second = false;
    codeRow.hidden = true;
    trust.checked = false;
    codeKind(false);
  };
  recovery.addEventListener('click', () => { codeKind(recovery.getAttribute('aria-pressed') !== 'true'); gate.elements.code.focus(); });
  let fromDoor = gate.hasAttribute('data-test-owner') && location.host === 'test.escapehub-13.com';
  const submitLabel = () => fromDoor && !second ? 'دخول بحساب أشرف' : 'ادخل';
  const focusLogin = () => (fromDoor ? gateGo : gate.elements.user).focus();
  if (LIVE) {
    // The accounts are the server's, so the name is typed, not picked.
    const input = document.createElement('input');
    Object.assign(input, { className: 'gate__input', id: 'user', name: 'user', type: 'text', required: true, autocomplete: 'username', spellcheck: false });
    input.setAttribute('autocapitalize', 'none');
    input.dir = 'ltr';
    $('[data-users]').replaceWith(input);
    $('label[for=user]').textContent = 'اسم الدخول';
    if (fromDoor) {
      const other = document.createElement('button');
      other.type = 'button';
      other.className = 'btn btn--ghost btn--small';
      other.textContent = 'دخول بحساب تاني';
      gateGo.after(other);
      const choose = (owner) => {
        fromDoor = owner;
        for (const field of [input, gate.elements.pass]) {
          field.hidden = field.disabled = owner;
          field.labels[0].hidden = owner;
        }
        other.hidden = !owner;
        gateGo.textContent = submitLabel();
      };
      choose(true);
      other.addEventListener('click', () => {
        if (gateGo.disabled) return;
        noSecond();
        gateHelp.textContent = '';
        choose(false);
        focusLogin();
      });
    }
  }
  const first = $('[data-first]');
  function liveEnter(me) {
    meData = { ...me, role: me.staff.role };
    role = me.staff.role;
    for (const k of Object.keys(SEE)) SEE[k] = me.see.includes(k) ? [role] : [];
    for (const k of Object.keys(DO)) DO[k] = me.do.includes(k) ? [role] : [];
    SEE.bookings = me.actions.includes('book') ? [role] : [];
    SEE.transfers = me.actions.includes('check_transfers') ? [role] : [];
    SEE.players = me.actions.includes('check_in') ? [role] : [];
    SEE.account = [role];
    // Tonight's sheet has names and the ends of phone numbers: for those who see phones.
    SEE.night = ['owner', 'manager', 'front_desk'].includes(role) ? [role] : [];
    // Only a hint that a session may be open (no secret): without it, a fresh visit does not ask the server and so
    // does not log a 401 in the console.
    try { localStorage.setItem('eh13-crm-live', '1'); } catch { /* fine */ }
    if (me.next) { liveFirst(); return; }
    open({ user: me.staff.username, name: me.staff.name, role });
    standing(me);
    live.counts();
  }
  // A new password, or the second factor, before anything of the panel is shown or asked for.
  function liveFirst() {
    account = null;
    if (sheet.open) sheet.close();
    live.leave();
    view.innerHTML = '';
    app.hidden = true;
    gate.hidden = true;
    first.hidden = false;
    document.body.classList.add('is-gate');
    live.first(first, meData, (after) => {
      first.hidden = true;
      first.replaceChildren();
      liveEnter(after);
    });
  }
  // The server said so in the middle of a visit (it was asked of this account meanwhile).
  let needing = false;
  async function liveNeeded() {
    if (needing || !account) return;
    needing = true;
    try {
      const me = await LIVE.me();
      if (me.next && account) liveEnter(me);
    } catch (er) {
      toast(er.message);
    } finally {
      needing = false;
    }
  }
  // What every screen shows whatever it is: the number beside «الحسابات والأمان», and the line while the site's booking
  // is paused. From «me», from the board's answer, and from the acts that change them.
  const pausedLine = $('[data-paused]');
  function standing(patch) {
    if (!meData || !patch) return;
    if (patch.next && account) { liveNeeded(); return; }
    let changed = false;
    if ('alertCount' in patch && patch.alertCount !== meData.alertCount) { meData.alertCount = patch.alertCount; changed = true; }
    if (patch.onlineBooking) meData.onlineBooking = patch.onlineBooking;
    live.nums().team = meData.alertCount || 0;
    const state = meData.onlineBooking;
    const paused = !!state?.paused;
    const since = paused && state.since ? ` من ${dateAr(new Date(state.since).toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' }))} ${new Date(state.since).toLocaleTimeString('ar-EG-u-nu-latn', { timeZone: 'Africa/Cairo', hour: 'numeric', minute: '2-digit' })}` : '';
    const text = paused ? `الحجز من الموقع واقف${since}${state.by ? ` · وقّفه ${state.by}` : ''}. الزوار بيتبعتوا على واتساب.` : '';
    // Written only when it changes: a live region is read out again each time.
    if (pausedLine.textContent !== text) pausedLine.textContent = text;
    pausedLine.hidden = !paused;
    const control = $('[data-pause-control]');
    if (control) live.pauseControl(control);
    if (changed) navLinks(navKey);
  }
  function liveGate() {
    if (!account && first.hidden) return;
    account = null;
    meData = null;
    app.hidden = true;
    view.innerHTML = '';
    try {
      localStorage.removeItem('eh13-crm-live');
      sessionStorage.setItem('eh13-crm-expired', '1');
    } catch { /* fine */ }
    location.hash = '';
    location.reload();
  }
  async function liveResume() {
    let hint = false;
    try { hint = localStorage.getItem('eh13-crm-live') === '1'; } catch { /* fine */ }
    if (!hint) { focusLogin(); return; }
    gateHelp.textContent = 'ثواني… بنشيّك على الجلسة.';
    try {
      const me = await LIVE.me();
      gateHelp.textContent = '';
      liveEnter(me);
    } catch (er) {
      if (er.status === 401) { try { localStorage.removeItem('eh13-crm-live'); } catch { /* fine */ } }
      gateHelp.textContent = er.status === 0 || er.status >= 500 ? er.message : '';
      focusLogin();
    }
  }
  async function liveOut(button) {
    const b = button instanceof HTMLButtonElement ? button : $('[data-out]');
    b.disabled = true;
    try { await LIVE.signOut(); } catch (er) { toast(er.message); b.disabled = false; return; }
    try { sessionStorage.removeItem('eh13-crm-role'); localStorage.removeItem('eh13-crm-live'); } catch { /* fine */ }
    location.hash = '';
    location.reload();
  }
  if (LIVE) {
    LIVE.onExpired(liveGate);
    LIVE.onNeeded(liveNeeded);
    $('[data-out]').addEventListener('click', liveOut);
    document.addEventListener('visibilitychange', () => { if (!document.hidden && account) live.counts(); });
    gate.addEventListener('submit', async (e) => {
      e.preventDefault();
      gateHelp.textContent = '';
      gateGo.disabled = true;
      gateGo.textContent = 'بندخّلك…';
      try {
        const r = second ? await LIVE.twoFactor(gate.elements.code.value.replace(/\s/g, '').toLowerCase(), trust.checked)
          : fromDoor ? await LIVE.signInFromDoor()
          : await LIVE.signIn(gate.elements.user.value.trim().toLowerCase(), gate.elements.pass.value);
        if (r.twoFactorRequired) {
          second = true;
          codeRow.hidden = false;
          codeKind(false);
          gateHelp.textContent = 'اكتب الكود اللي ظاهر دلوقتي في تطبيق المصادقة.';
          gate.elements.code.focus();
          return;
        }
        gate.elements.pass.value = '';
        noSecond();
        liveEnter(r);
      } catch (er) {
        const wait = er.retryAfter ? ` استنى ${Math.max(1, Math.ceil(er.retryAfter / 60))} دقيقة.` : '';
        gateHelp.textContent = `${er.message}${er.status === 429 ? wait : ''}`;
        if (second && er.status === 401 && er.field !== 'code') noSecond();
        if (second || !fromDoor) (second ? gate.elements.code : gate.elements.pass).select();
      } finally {
        gateGo.disabled = false;
        gateGo.textContent = submitLabel();
      }
    });
    // The top search: the bookings screen by code, name or phone, and (for those who may open files) the customers.
    let findSeq = 0;
    let findTimer = 0;
    findList.addEventListener('click', (e) => {
      if (!e.target.closest('[data-booking-search]')) return;
      e.preventDefault();
      const text = find.q.value.trim();
      if (text.length >= 2) openBookingSearch(text);
    }, true);
    find.q.addEventListener('input', () => {
      clearTimeout(findTimer);
      const mine = ++findSeq;
      const q = find.q.value.trim();
      if (q.length < 2) { findList.hidden = true; return; }
      findTimer = setTimeout(async () => {
        if (find.q.value.trim() !== q || mine !== findSeq) return;
        const all = `<a href="#/bookings" data-booking-search><span class="avatar">${I.bookings}</span><span>دوّر على «${esc(q)}» في الحجوزات<br><span class="muted small">الكود الكامل لكل الأيام، والاسم أو الرقم للنهارده</span></span></a>`;
        findList.innerHTML = `${all}<p class="find__empty">ثواني…</p>`;
        findList.hidden = false;
        if (!SEE.customers.includes(role)) { findList.innerHTML = all; return; }
        try {
          const r = await LIVE.post('/customers/search', { text: q, limit: 8 });
          if (mine !== findSeq || find.q.value.trim() !== q) return;
          findList.innerHTML = all + r.customers.slice(0, 8).map((c) => `<a href="#/customer/${esc(c.id)}"><span class="avatar">${esc(initials(c.name))}</span><span>${esc(c.name)}<br><span class="muted small ltr">${esc(c.phone)}</span> <span class="muted small">· ${c.visits} زيارة</span></span></a>`).join('');
        } catch (er) {
          if (mine !== findSeq || find.q.value.trim() !== q) return;
          findList.innerHTML = `${all}<p class="find__empty">${esc(er.message)}</p>`;
        }
      }, 250);
    });
  }
  const demoAccount = (user) => (window.EH13_ACCOUNTS || []).find((x) => x.user === user);
  gate.addEventListener('submit', (e) => {
    e.preventDefault();
    if (LIVE) return;
    const a = demoAccount(gate.elements.user.value);
    if (!a) return;
    try { sessionStorage.setItem('eh13-crm', JSON.stringify({ user: a.user })); } catch { /* fine */ }
    open(a);
  });
  $('[data-out]').addEventListener('click', () => {
    if (LIVE) return;
    try { sessionStorage.removeItem('eh13-crm-role'); sessionStorage.setItem('eh13-crm', JSON.stringify({ user: '' })); } catch { /* fine */ }
    location.hash = '';
    location.reload();
  });
  let saved = null;
  try { saved = JSON.parse(sessionStorage.getItem('eh13-crm') || 'null'); } catch { /* private window: ask again */ }
  const again = demoAccount(saved ? saved.user : 'owner');
  if (LIVE) {
    let expired = false;
    try { expired = sessionStorage.getItem('eh13-crm-expired') === '1'; sessionStorage.removeItem('eh13-crm-expired'); } catch { /* fine */ }
    if (expired) { gateHelp.textContent = LIVE.WORDS.expired; focusLogin(); } else liveResume();
  }
  else if (again) open(again);
  else gate.elements.user.focus();
})();
