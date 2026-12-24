// The checkout: what happens after "كمّل الحجز". Three steps on a screen of their own: the visit's rules to agree to,
// the name and the WhatsApp number the confirmation goes to, and the deposit.
// The deposit is by Vodafone Cash only, for now (decision T42, the owner, 2026-12-21): the amount, the venue's wallet
// number to copy, the number the money is sent from (the WhatsApp number to start with; a Vodafone Cash transfer has
// no note for the booking code, so this is how staff find it), and a picture of the transfer. The venue checks the
// money arrived, then the confirmation goes out on WhatsApp: a picture alone proves nothing, it can be edited or sent
// twice.
//
// Two ways to run, by data-endpoint on the booking counter (booking.js):
// - Empty: a walk-through. Nothing is booked or sent, and the last step says so.
// - The API's base (docs/api/openapi.yaml): the step "بياناتكم" holds the slot (POST /bookings, with the six agreements
//   from the first step, an Idempotency-Key made once for each attempt, and the hidden field robots fill), the deposit
//   step counts the ten minutes down and sends the picture raw (POST /bookings/{code}/transfer?method=vodafone_cash,
//   with X-Booking-Token and X-Transfer-From), and the last step says the picture is with staff and the slot is held,
//   then asks GET /bookings/{code} every 20 seconds whether the money was found, and once confirmed every 60 seconds
//   (it may still be cancelled), only while the dialog is open and the page in view. The booking's code and secret
//   token are kept in this closure only: never in the address, localStorage or a cookie.
(() => {
  const sheet = document.querySelector('[data-checkout]');
  const form = document.querySelector('.counter');
  if (!sheet || !form || typeof sheet.showModal !== 'function') return;

  let deposit = +sheet.dataset.deposit || 300;
  const MAX_PROOF = 8 * 1024 * 1024;
  const POLL_MS = 20000;
  // A confirmed booking may still be cancelled: asked less often.
  const CONFIRMED_MS = 60000;
  const steps = [...sheet.querySelectorAll('[data-step]')];
  const marks = [...sheet.querySelectorAll('[data-mark]')];
  const $ = (selector) => sheet.querySelector(selector);
  const all = (selector) => sheet.querySelectorAll(selector);
  const helpOf = (name) => sheet.querySelector(`[data-step="${name}"] [data-step-help]`);
  const say = (name, text) => { const help = helpOf(name); if (help) help.textContent = text; };

  // The visit as the counter hands it over when there is a server (slot, team, price, clock); null in the walk-through.
  let live = null;
  // The one attempt at a booking: { slotId, teamSize, text (the request), key (its Idempotency-Key), hold (the answer, with
  // the secret token), sent (the picture is with staff) }.
  let attempt = null;
  let tick = 0;
  let poll = 0;
  let pollFailures = 0;

  const show = (name) => {
    steps.forEach((step) => { step.hidden = step.dataset.step !== name; });
    marks.forEach((mark) => {
      if (mark.dataset.mark === name) mark.setAttribute('aria-current', 'step');
      else mark.removeAttribute('aria-current');
    });
    const heading = sheet.querySelector(`[data-step="${name}"] h3`);
    if (heading) heading.focus();
  };

  const money = (n) => n.toLocaleString('en-US');
  const setDeposit = (n) => {
    deposit = n;
    all('[data-rule-deposit], [data-deposit-amount]').forEach((el) => { el.textContent = money(n); });
  };
  const goLabel = $('[data-go="pay"]').textContent;
  const sendLabel = $('[data-send-proof]').textContent;
  const RETRY = 'جرّبوا تاني';

  // The booking as the counter has it: the house, its age and size, and the line that sums up the pick.
  const open = (event) => {
    const house = form.elements.house.value;
    const panel = form.querySelector(`.house[data-house="${house}"]`);
    if (!panel) return;
    live = event && event.detail && event.detail.api ? event.detail : null;
    $('[data-checkout-pick]').textContent = (form.querySelector('[data-pick]') || {}).textContent || '';
    all('[data-rule-age]').forEach((el) => { el.textContent = panel.dataset.age || ''; });
    all('[data-rule-max]').forEach((el) => { el.textContent = panel.dataset.max || ''; });
    // Three to ten are counted as «لاعبين», eleven and up as «لاعب».
    all('[data-rule-players]').forEach((el) => { el.textContent = +panel.dataset.max <= 10 ? 'لاعبين' : 'لاعب'; });
    all('[data-rule-tomb]').forEach((el) => { el.hidden = house !== 'tomb'; });
    setDeposit(live && live.deposit ? live.deposit : +sheet.dataset.deposit || 300);
    steps.forEach((step) => {
      const help = step.querySelector('[data-step-help]');
      if (help) help.textContent = '';
      const row = step.querySelector('[data-fail]');
      if (row) row.hidden = true;
    });
    $('[data-go="pay"]').textContent = goLabel;
    $('[data-send-proof]').textContent = sendLabel;
    $('[data-send-proof]').disabled = false;
    $('[data-done-preview]').hidden = Boolean(live);
    $('[data-anew]').hidden = true;
    sheet.showModal();
    // A picture already with staff for this very pick: the visitor looks at where it stands, and starts nothing twice.
    // One that was cancelled, or ran out, is not opened again: the same pick is a new booking. But when its money may be
    // with the venue, what became of it and its code come first, with a button for the new one: nobody pays twice unasked.
    if (live && attempt && attempt.sent && attempt.slotId === live.slotId && attempt.teamSize === live.teamSize) {
      if (off(attempt.kind)) {
        if (!owed(attempt)) { anew(); return; }
        attempt.back = true;
        showDone(attempt.kind);
        if (!attempt.over) schedule(0);
        return;
      }
      // The cancel may not have been heard of yet: ask first.
      attempt.again = true;
      showDone(attempt.kind || 'checking');
      const line = $('[data-done-status]');
      line.textContent = 'بنشوف حالة الحجز…';
      line.hidden = false;
      clearTimeout(poll);
      lookup();
      return;
    }
    show('rules');
  };
  document.addEventListener('checkout', open);
  const off = (kind) => ['transfer_not_found', 'venue', 'customer', 'cancelled', 'expired'].includes(kind);
  const owed = (a) => Boolean(a.paid || a.checking || a.kind === 'venue');
  const anew = () => {
    const { code } = attempt.hold;
    attempt = null;
    clearTimeout(poll);
    $('[data-done-status]').hidden = true;
    // Said at the top of the step, where the eye is.
    const note = $('[data-anew]');
    note.replaceChildren('الحجز اللي فات على الميعاد ده (كود ', Object.assign(document.createElement('bdi'), { textContent: code }), ') اتلغى، وده حجز جديد. لو كنتوا حوّلتوا فلوس، كلمونا على واتساب قبل ما تحوّلوا تاني.');
    note.hidden = false;
    show('rules');
  };
  $('[data-checkout-close]').addEventListener('click', () => sheet.close());
  // Whatever way the dialog closes (its button, Escape), the clocks it started stop, and the counter looks at the times
  // again: the visitor's own hold shows there.
  sheet.addEventListener('close', () => {
    clearInterval(tick);
    clearTimeout(poll);
    if (live && attempt && attempt.hold) document.dispatchEvent(new CustomEvent('counter:refresh'));
  });

  // An Egyptian mobile number, written any common way: 01012345678, +20 101 234 5678, 0020..., in either kind of digits.
  const mobile = (text) => {
    const digits = text.replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) & 15)).replace(/[\s\-()]/g, '').replace(/^(\+|00)20/, '0');
    return /^01[0125]\d{8}$/.test(digits) ? digits : null;
  };

  const checks = {
    you: () => {
      if (!sheet.querySelector('[name="agree-rules"]').checked) return ['rules', 'لازم توافقوا على التعليمات وقواعد الأمان عشان تحجزوا.'];
      if (!sheet.querySelector('[name="agree-age"]').checked) return ['rules', 'لازم كل اللي جايين يكونوا في السن المطلوب للبيت ده.'];
      return null;
    },
    pay: () => {
      const name = $('#co-name');
      if (name.value.trim().length < 2) { name.focus(); return ['you', 'اكتبوا اسم اللي بيحجز.']; }
      if (!mobile($('#co-phone').value)) { $('#co-phone').focus(); return ['you', 'اكتبوا رقم موبايل مصري عليه واتساب، زي 01012345678.']; }
      // The transfer most often comes from the same phone: start with that number, and keep one typed by hand.
      const from = $('#co-from');
      if (!from.dataset.typed) from.value = mobile($('#co-phone').value);
      return null;
    },
  };
  $('#co-from').addEventListener('input', (event) => { event.target.dataset.typed = '1'; });
  all('[data-go]').forEach((button) => button.addEventListener('click', () => {
    const to = button.dataset.go;
    const problem = checks[to] && checks[to]();
    if (problem) { say(problem[0], problem[1]); return; }
    clearFail(button.closest('[data-step]').dataset.step);
    if (to === 'pay' && live) { reserve(button); return; }
    show(to);
  }));

  const finish = (title, text) => {
    $('[data-done-title]').textContent = title;
    $('[data-done-text]').textContent = text;
    const whatsapp = $('[data-done-whatsapp]');
    whatsapp.href = `https://wa.me/${form.dataset.whatsapp || '201118881054'}`;
    show('done');
  };

  // The venue's number, copied for the wallet app. A copy the browser refuses leaves the number selected instead.
  const to = $('[data-transfer-to]');
  const copy = $('[data-copy-to]');
  copy.addEventListener('click', async () => {
    // With the server, a number that is still the page's blank (the venue's own is not in yet) is not worth copying.
    if (live && to.classList.contains('fill')) { say('pay', 'رقم فودافون كاش بتاع المكان لسه مش متسجل. كلمونا على واتساب.'); return; }
    const number = to.textContent.trim();
    try {
      await navigator.clipboard.writeText(number);
      copy.textContent = 'اتنسخ';
      setTimeout(() => { copy.textContent = 'انسخ الرقم'; }, 2000);
    } catch {
      getSelection().selectAllChildren(to);
    }
  });

  // The picture of the transfer: an image, not too large, shown back before it is sent.
  const proof = $('#co-proof');
  const preview = $('[data-proof-preview]');
  const KINDS = ['image/jpeg', 'image/png', 'image/webp'];
  proof.addEventListener('change', () => {
    const file = proof.files[0];
    say('pay', '');
    const old = preview.querySelector('img');
    if (old) { URL.revokeObjectURL(old.src); old.remove(); }
    preview.hidden = true;
    if (!file) return;
    if (!file.type.startsWith('image/')) { say('pay', 'ارفعوا صورة (سكرين شوت التحويل).'); proof.value = ''; return; }
    // The server reads the picture's own bytes and takes JPG, PNG and WebP; a phone's own HEIC is turned away there too,
    // so the visitor hears it now, not after the wait.
    if (live && file.type && !KINDS.includes(file.type)) { say('pay', 'الصورة لازم تكون JPG أو PNG أو WebP: خدوا سكرين شوت عادي للتحويل وارفعوه.'); proof.value = ''; return; }
    if (file.size > MAX_PROOF) { say('pay', 'الصورة كبيرة زيادة: ارفعوا سكرين شوت أصغر من 8 ميجا.'); proof.value = ''; return; }
    const picture = Object.assign(document.createElement('img'), { src: URL.createObjectURL(file), alt: 'صورة التحويل اللي اخترتوها' });
    preview.append(picture);
    preview.hidden = false;
    $('[data-proof-label]').textContent = 'غيّروا الصورة';
  });
  $('[data-send-proof]').addEventListener('click', (event) => {
    if (!mobile($('#co-from').value)) { say('pay', 'اكتبوا الرقم اللي حوّلتوا منه، زي 01012345678.'); $('#co-from').focus(); return; }
    if (!proof.files[0]) { say('pay', 'ارفعوا سكرين شوت التحويل الأول.'); proof.focus(); return; }
    if (live) { upload(event.currentTarget, proof.files[0], mobile($('#co-from').value)); return; }
    finish(
      'استلام صورة التحويل',
      `في الموقع الحقيقي: على طول بتوصلكم رسالة على واتساب على ${mobile($('#co-phone').value)} إن صورة التحويل وصلت، والميعاد بيفضل محجوز لكم. وأول ما المكان يلاقي التحويل من ${mobile($('#co-from').value)} على فودافون كاش، بتوصلكم رسالة تأكيد الحجز.`,
    );
  });
  // Closing keeps what was typed, so a visitor who looks back at the times does not start again.

  // ---- With the server ----

  const uuid = () => {
    if (crypto.randomUUID) return crypto.randomUUID();
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  };
  const nowMs = () => Date.now() + ((live && live.offset) || 0);

  // The answer as { ok, status, data }. A request that cannot reach the server (or takes too long) throws.
  const call = async (path, init = {}, ms = 15000) => {
    const res = await fetch(live.api + path, { ...init, signal: AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined });
    let data = null;
    try { data = await res.json(); } catch { /* an answer that is not JSON is a server problem */ }
    return { ok: res.ok, status: res.status, data };
  };

  // A button while its request is out: its words say so, and it takes no second tap.
  const busy = (button, text) => {
    button.dataset.label = button.textContent;
    button.textContent = text;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
  };
  const idle = (button, text) => {
    button.textContent = text || button.dataset.label || button.textContent;
    button.disabled = false;
    button.removeAttribute('aria-busy');
  };

  // What the visitor wished for, as the counter's WhatsApp message words it: for when the server cannot be reached.
  const wa = (text) => `https://wa.me/${form.dataset.whatsapp || '201118881054'}?text=${encodeURIComponent(text)}`;
  const chat = (extra = '') => {
    const pick = $('[data-checkout-pick]').textContent;
    const text = [`عايزين نحجز ${pick}، وعددنا ${live ? live.teamSize : ''}.`, live && live.area ? `ساكنين في ${live.area}.` : '', extra].filter(Boolean).join(' ');
    return wa(text);
  };
  // The message sits under the step's buttons, which can be below what the dialog shows on a phone: bring it into view.
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const reveal = (step) => {
    const row = failRow(step);
    const target = row && !row.hidden ? row : helpOf(step);
    if (target) target.scrollIntoView({ block: 'nearest', behavior: still ? 'auto' : 'smooth' });
  };
  const failRow = (step) => sheet.querySelector(`[data-step="${step}"] [data-fail]`);
  const clearFail = (step) => {
    say(step, '');
    const row = failRow(step);
    if (row) row.hidden = true;
  };
  // A failure in the step's own help line, with the way out it can offer: other times, or WhatsApp with the pick written.
  const fail = (step, text, { times = false, whatsapp = false } = {}) => {
    say(step, text);
    const row = failRow(step);
    if (!row) { reveal(step); return; }
    row.querySelector('[data-to-times]').hidden = !times;
    const link = row.querySelector('[data-fail-whatsapp]');
    link.hidden = !whatsapp;
    if (whatsapp) link.href = chat(attempt && attempt.hold ? `كود الحجز ${attempt.hold.code}.` : '');
    row.hidden = !(times || whatsapp);
    reveal(step);
  };
  all('[data-to-times]').forEach((button) => button.addEventListener('click', () => {
    sheet.close();
    document.dispatchEvent(new CustomEvent('counter:refresh', { detail: { focus: true, message: 'اختاروا ميعاد تاني.' } }));
  }));

  const NET = 'مش قادرين نوصل للحجز دلوقتي. جرّبوا تاني، أو ابعتوا اختياركم على واتساب.';
  const HOLD_GONE = () => `الحجز خلص وقته: الميعاد بيتحجز ${(live && live.holdMinutes) || 10} دقايق بس لحد ما صورة التحويل توصل. اختاروا الميعاد تاني.`;

  // The hold is over: the same pick again is a new request under a new key, or the server would answer with the old booking.
  const drop = () => {
    if (!attempt) return;
    attempt.hold = null;
    attempt.dead = true;
  };

  // What the server refused with, in the step it belongs to. Returns the words for the same button if it may try again
  // ("جرّبوا تاني", or the price's own), or null if what it asked for is over and the button goes back to its own words.
  const refused = (step, res) => {
    const error = (res.data && res.data.error) || {};
    const code = error.code || '';
    const field = error.field || '';
    const own = error.message;
    if (code === 'slot_taken') {
      fail(step, 'الميعاد ده لسه حد حجزه. اختاروا ميعاد تاني.', { times: true });
      document.dispatchEvent(new CustomEvent('counter:refresh'));
      return null;
    }
    if (code === 'slot_closed' || code === 'slot_not_found') {
      fail(step, own || 'الميعاد ده مبقاش متاح للحجز أونلاين. اختاروا ميعاد تاني أو كلمونا واتساب.', { times: true, whatsapp: true });
      document.dispatchEvent(new CustomEvent('counter:refresh'));
      return null;
    }
    if (code === 'hold_expired') {
      drop();
      clearInterval(tick);
      fail(step, HOLD_GONE(), { times: true });
      document.dispatchEvent(new CustomEvent('counter:refresh'));
      return null;
    }
    if (code === 'price_changed') {
      const quote = error.quote;
      if (quote) {
        live.expectedTotal = quote.total;
        live.perPerson = quote.perPerson / 100;
        setDeposit(quote.deposit / 100);
        say(step, `السعر اتغير من ساعة ما فتحتوا الصفحة. الإجمالي دلوقتي ${money(quote.total / 100)} جنيه (${money(quote.perPerson / 100)} للفرد)، والعربون ${money(quote.deposit / 100)} جنيه. لو موافقين دوسوا الزرار تاني.`);
        reveal(step);
        document.dispatchEvent(new CustomEvent('counter:price'));
      } else {
        say(step, 'السعر اتغير من ساعة ما فتحتوا الصفحة. اقفلوا الصفحة دي وافتحوها تاني.');
      }
      return 'موافقين على السعر، كمّلوا';
    }
    // The venue paused the site's booking while this was open: the counter takes a fresh look and says so too.
    if (code === 'booking_paused') {
      fail(step, own || 'الحجز من الموقع واقف دلوقتي. احجزوا معانا على واتساب.', { whatsapp: true });
      document.dispatchEvent(new CustomEvent('counter:refresh'));
      return null;
    }
    if (code === 'too_many_holds') {
      fail(step, own || 'عندكم حجوزات كتير لسه مستنية العربون. اتمّوا واحد منها أو استنوا شوية، أو كلمونا واتساب.', { whatsapp: true });
      return null;
    }
    if (code === 'rate_limited' || res.status === 429) {
      // The server's words say what to do (for a picture, that WhatsApp takes it too).
      fail(step, own || 'طلبات كتير ورا بعض. استنوا دقيقة وجرّبوا تاني.', { whatsapp: Boolean(own) });
      return RETRY;
    }
    if (code === 'team_size_needs_staff' || code === 'invalid_team_size') {
      fail(step, own || 'عدد الفريق ده بيتحجز مع الفريق على واتساب.', { whatsapp: true });
      return null;
    }
    if (code === 'turnstile_failed') {
      fail(step, 'ما قدرناش نتأكد إنكم مش روبوت. جرّبوا تاني.');
      return RETRY;
    }
    if (code === 'payment_unavailable') {
      fail(step, own || 'رفع صورة التحويل مش شغال دلوقتي. ابعتوها لنا على واتساب.', { whatsapp: true });
      return RETRY;
    }
    if (res.status === 413 || field === 'picture') {
      fail('pay', own || 'الصورة كبيرة زيادة: ارفعوا سكرين شوت أصغر من 8 ميجا.');
      return null;
    }
    if (field === 'sender') {
      fail('pay', own || 'اكتبوا رقم المحفظة اللي حوّلتوا منها، زي 01012345678.');
      return null;
    }
    if (field === 'consents') {
      show('rules');
      fail('rules', own || 'لازم توافقوا على التعليمات وقواعد الأمان عشان تحجزوا.');
      return null;
    }
    if (field.startsWith('customer')) {
      show('you');
      fail('you', own || 'راجعوا الاسم ورقم الموبايل.');
      return null;
    }
    if (res.status === 404 || code === 'not_found') {
      drop();
      clearInterval(tick);
      fail(step, 'مش لاقيين الحجز ده، ممكن يكون وقته خلص. اختاروا الميعاد تاني، أو كلمونا واتساب.', { times: true, whatsapp: true });
      return null;
    }
    if (code === 'invalid_transition') {
      // The booking moved on (cancelled or closed): the next try at this time is a new one.
      if (attempt) attempt.dead = true;
      fail(step, own || 'الحجز ده مش مستني عربون دلوقتي، ممكن يكون اتأكد أو اتقفل. شوفوا حالته أو كلمونا واتساب.', { whatsapp: true });
      return null;
    }
    // A server that is down or answers with something that is not ours: say so, offer the way around.
    fail(step, res.status >= 500 || !res.data ? 'حصلت مشكلة عندنا. جرّبوا تاني بعد شوية، أو كلمونا واتساب.' : own || NET, { whatsapp: true });
    return RETRY;
  };

  const attribution = () => {
    const query = new URLSearchParams(location.search);
    const out = {};
    [['utm_source', 'utmSource'], ['utm_medium', 'utmMedium'], ['utm_campaign', 'utmCampaign'], ['utm_content', 'utmContent'], ['fbclid', 'fbclid'], ['ttclid', 'ttclid'], ['gclid', 'gclid']].forEach(([from, key]) => {
      const value = query.get(from);
      if (value) out[key] = value.slice(0, 200);
    });
    if (!Object.keys(out).length) return undefined;
    out.landingPath = location.pathname;
    return out;
  };

  // The request that holds the slot. The six agreements: the first box stands for the terms, the privacy policy and the
  // safety rules; the second for the age (and a guardian); filming and offers are each their own, and optional.
  const request = () => {
    const rules = sheet.querySelector('[name="agree-rules"]').checked;
    return {
      slotId: live.slotId,
      teamSize: live.teamSize,
      expectedTotal: live.expectedTotal,
      customer: { name: $('#co-name').value.trim(), phone: mobile($('#co-phone').value), ...(live.area ? { area: live.area } : {}) },
      consents: {
        terms: rules,
        privacy: rules,
        safetyWaiver: rules,
        ageAndGuardian: sheet.querySelector('[name="agree-age"]').checked,
        filming: sheet.querySelector('[name="agree-filming"]').checked,
        marketing: sheet.querySelector('[name="agree-offers"]').checked,
      },
      attribution: attribution(),
      website: $('[name="website"]').value,
    };
  };

  const heldUntil = () => (attempt && attempt.hold ? Date.parse(attempt.hold.holdExpiresAt) : 0);
  const stillHeld = () => attempt && attempt.hold && !attempt.dead && (attempt.sent || heldUntil() > nowMs());

  // The countdown of the hold. One line of text changes once a second; nothing else on the page is touched or measured.
  const holdLine = $('[data-hold]');
  const drawHold = () => {
    const left = Math.ceil((heldUntil() - nowMs()) / 1000);
    if (left <= 0) {
      clearInterval(tick);
      holdLine.hidden = true;
      drop();
      $('[data-send-proof]').disabled = true;
      fail('pay', HOLD_GONE(), { times: true });
      document.dispatchEvent(new CustomEvent('counter:refresh'));
      return;
    }
    holdLine.textContent = `الميعاد محجوز لكم ${String(Math.floor(left / 60)).padStart(2, '0')}:${String(left % 60).padStart(2, '0')} دقيقة تانية.`;
  };
  const enterPay = () => {
    const { quote } = attempt.hold;
    setDeposit(quote.deposit / 100);
    clearInterval(tick);
    holdLine.hidden = Boolean(attempt.sent);
    $('[data-send-proof]').disabled = false;
    if (!attempt.sent) {
      drawHold();
      tick = setInterval(drawHold, 1000);
    }
    show('pay');
  };

  // From "بياناتكم" to the deposit: hold the slot.
  const reserve = async (button) => {
    const body = request();
    const text = JSON.stringify(body);
    // A hold of theirs for this very pick still stands: with the same details they go on; with other details the server
    // has no way to let it go, so they wait it out (or write to us).
    if (attempt && attempt.slotId === live.slotId && attempt.teamSize === live.teamSize && stillHeld()) {
      if (attempt.text === text) { enterPay(); return; }
      fail('you', 'الميعاد ده محجوز لكم بالبيانات اللي فاتت. كمّلوا بيها، أو استنوا لحد ما الحجز المؤقت يخلص وغيّروا، أو كلمونا واتساب.', { whatsapp: true });
      return;
    }
    // A request that did not get through is sent again under the same key, so it can never be booked twice; any change
    // is a new request with a new key.
    if (!attempt || attempt.dead || attempt.hold || attempt.text !== text || attempt.slotId !== live.slotId) {
      attempt = { slotId: live.slotId, teamSize: live.teamSize, text, key: uuid(), hold: null, sent: null };
    }
    busy(button, 'بنحجز الميعاد…');
    let res;
    try {
      res = await call('/bookings', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': attempt.key }, body: attempt.text });
    } catch {
      fail('you', NET, { whatsapp: true });
      idle(button, RETRY);
      return;
    }
    if (res.status === 201 && res.data && res.data.code && res.data.token) {
      attempt.hold = res.data;
      idle(button, goLabel);
      document.dispatchEvent(new CustomEvent('counter:hold', { detail: { slotId: live.slotId, until: heldUntil() } }));
      enterPay();
      return;
    }
    // A refusal is final for this request; the next press is a new one (a new key), unless it was a server problem.
    const again = refused('you', res);
    if (!again) attempt = null;
    idle(button, again || goLabel);
  };

  // From the deposit to staff: the picture, raw, with the booking's secret and the wallet it came from.
  const upload = async (button, file, from) => {
    if (!stillHeld()) { fail('pay', HOLD_GONE(), { times: true }); return; }
    clearFail('pay');
    busy(button, 'بنرفع الصورة…');
    let res;
    try {
      res = await call(
        `/bookings/${encodeURIComponent(attempt.hold.code)}/transfer?method=vodafone_cash`,
        { method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-Booking-Token': attempt.hold.token, 'X-Transfer-From': from }, body: file },
        60000,
      );
    } catch {
      fail('pay', 'الصورة ما وصلتش: النت قطع أو السيرفر مش بيرد. جرّبوا تاني، أو ابعتوا الصورة على واتساب.', { whatsapp: true });
      idle(button, RETRY);
      return;
    }
    if (res.status === 202) {
      idle(button, sendLabel);
      attempt.sent = { from, phone: mobile($('#co-phone').value) };
      clearInterval(tick);
      document.dispatchEvent(new CustomEvent('counter:hold', { detail: { slotId: attempt.slotId, until: Infinity } }));
      showDone('checking');
      schedule(POLL_MS);
      return;
    }
    idle(button, refused('pay', res) || sendLabel);
  };

  // ---- Where the booking stands ----

  // Nothing more can change: a completed or missed visit, a hold that ran out, a cancel with no transfer still looked for.
  const ending = (status) => ['completed', 'no_show', 'cancelled', 'expired'].includes(status);
  const WORDS = {
    checking: ['صورة التحويل وصلت', (a) => `الميعاد محجوز لكم، والفريق بيدوّر على التحويل من ${a.sent.from} على فودافون كاش. أول ما نلاقيه بنبعتلكم تأكيد الحجز على واتساب على ${a.sent.phone}.`],
    confirmed: ['الحجز اتأكد', () => 'التحويل وصل واتأكد حجزكم. تعالوا قبل ميعادكم بـ 15 دقيقة، والباقي في المكان.'],
    // Why it was cancelled (cancelReason). With the venue's or the visitor's own cancel the money may still be looked for.
    transfer_not_found: ['ما لقيناش التحويل', (a) => `ما لقيناش التحويل من ${a.sent.from} والميعاد اتفتح تاني. لو حوّلتوا فعلاً، كلمونا على واتساب ومعاكم كود الحجز.`],
    venue: ['المكان لغى الحجز', (a) => `إحنا آسفين: المكان هو اللي لغى الميعاد ده. ${a.checking ? `لسه بندوّر على التحويل من ${a.sent.from}، ولما نلاقيه` : a.paid ? 'العربون وصلنا:' : 'لو العربون وصلنا،'} تختاروا ميعاد تاني أو يرجعلكم العربون كامل خلال 7 أيام. كلمونا على واتساب ومعاكم كود الحجز.`],
    customer: ['الحجز اتلغى', (a) => `الحجز اتلغى بناءً على طلبكم، والعربون ما بيرجعش زي ما هو في التعليمات. ${a.checking ? `لسه بندوّر على التحويل من ${a.sent.from}. ` : ''}لو عندكم أي سؤال، كلمونا على واتساب ومعاكم كود الحجز.`],
    cancelled: ['الحجز اتلغى', () => 'كلمونا على واتساب ومعاكم كود الحجز، ونقولكم التفاصيل.'],
    closed: ['الحجز اتقفل', () => 'لو عندكم أي سؤال، كلمونا على واتساب ومعاكم كود الحجز.'],
    expired: ['الحجز خلص وقته', () => 'الميعاد اتفتح تاني. لو حوّلتوا فلوس، كلمونا على واتساب ومعاكم كود الحجز.'],
  };
  // What the WhatsApp button writes for a booking that is off: it is about that booking, not a new one.
  const ABOUT = { transfer_not_found: 'اتلغى', venue: 'اتلغى', customer: 'اتلغى', cancelled: 'اتلغى', closed: 'اتقفل', expired: 'خلص وقته' };
  const doneStep = $('[data-step="done"]');
  const showDone = (kind) => {
    const changed = attempt.kind !== kind;
    attempt.kind = kind;
    if (kind === 'confirmed') attempt.paid = true;
    const [title, text] = WORDS[kind];
    $('[data-done-title]').textContent = title;
    $('[data-done-text]').textContent = text(attempt);
    const code = $('[data-done-code]');
    code.textContent = 'كود حجزكم: ';
    code.append(Object.assign(document.createElement('bdi'), { textContent: attempt.hold.code }));
    code.hidden = false;
    $('[data-done-refresh]').hidden = kind !== 'checking' && !attempt.checking;
    $('[data-done-anew]').hidden = !(attempt.back && off(kind));
    const whatsapp = $('[data-done-whatsapp]');
    whatsapp.textContent = 'كلمونا على واتساب';
    whatsapp.href = ABOUT[kind]
      ? wa(`بنسأل عن حجزنا اللي ${ABOUT[kind]}، كود ${attempt.hold.code} (${$('[data-checkout-pick]').textContent}).`)
      : chat(`كود الحجز ${attempt.hold.code}.`);
    // The page moves its focus when it comes to this step or its news changes, not each time the status is read again.
    if (doneStep.hidden || changed) show('done');
  };

  const lookup = async (button) => {
    const asked = attempt;
    if (!asked || !asked.sent || !sheet.open || doneStep.hidden) return;
    const line = $('[data-done-status]');
    if (button) busy(button, 'بنشوف…');
    let res = null;
    try {
      res = await call(`/bookings/${encodeURIComponent(asked.hold.code)}`, { headers: { 'X-Booking-Token': asked.hold.token, Accept: 'application/json' } });
    } catch { /* told below */ }
    if (button) idle(button);
    // An answer that comes after the dialog closed, or about another attempt, starts no clock again.
    if (asked !== attempt || !sheet.open || doneStep.hidden) return;
    if (res && res.ok && res.data && res.data.status) {
      pollFailures = 0;
      line.hidden = true;
      const { status } = res.data;
      const reason = res.data.cancelReason;
      const kind = ['confirmed', 'checked_in', 'completed'].includes(status) ? 'confirmed'
        : status === 'cancelled' ? (['transfer_not_found', 'venue', 'customer'].includes(reason) ? reason : 'cancelled')
          : status === 'expired' ? 'expired' : status === 'no_show' ? 'closed' : 'checking';
      asked.checking = status === 'cancelled' && res.data.transferChecking === true;
      asked.over = ending(status) && !asked.checking;
      // Picked again, and the booking that was here is off: a new one starts, or is offered under the old one's end.
      if (asked.again && off(kind)) {
        if (!owed({ ...asked, kind })) { anew(); return; }
        asked.back = true;
      }
      asked.again = false;
      showDone(kind);
    } else {
      pollFailures += 1;
      line.textContent = 'مش قادرين نحدّث حالة الحجز دلوقتي. هنجرّب تاني، أو دوسوا الزرار.';
      line.hidden = false;
      $('[data-done-refresh]').hidden = false;
    }
    if (!asked.over) schedule(nextAsk());
  };
  const nextAsk = () => Math.min((attempt.kind === 'confirmed' ? CONFIRMED_MS : POLL_MS) * 2 ** Math.min(pollFailures, 3), 160000);
  // Gently: never while the tab is hidden, slower after a failure, and it stops when the dialog closes.
  const schedule = (ms) => {
    clearTimeout(poll);
    poll = setTimeout(() => { if (document.hidden) schedule(nextAsk()); else lookup(); }, ms);
  };
  $('[data-done-refresh]').addEventListener('click', (event) => { clearTimeout(poll); lookup(event.currentTarget); });
  $('[data-done-anew]').addEventListener('click', anew);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && live && attempt && attempt.sent && !attempt.over && sheet.open && !doneStep.hidden) schedule(0);
  });
})();
