// A player signs through the invitation in the fragment. The demo never calls the API.
(() => {
  const $ = (selector) => document.querySelector(selector);
  const form = $('[data-form]');
  const field = (name) => form.elements.namedItem(name);
  const status = $('[data-status]');
  const error = $('[data-error]');
  const submit = $('[data-submit]');
  const retryPreview = $('[data-retry-preview]');
  const done = $('[data-done]');
  // The API base as the panel reads it (crm/live.js): the build fills data-api; a developer's machine says ?api=local.
  const attr = String(document.body.dataset.api || '').trim().replace(/\/+$/, '');
  const local = location.hostname === 'localhost' && new URLSearchParams(location.search).get('api') === 'local';
  const base = /^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(attr) ? attr : local ? 'http://localhost:8010/api/v1' : '';
  const dateTime = new Intl.DateTimeFormat('ar-EG-u-nu-latn', {
    dateStyle: 'full', timeStyle: 'short', timeZone: 'Africa/Cairo',
  });
  const number = new Intl.NumberFormat('ar-EG-u-nu-latn');
  const unavailable = 'لينك الإقرار مش متاح. راجع الاستقبال عشان يطلع لك لينك جديد.';
  const tryAgain = 'حصلت مشكلة في الاتصال. جرّب تاني.';
  const digits = (text) => text.replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) & 15));
  const calendar = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' });
  const MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
  const option = (value, text) => new Option(text, value);
  field('birthDay').append(...Array.from({ length: 31 }, (_, i) => option(i + 1, i + 1)));
  field('birthMonth').append(...MONTHS.map((name, i) => option(i + 1, `${i + 1} · ${name}`)));

  let controller;
  let preview;
  let token;
  let demo;
  let pending;

  // The visit's working day in Cairo: a start before noon belongs to the evening before.
  const visitDay = () => {
    const start = preview?.startsAt ? Date.parse(preview.startsAt) - 12 * 36e5 : Date.now();
    return calendar.format(new Date(start)).split('-').map(Number);
  };
  const birthYear = () => {
    const text = digits(field('birthYear').value.trim());
    const year = /^\d{4}$/.test(text) ? Number(text) : 0;
    return year >= 1900 && year <= visitDay()[0] ? year : null;
  };
  // With the day and month the age is exact; with the year alone it counts the younger of the two it could be.
  const ageValue = () => {
    const year = birthYear();
    if (year === null) return null;
    const [y, m, d] = visitDay();
    const month = Number(field('birthMonth').value);
    const day = Number(field('birthDay').value);
    if (!month || !day) return y - year - 1;
    return y - year - (m < month || (m === month && d < day) ? 1 : 0);
  };

  function syncAge() {
    const age = ageValue();
    const minor = age !== null && age < 18;
    $('[data-guardian]').hidden = !minor;
    for (const name of ['guardian', 'guardianSignature', 'guardianAgrees']) {
      const input = field(name);
      input.disabled = !minor;
      if (!minor) { if (input.type === 'checkbox') input.checked = false; else input.value = ''; }
    }
    $('[data-phone-optional]').hidden = !minor;
    const allowMarketing = age !== null && age >= 18;
    field('marketing').disabled = !allowMarketing;
    if (!allowMarketing) field('marketing').checked = false;
    $('#marketing-note').hidden = !minor;
  }

  function lock(locked) {
    for (const group of form.querySelectorAll('[data-fields]')) group.disabled = locked;
    field('signature').disabled = locked;
    syncAge();
  }

  function reset() {
    form.reset();
    // Explicitly clear editable values, including any browser autofill.
    for (const input of form.querySelectorAll('input, select')) {
      if (input.type === 'checkbox' || input.type === 'radio') input.checked = false;
      else input.value = '';
    }
    pending = null;
    lock(false);
    clearError();
    submit.disabled = false;
    submit.textContent = 'وقّع الإقرار';
  }

  async function post(path, payload, signal) {
    // Given up after 20 seconds, so a line that hangs offers the retry too.
    const giveUp = new AbortController();
    const stop = () => giveUp.abort();
    signal.addEventListener('abort', stop);
    const timer = setTimeout(stop, 20000);
    try {
      const response = await fetch(`${base || '/api/v1'}/participation/${path}`, {
        method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify(payload), signal: giveUp.signal, credentials: 'omit', cache: 'no-store',
        referrerPolicy: 'no-referrer', redirect: 'error',
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw Object.assign(new Error('Participation request failed'), {
        status: response.status, code: data?.error?.code, field: data?.error?.field,
      });
      return data;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
    }
  }

  const listItem = (text) => {
    const item = document.createElement('li');
    item.textContent = text;
    return item;
  };

  const drawCapacity = () => { $('[data-capacity]').textContent = `باقي ${number.format(preview.remaining)} من ${number.format(preview.teamSize)} إقرارات للفريق.`; };

  async function load(notice = '', focusForm = false) {
    controller?.abort();
    controller = new AbortController();
    const signal = controller.signal;
    preview = null;
    const fragment = new URLSearchParams(location.hash.slice(1));
    token = fragment.get('token');
    demo = !base && !fragment.has('token');
    $('[data-demo]').hidden = !demo;
    form.hidden = true;
    done.hidden = true;
    $('[data-trip]').hidden = true;
    retryPreview.hidden = true;
    reset();

    if (!demo && !token) {
      status.textContent = 'افتح لينك الإقرار الخاص بفريقك أو اطلبه من الاستقبال.';
      return;
    }
    status.textContent = 'ثواني… بنفتح الإقرار.';
    try {
      const data = demo ? window.EH13_CRM.waiver(new URLSearchParams(location.search).get('b')) : await post('preview', { token }, signal);
      if (signal.aborted) return;
      const terms = data?.terms;
      if (typeof data?.house !== 'string' || typeof terms?.intro !== 'string' || typeof terms.privacy !== 'string'
          || !Array.isArray(terms.clauses) || !terms.clauses.length || !terms.clauses.every((c) => typeof c === 'string')
          || !Array.isArray(terms.rules) || !terms.rules.length || !terms.rules.every((group) => typeof group?.title === 'string'
            && Array.isArray(group.items) && group.items.length && group.items.every((i) => typeof i === 'string'))
          || !Number.isInteger(data.teamSize) || !Number.isInteger(data.remaining)
          || !Number.isInteger(data.minAge) || data.version == null
          || (!demo && !Number.isFinite(Date.parse(data.startsAt)))) throw new Error('Invalid preview');
      preview = data;
      $('[data-house]').textContent = data.house;
      $('[data-start]').textContent = data.startsAt ? `${dateTime.format(new Date(data.startsAt))} بتوقيت القاهرة` : '';
      drawCapacity();
      $('[data-trip]').hidden = false;
      if (data.remaining <= 0) {
        status.textContent = 'كل أفراد الفريق وقّعوا الإقرار.';
        if (focusForm) status.focus();
        return;
      }
      $('[data-intro]').textContent = terms.intro;
      $('[data-clauses]').replaceChildren(...terms.clauses.map(listItem));
      $('[data-rules]').replaceChildren(...terms.rules.map((group) => {
        const section = document.createElement('section');
        const title = document.createElement('h3');
        title.textContent = group.title;
        const list = document.createElement('ul');
        list.append(...group.items.map(listItem));
        section.append(title, list);
        return section;
      }));
      $('[data-privacy]').textContent = terms.privacy;
      $('#min-age').textContent = `أقل سن للبيت ${number.format(data.minAge)} سنة.`;
      status.textContent = notice;
      form.hidden = false;
      if (focusForm) field('name').focus();
    } catch (e) {
      if (signal.aborted) return;
      const closed = [400, 403, 404, 410, 422].includes(e.status);
      status.textContent = closed ? unavailable : tryAgain;
      retryPreview.hidden = closed;
      if (focusForm) status.focus();
    }
  }

  // The error stands beside the question it is about; with no question (a connection, a limit), above the button.
  let marked = null;
  const named = (name) => form.querySelector(`[name="${name}"]`);
  function clearError() {
    error.textContent = '';
    marked?.removeAttribute('aria-invalid');
    marked = null;
    submit.before(error);
  }
  const fail = (message, input) => {
    clearError();
    const host = input?.closest('[data-q]');
    host?.append(error);
    error.textContent = message;
    if (!input) { error.scrollIntoView({ block: 'nearest' }); return; }
    marked = input;
    input.setAttribute('aria-invalid', 'true');
    input.focus({ preventScroll: true });
    (host || input).scrollIntoView({ block: 'center' });
  };

  const askDay = 'اكتب يوم وشهر ميلادك عشان نتأكد من السن.';

  // crypto.randomUUID is missing on older phones (and off https).
  function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    return hex.replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5');
  }

  function payload() {
    const name = field('name').value.trim();
    const year = birthYear();
    const month = Number(field('birthMonth').value);
    const day = Number(field('birthDay').value);
    const age = ageValue();
    const minor = age !== null && age < 18;
    const phone = digits(field('phone').value.trim());
    const signature = field('signature').value.trim();
    const guardian = field('guardian').value.trim();
    const guardianSignature = field('guardianSignature').value.trim();
    const fearLevel = field('fearLevel').value;
    const touch = field('touch').value;
    if (name.length < 2) return fail('اكتب اسمك.', field('name'));
    if (year === null) return fail('اكتب سنة ميلادك بأربع أرقام.', field('birthYear'));
    if (!month !== !day) return fail('اختار اليوم والشهر مع بعض، أو سيبهم الاتنين.', field(month ? 'birthDay' : 'birthMonth'));
    if (day && new Date(Date.UTC(year, month - 1, day)).getUTCDate() !== day) return fail('اليوم ده مش في الشهر ده. راجعه.', field('birthDay'));
    if (age < preview.minAge) {
      if (!day && age + 1 >= preview.minAge) return fail(askDay, field('birthDay'));
      return fail(`أقل سن للبيت ${number.format(preview.minAge)} سنة.`, field('birthYear'));
    }
    if (!minor && !phone) return fail('اكتب رقم الواتساب.', field('phone'));
    if (phone && !/^\+?[\d ]{8,20}$/.test(phone)) return fail('راجع رقم الواتساب.', field('phone'));
    if (!field('safety').checked) return fail('علّم إنك قريت الإقرار وقائمة المحظورات وموافق عليهم.', field('safety'));
    if (!fearLevel) return fail('اختار مستوى الرعب.', named('fearLevel'));
    if (!touch) return fail('اختار: نعم ولا لا.', named('touch'));
    if (!field('privacy').checked) return fail('وافق على الخصوصية عشان تكمّل.', field('privacy'));
    if (signature.length < 2) return fail('اكتب اسمك في خانة التوقيع.', field('signature'));
    if (minor) {
      if (guardian.length < 2) return fail('لازم ولي أمرك يكتب اسمه.', field('guardian'));
      if (guardianSignature.length < 2) return fail('لازم ولي أمرك يوقّع بنفسه.', field('guardianSignature'));
      if (!field('guardianAgrees').checked) return fail('لازم ولي أمرك يعلّم على موافقته.', field('guardianAgrees'));
    }
    return {
      token, key: demo ? '' : uuid(), version: preview.version, name, birthYear: year,
      ...(day && { birthMonth: month, birthDay: day }), ...(phone && { phone }),
      ...(minor && { guardian, guardianSignature, guardianAgrees: true }),
      signature, safety: true, privacy: true, fearLevel, touch: touch === 'yes',
      filming: field('filming').checked, marketing: !minor && field('marketing').checked,
    };
  }

  function finish(title, message) {
    reset();
    form.hidden = true;
    status.textContent = '';
    done.hidden = false;
    $('[data-done-title]').textContent = title;
    $('[data-done-message]').textContent = message;
    $('[data-next]').hidden = !demo && preview.remaining <= 0;
    $('[data-done-title]').focus();
    window.scrollTo(0, 0);
  }

  // What the server says is wrong, in the page's words.
  const FIELDS = {
    name: ['راجع الاسم وجرّب تاني.', 'name'], birthYear: ['راجع سنة الميلاد. ممكن السن أقل من المسموح للبيت.', 'birthYear'],
    birthDate: [askDay, 'birthDay'], phone: ['راجع رقم الواتساب وجرّب تاني.', 'phone'],
    guardian: ['راجع اسم ولي الأمر.', 'guardian'], guardianSignature: ['راجع توقيع ولي الأمر.', 'guardianSignature'],
    guardianAgrees: ['لازم ولي أمرك يعلّم على موافقته.', 'guardianAgrees'], signature: ['راجع التوقيع وجرّب تاني.', 'signature'],
    safety: ['علّم إنك قريت الإقرار وقائمة المحظورات وموافق عليهم.', 'safety'], privacy: ['وافق على الخصوصية عشان تكمّل.', 'privacy'],
    fearLevel: ['اختار مستوى الرعب.', 'fearLevel'], touch: ['اختار: نعم ولا لا.', 'touch'],
  };

  // Answering the question takes its error away.
  for (const event of ['input', 'change']) {
    form.addEventListener(event, (e) => { if (marked && e.target.closest('[data-q]') === marked.closest('[data-q]')) clearError(); });
  }
  field('birthYear').addEventListener('input', syncAge);
  field('birthDay').addEventListener('change', syncAge);
  field('birthMonth').addEventListener('change', syncAge);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!preview || form.hidden || submit.disabled) return;
    clearError();
    pending ??= payload();
    if (!pending) return;
    const signal = controller.signal;
    submit.disabled = true;
    submit.textContent = 'ثواني…';
    lock(true);
    try {
      const data = demo ? { signed: true } : await post('sign', pending, signal);
      if (signal.aborted) return;
      if (data?.signed !== true) throw new Error('Missing signing confirmation');
      // Whoever just signed is counted at once.
      preview = { ...preview, remaining: Math.max(0, preview.remaining - 1) };
      drawCapacity();
      finish(demo ? 'خلصت التجربة' : 'تم توقيع الإقرار', demo ? 'البيانات ما اتبعتتش.' : 'قول اسمك للاستقبال لما توصل.');
    } catch (e) {
      if (signal.aborted) return;
      if (e.code === 'already_signed') {
        finish('إنت مضيت قبل كده', 'إقرارك متسجل على الزيارة دي. قول اسمك للاستقبال لما توصل.');
      } else if (e.status === 404 || e.status === 410) {
        reset();
        form.hidden = true;
        $('[data-trip]').hidden = true;
        status.textContent = unavailable;
        status.focus();
      } else if (e.status === 409 || e.field === 'version') {
        void load(e.code === 'team_full' ? '' : 'راجع الإقرار الحالي واملاه من جديد.', true);
      } else if (e.status === 400 || e.status === 422) {
        pending = null;
        lock(false);
        submit.textContent = 'وقّع الإقرار';
        const [message, name] = Object.hasOwn(FIELDS, e.field) ? FIELDS[e.field] : ['راجع البيانات والموافقات وجرّب تاني.', null];
        fail(message, name ? named(name) : null);
      } else {
        // The server may have accepted the signature. Only retry the exact payload and key.
        submit.textContent = 'جرّب إرسال نفس الإقرار تاني';
        fail(e.status === 429 ? 'فيه محاولات كتير دلوقتي. استنى دقيقة وجرّب تاني.' : 'لسه ما وصلناش تأكيد التوقيع. جرّب إرسال نفس الإقرار تاني.');
      }
      submit.disabled = false;
    }
  });

  status.tabIndex = -1;
  retryPreview.addEventListener('click', () => load('', true));
  $('[data-next]').addEventListener('click', () => load('', true));
  window.addEventListener('hashchange', () => load());
  window.addEventListener('pagehide', () => {
    controller?.abort();
    reset();
    form.hidden = true;
  });
  window.addEventListener('pageshow', (event) => { if (event.persisted) void load(); });
  void load();
})();
