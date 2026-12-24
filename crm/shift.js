// The live cash desk. All API amounts are integer piastres.
window.EH13_SHIFT = ({ kit, api, region, actSheet, refresh, due, waits, undoNoShow, esc, t12, dateAr, toast, money, setCount, houseName }) => {
  const { $ } = kit;
  const methods = { cash: 'نقدي', vodafone_cash: 'فودافون كاش', instapay: 'InstaPay' };
  const methodKeys = Object.keys(methods);
  const maxAmount = 2147483647;
  const kinds = { balance: 'باقي الحجز', drinks: 'مشروبات', birthday: 'عيد ميلاد' };
  const labels = {
    open: 'فتح الوردية', close: 'تقفيل الوردية', collect: 'تحصيل', expense: 'مصروف',
    deposit: 'عربون', discount: 'خصم', refund: 'استرداد يدوي', approve: 'موافقة', reject: 'رفض', change_method: 'تغيير طريقة الدفع',
    ...kinds,
  };
  const statuses = { pending: 'مستني مراجعة', approved: 'اتوافق عليه', rejected: 'اترفض' };
  const eligible = ['confirmed', 'arrived', 'completed'];
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hourCycle: 'h23', hour: '2-digit', minute: '2-digit' });
  const calendar = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' });
  const role = () => kit.me()?.staff?.role ?? kit.me()?.role;
  const canUse = () => ['owner', 'manager', 'front_desk'].includes(role());
  const canManage = () => ['owner', 'manager'].includes(role());
  const label = (list, value) => esc(Object.hasOwn(list, value) ? list[value] : value || '—');
  const price = (n) => '<bdi class="num">' + esc(money(n)) + '</bdi>';
  const code = (s) => '<bdi class="small">' + esc(s) + '</bdi>';
  const noRows = (message) => '<p class="empty">' + message + '</p>';
  const bad = (message) => new api.ApiError(422, 'shift_form', message);

  let version = 0;
  let pending = null;
  let redraw = null;
  let invalidate = null;
  // The names of the accounts a close may name, for the words about a close that is still being sent.
  const takers = new Map();
  const taker = (id) => (takers.has(id) ? ' لـ ' + esc(takers.get(id)) : '');

  function uuid() {
    if (crypto.randomUUID) return crypto.randomUUID();
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    return hex.replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5');
  }

  function readAmount(value) {
    const digits = '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹';
    const normalized = String(value ?? '').trim().replace(/[٠-٩۰-۹]/g, (c) => digits.indexOf(c) % 10).replace('٫', '.');
    if (!/^\d+(?:\.\d{1,2})?$/.test(normalized)) return NaN;
    const [pounds, cents = ''] = normalized.split('.');
    const amount = Number(pounds) * 100 + Number(cents.padEnd(2, '0'));
    return Number.isSafeInteger(amount) ? amount : NaN;
  }

  function amount(form, name, min = 1, max = maxAmount) {
    const n = readAmount(form.get(name));
    if (!Number.isFinite(n) || n < min) throw bad('اكتب مبلغ صحيح بالجنيه، لحد رقمين بعد العلامة العشرية.');
    const limit = Math.min(max, maxAmount);
    if (n > limit) throw bad('المبلغ أكبر من الحد المتاح (' + money(limit) + ').');
    return n;
  }

  function reason(form, required = true) {
    const text = String(form.get('reason') ?? '').trim();
    if (required && !text) throw bad('اكتب السبب.');
    return text;
  }

  function method(form) {
    const value = form.get('method');
    if (!methodKeys.includes(value)) throw bad('اختار طريقة الدفع.');
    return value;
  }

  const amountField = (name, title, initial = '') => `<label class="field"><span>${title} (جنيه)</span><input class="input" type="text" inputmode="decimal" dir="ltr" name="${name}" value="${esc(initial)}" maxlength="20" required></label>`;
  const reasonField = (required = true) => `<label class="field"><span>السبب${required ? '' : ' (مطلوب لو فيه فرق)'}</span><textarea class="input" name="reason" rows="2" maxlength="300"${required ? ' required' : ''}></textarea></label>`;
  const methodField = (title = 'طريقة الدفع') => `<label class="field"><span>${title}</span><select name="method" required><option value="">اختار الطريقة</option>${methodKeys.map((m) => `<option value="${m}">${methods[m]}</option>`).join('')}</select></label>`;
  const bookLine = (booking) => booking.code ? `<p>حجز ${code(booking.code)}${booking.name ? ' · ' + esc(booking.name) : ''}</p>` : '';

  // An act whose answer never came is also kept in the tab, under the person who sent it, so a reload or a new sign-in
  // still retries it with its own key (nothing secret in it, and no customer's name).
  const storeKey = () => (kit.me()?.staff?.username ? 'eh13-shift-pending:' + kit.me().staff.username : '');
  const keep = (attempt) => {
    try { sessionStorage.setItem(storeKey(), JSON.stringify({ body: attempt.body, code: attempt.code })); } catch { /* private window */ }
  };
  const forget = () => { try { sessionStorage.removeItem(storeKey()); } catch { /* fine */ } };

  function restored() {
    let saved = null;
    try { saved = storeKey() && JSON.parse(sessionStorage.getItem(storeKey()) || 'null'); } catch { /* fine */ }
    if (!saved?.body?.key) return null;
    const { key, ...data } = saved.body;
    return { session: kit.me(), body: saved.body, code: saved.code, fingerprint: JSON.stringify(data), summary: describe(saved.body, saved.code), busy: false, uncertain: true };
  }

  function describe(body, booking) {
    const amounts = body.counted ? methodKeys.map((m) => `${methods[m]} ${price(body.counted[m])}`).join(' · ')
      : body.amount !== undefined || body.opening !== undefined ? price(body.amount ?? body.opening) : '';
    return `<p>${label(labels, body.kind || body.action)}${amounts ? ' · ' + amounts : ''}${body.method ? ' · ' + label(methods, body.method) : ''}</p>`
      + (body.handedOver !== undefined ? `<p>اتسلّم من الخزنة ${price(body.handedOver)}${taker(body.handedToId)}</p>` : '')
      + (booking ? `<p>حجز ${code(booking)}</p>` : '') + (body.reason ? `<p>${esc(body.reason)}</p>` : '');
  }

  function activeAttempt() {
    if (pending && pending.session !== kit.me()) pending = null;
    pending ??= restored();
    return pending;
  }

  async function send(attempt, mine) {
    if (activeAttempt() && pending !== attempt) throw bad('كمّل العملية المعلقة الأول.');
    if (attempt.busy) throw bad('العملية لسه بتتسجل.');
    pending = attempt;
    attempt.busy = true;
    keep(attempt);
    redraw?.();
    try {
      await api.post('/shift', attempt.body);
      if (attempt.session === kit.me()) forget();
      if (pending === attempt) pending = null;
    } catch (error) {
      if (pending !== attempt || attempt.session !== kit.me()) throw error;
      const uncertain = !(error instanceof api.ApiError) || !error.status || error.status === 408 || error.status >= 500
        || (attempt.uncertain && (error.status === 429 || error.code === 'csrf_failed'));
      if (uncertain) {
        attempt.uncertain = true;
        throw new api.ApiError(error.status ?? 0, 'shift_retry', 'العملية ممكن تكون اتسجلت. جرّب تاني بنفس البيانات للتأكد.');
      }
      forget();
      pending = null;
      throw error;
    } finally {
      attempt.busy = false;
      if (attempt.session === kit.me()) redraw?.();
    }
    if (attempt.session !== kit.me()) return;
    if (mine === version) toast(attempt.body.action === 'expense' && !canManage() ? 'المصروف اتبعت للمدير يوافق عليه.' : 'تم تسجيل العملية.');
    invalidate?.();
    if (mine === version || invalidate) refresh();
  }

  // Keep the original request body after a lost response, even if the sheet was dismissed.
  function transact({ title, body, ok, payload, summary, onOpen, booking }) {
    const session = kit.me();
    const mine = version;
    if (activeAttempt()) {
      const attempt = pending;
      if (attempt.busy) { toast('في عملية لسه بتتسجل.'); return; }
      actSheet({
        title: 'استكمال العملية السابقة',
        body: attempt.summary + '<p class="note">راجع البيانات واضغط «أعد المحاولة» للتأكد من تسجيلها.</p>',
        ok: 'أعد المحاولة',
        run: () => {
          if (mine !== version || kit.me() !== session) throw bad('افتح العملية من الشاشة الحالية.');
          return send(attempt, mine);
        },
      });
      return;
    }
    let attempt = null;
    actSheet({
      title, body, ok, onOpen,
      run: (form) => {
        if (mine !== version || kit.me() !== session) throw bad('افتح العملية من الشاشة الحالية.');
        if (activeAttempt() && pending !== attempt) throw bad('كمّل العملية المعلقة الأول.');
        const data = payload(form);
        const fingerprint = JSON.stringify(data);
        if (pending && attempt.fingerprint !== fingerprint) throw bad('عشان تتأكد من العملية السابقة، رجّع نفس البيانات أو افتح «استكمل العملية المعلقة».');
        if (!attempt || attempt.fingerprint !== fingerprint) {
          attempt = { session, fingerprint, body: { ...data, key: uuid() }, code: booking, summary: summary(data), busy: false };
        }
        return send(attempt, mine);
      },
    });
  }

  function paymentSummary(action, booking, data) {
    return `<p>${labels[data.kind || action]} · ${price(data.amount)}${data.method ? ' · ' + label(methods, data.method) : ''}</p>${booking ? bookLine(booking) : ''}${data.reason ? `<p>${esc(data.reason)}</p>` : ''}`;
  }

  // A debt of an earlier day takes its balance only; tonight's drinks and birthdays belong to tonight's bookings.
  function collection(booking, old = false, owed = 'باقي الحجز') {
    const balance = booking.due > 0;
    const options = old ? ['balance'] : Object.keys(kinds).filter((kind) => kind !== 'balance' || balance);
    transact({
      booking: booking.code,
      title: 'تحصيل للحجز',
      body: bookLine(booking) + (balance ? `<p>${owed} ${price(booking.due)}</p>` : '')
        + `<label class="field"><span>التحصيل عن</span><select name="kind">${options.map((kind) => `<option value="${kind}">${kinds[kind]}</option>`).join('')}</select></label>`
        + amountField('amount', 'المبلغ') + methodField(),
      ok: 'سجّل التحصيل',
      payload: (f) => {
        const kind = f.get('kind');
        if (!options.includes(kind)) throw bad('اختار نوع التحصيل.');
        return { action: 'collect', bookingId: booking.id, kind, amount: amount(f, 'amount', 1, kind === 'balance' ? booking.due : Infinity), method: method(f) };
      },
      summary: (data) => paymentSummary('collect', booking, data),
    });
  }

  function request(action, booking) {
    const refund = action === 'refund';
    transact({
      booking: booking.code,
      title: refund ? 'طلب استرداد يدوي' : 'طلب خصم',
      body: bookLine(booking)
        + (refund ? '<p class="note">الطلب بيروح للإدارة للمراجعة. رد الفلوس بيتم يدويًا.</p>' : `<p>باقي الحجز ${price(booking.due)}</p>`)
        + amountField('amount', 'المبلغ') + (refund ? methodField('طريقة الدفع الأصلية') : '') + reasonField(),
      ok: 'سجّل الطلب',
      payload: (f) => ({
        action, bookingId: booking.id, amount: amount(f, 'amount', 1, refund ? booking.refundable ?? Infinity : booking.due),
        ...(refund ? { method: method(f) } : {}), reason: reason(f),
      }),
      summary: (data) => paymentSummary(action, booking, data),
    });
  }

  function decision(action, item) {
    const approve = action === 'approve';
    const detail = () => `<p>${label(labels, item.kind)}${item.code ? ' · ' + code(item.code) : ''} · ${price(item.amount)}${item.method ? ' · ' + label(methods, item.method) : ''}</p><p class="note">سبب الطلب: ${esc(item.reason)}</p>`;
    transact({
      booking: item.code ?? undefined,
      title: approve ? 'الموافقة على الطلب' : 'رفض الطلب',
      body: detail() + reasonField(),
      ok: approve ? 'وافق على الطلب' : 'ارفض الطلب',
      payload: (f) => ({ action, requestId: item.id, reason: reason(f) }),
      summary: (data) => detail() + `<p>${labels[action]} · ${esc(data.reason)}</p>`,
    });
  }

  // What the last close left is what should be in the drawer: another amount says why, and the owner sees it.
  function opening(expected) {
    const known = expected !== null && expected !== undefined;
    transact({
      title: 'فتح الوردية',
      body: (known ? `<p data-expected-opening>اللي اتساب في الخزنة من آخر تقفيل: ${price(expected)}</p>` : '')
        + amountField('opening', 'رصيد البداية النقدي (عدّه)', known ? '' : '0')
        + '<p class="note" data-opening-note>ما تعدّش في رصيد البداية العرابين اللي متسجلة على اللوحة: بتتحسب لوحدها.</p>'
        + (known ? '<label class="field" data-opening-why hidden><span>المبلغ مختلف: ليه؟ (مطلوب)</span><textarea class="input" name="reason" rows="2" maxlength="300"></textarea></label>' : ''),
      ok: 'افتح الوردية',
      onOpen: (el) => {
        if (!known) return;
        $('[name="opening"]', el).addEventListener('input', (event) => {
          const n = readAmount(event.target.value);
          const off = Number.isFinite(n) && n !== expected;
          $('[data-opening-why]', el).hidden = !off;
          $('[name="reason"]', el).required = off;
        });
      },
      payload: (f) => {
        const value = amount(f, 'opening', 0);
        const off = known && value !== expected;
        const why = String(f.get('reason') ?? '').trim();
        if (off && !why) throw bad('المبلغ مش زي اللي اتساب. عدّه تاني، أو اكتب سبب الفرق.');
        return { action: 'open', opening: value, ...(off ? { reason: why } : {}) };
      },
      summary: (data) => `<p>فتح الوردية · رصيد البداية ${price(data.opening)}</p>${data.reason ? `<p>${esc(data.reason)}</p>` : ''}`,
    });
  }

  // The front desk asks and the money stays in the drawer's count until the owner or the manager approves; their own
  // is recorded at once.
  function expense() {
    const asks = !canManage();
    transact({
      title: asks ? 'طلب مصروف' : 'تسجيل مصروف',
      body: (asks ? '<p class="note">الطلب بيروح للمدير أو الأونر. المبلغ ما بيتخصمش من الوردية غير لما يوافقوا.</p>' : '')
        + amountField('amount', 'المبلغ') + methodField() + reasonField(),
      ok: asks ? 'ابعت للموافقة' : 'سجّل المصروف',
      payload: (f) => ({ action: 'expense', amount: amount(f, 'amount'), method: method(f), reason: reason(f) }),
      summary: (data) => paymentSummary('expense', null, data),
    });
  }

  const reconciliation = (expected, counted, difference) => `<dl class="facts">${methodKeys.map((m) => `<dt>${methods[m]}</dt><dd>متوقع ${price(expected[m])}${counted ? ` · فعلي ${price(counted[m])}` : ''}${difference ? ` · الفرق ${price(difference[m])}` : ''}</dd>`).join('')}</dl>`;

  function closing(shift, hasDebt, accounts) {
    if (hasDebt && !canManage()) return;
    const detail = `<p>وردية ${esc(dateAr(shift.businessDate))}</p>`;
    const handed = (data) => `<p>اتسلّم من الخزنة ${price(data.handedOver)}${taker(data.handedToId)}</p>`;
    transact({
      title: 'مطابقة وتقفيل الوردية',
      body: detail + reconciliation(shift.expected)
        + methodKeys.map((m) => amountField(m, `الفعلي · ${methods[m]}`)).join('')
        + '<p class="note" role="status" data-shift-difference></p>'
        + amountField('handedOver', 'كاش اتسلّم من الخزنة')
        + '<p class="note" role="status" data-left>اكتب 0 لو الكاش كله فاضل في الخزنة.</p>'
        + `<label class="field" data-handed-to hidden><span>مين استلم الكاش؟</span><select name="handedToId"><option value="">اختار الحساب</option>${accounts.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('')}</select><small>اللي تختاره هيأكد الاستلام من حسابه. ولو محدش استلم، اكتب 0 والكاش يفضل في الخزنة.</small></label>`
        + (hasDebt ? '<label><input type="checkbox" name="override" required> أوافق على التقفيل مع أرصدة حجوزات لسه متحصّلتش</label>' : '')
        + (hasDebt ? reasonField() : reasonField(false)),
      onOpen: (el) => {
        el.addEventListener('input', () => {
          const deltas = methodKeys.map((m) => readAmount($(`[name="${m}"]`, el).value) - shift.expected[m]);
          const valid = deltas.every(Number.isFinite);
          const different = valid && deltas.some((n) => n !== 0);
          $('[name="reason"]', el).required = hasDebt || different;
          const counted = readAmount($('[name="cash"]', el).value);
          const taken = readAmount($('[name="handedOver"]', el).value);
          const to = $('[data-handed-to]', el);
          to.hidden = !(taken > 0);
          $('select', to).required = taken > 0;
          $('[data-left]', el).textContent = !Number.isFinite(taken) ? 'اكتب 0 لو الكاش كله فاضل في الخزنة.'
            : !Number.isFinite(counted) ? '' : taken > counted ? 'المبلغ اللي اتسلّم أكبر من الكاش اللي اتعدّ.'
              : `هيفضل في الخزنة ${money(counted - taken)}، وده اللي الوردية الجاية هتبدأ بيه.`;
          $('[data-shift-difference]', el).textContent = valid
            ? methodKeys.map((m, i) => `${methods[m]} ${money(deltas[i])}`).join(' · ') + (different ? ' · اكتب سبب الفرق.' : ' · الأرصدة متطابقة.')
            : '';
        });
      },
      ok: 'قفّل الوردية',
      payload: (f) => {
        const counted = Object.fromEntries(methodKeys.map((m) => [m, amount(f, m, 0)]));
        if (hasDebt && (!canManage() || f.get('override') !== 'on')) throw bad('التقفيل مع باقي حجوزات محتاج موافقة الإدارة.');
        const reasonText = reason(f, hasDebt || methodKeys.some((m) => counted[m] !== shift.expected[m]));
        const handedOver = amount(f, 'handedOver', 0);
        if (handedOver > counted.cash) throw bad('المبلغ اللي اتسلّم أكبر من الكاش اللي اتعدّ.');
        const handedToId = String(f.get('handedToId') ?? '');
        if (handedOver > 0 && !accounts.some((a) => a.id === handedToId)) throw bad('اختار مين استلم الكاش.');
        return { action: 'close', counted, handedOver, ...(handedOver > 0 ? { handedToId } : {}), ...(reasonText ? { reason: reasonText } : {}) };
      },
      summary: (data) => detail + reconciliation(shift.expected, data.counted) + handed(data) + (data.reason ? `<p>${esc(data.reason)}</p>` : ''),
    });
  }

  const entryName = (entry) => (before(entry) ? 'اتحصّل قبل فتح الوردية' : label(labels, entry.kind)) + (entry.code ? ' · ' + code(entry.code) : '');
  function changeMethod(entry) {
    const detail = () => `<p>${entryName(entry)} · ${price(entry.amount)} · متسجلة ${label(methods, entry.method)}</p>`;
    const options = methodKeys.filter((m) => m !== entry.method);
    transact({
      booking: entry.code ?? undefined,
      title: 'تغيير طريقة الدفع',
      body: detail()
        + `<label class="field"><span>الطريقة الصح</span><select name="method" required><option value="">اختار الطريقة</option>${options.map((m) => `<option value="${m}">${methods[m]}</option>`).join('')}</select></label>`
        + reasonField(),
      ok: 'صحّح الطريقة',
      payload: (f) => {
        if (!options.includes(f.get('method'))) throw bad('اختار طريقة الدفع.');
        return { action: 'change_method', entryId: entry.id, method: f.get('method'), reason: reason(f) };
      },
      summary: (data) => detail() + `<p>${label(methods, data.method)} · ${esc(data.reason)}</p>`,
    });
  }

  const button = (op, text, bid) => `<button class="btn btn--small btn--ghost" type="button" ${bid === undefined ? `data-shift-op="${op}"` : `data-module="shift" data-op="${op}" data-bid="${esc(bid)}"`}>${text}</button>`;

  function actions(b) {
    if (!canUse() || !b?.id) return '';
    const good = eligible.includes(b.crmStatus);
    return (short(b) ? button('short', 'حصّل الناقص من العربون', b.id) : '')
      + (good ? button('collect', 'تحصيل', b.id) : '')
      + (good && due(b) > 0 ? button('discount', 'طلب خصم', b.id) : '')
      + (canRequestRefund(b) ? button('refund', 'طلب استرداد يدوي', b.id) : '');
  }

  // Money paid too late for its visit goes back from here too. An old manual refund still waiting (refund_pending) is
  // settled by a request from here; the server refuses one the gateway still owes.
  const canRequestRefund = (b) => (eligible.includes(b.crmStatus) || ['cancelled', 'no_show'].includes(b.crmStatus) || b.needsAttention === 'paid_late')
    && b.paid > (b.refunded ?? 0);

  // What a booking waiting for another time lacks of its deposit: collected whatever its day.
  const short = (b) => (waits(b) ? b.depositShort || 0 : 0);

  function handle(action, b) {
    if (!canUse() || !b?.id) return;
    const booking = { id: b.id, code: b.code, name: b.customer?.name, due: due(b), refundable: Math.max(0, (b.paid ?? 0) - (b.refunded ?? 0)) };
    if (action === 'short' && short(b)) collection({ ...booking, due: short(b) }, true, 'الناقص من العربون');
    if (action === 'collect' && eligible.includes(b.crmStatus)) collection(booking);
    if (action === 'discount' && booking.due > 0) request(action, booking);
    if (action === 'refund' && canRequestRefund(b)) request(action, booking);
  }

  function entryDate(at) {
    const date = new Date(at);
    if (!at || !Number.isFinite(date.getTime())) return '—';
    const parts = Object.fromEntries(calendar.formatToParts(date).map(({ type, value }) => [type, value]));
    return dateAr(`${parts.year}-${parts.month}-${parts.day}`) + ' · ' + t12(clock.format(date));
  }

  const before = (entry) => entry.kind === 'deposit' && entry.beforeShift === true;

  function requestItem(item, i, decide) {
    const who = [item.actor ? 'طلبه <bdi>' + esc(item.actor) + '</bdi>' : '', item.at ? esc(entryDate(item.at)) : ''].filter(Boolean).join(' · ');
    return `<article class="stack" data-request-item><div class="live-bar"><h3>${label(labels, item.kind)}${item.code ? ' · ' + code(item.code) : ''}</h3><span class="badge badge--${item.status === 'pending' ? 'held' : item.status === 'rejected' ? 'cancelled' : 'completed'}">${label(statuses, item.status)}</span></div>
      <p>${price(item.amount)}${item.method ? ' · ' + label(methods, item.method) : ''}</p>
      <p class="note">${esc(item.reason)}</p>${who ? `<p class="note">${who}</p>` : ''}
      ${item.decidedBy ? `<p class="note" data-decided>قرره <bdi>${esc(item.decidedBy)}</bdi>${item.decidedAt ? ' · ' + esc(entryDate(item.decidedAt)) : ''}</p>` : ''}
      ${item.selfDecided ? '<p><span class="tag tag--warn">اللي طلبه هو اللي قرره</span></p>' : ''}
      ${decide ? `<div class="tools" data-shift-request="${i}">${button('approve', 'وافق')}${button('reject', 'ارفض')}</div>` : ''}</article>`;
  }

  const differs = (shift) => !!shift.openingDifference;
  const openingLine = (shift) => (differs(shift)
    ? `<div class="opening-off" data-opening-off><p><b>رصيد البداية مختلف عن اللي اتساب:</b> ${shift.openingDifference < 0 ? 'أقل' : 'أكتر'} بـ ${price(Math.abs(shift.openingDifference))} (اتساب ${price(shift.expectedOpening)})</p>${shift.openingReason ? `<p>السبب: ${esc(shift.openingReason)}</p>` : ''}</div>` : '');
  // The night's cash (T47): who it went to, and whether they have said from their own account that they got it.
  const HANDOVER = { waiting: ['held', 'مستني تأكيد'], confirmed: ['completed', 'اتأكد'], differs: ['cancelled', 'المبلغ مختلف'] };
  // Whoever is named answers; once their account no longer can, an owner does in their place (`canAnswerInPlace`).
  const canConfirm = (h) => !!h && h.status === 'waiting' && (h.mine || h.canAnswerInPlace === true);
  const handoverState = (h) => {
    const [tone, word] = HANDOVER[h.status] || HANDOVER.waiting;
    let more = '';
    if (h.status === 'waiting') {
      more = h.canAnswerInPlace ? 'الحساب ده مقفول أو مبقاش ينفع يأكد. أكّد مكانه، واكتب السبب.'
        : h.canAnswer === false ? 'الحساب ده مقفول أو مبقاش ينفع يأكد، فهتفضل مستنية لحد ما أونر يأكد مكانه.' : h.mine ? '' : `${esc(h.to.name)} يأكد من حسابه.`;
    } else if (h.self) more = 'اللي قفّل هو اللي استلم.';
    const why = h.reason ? `<p>السبب: ${esc(h.reason)}</p>` : '';
    return `<p><span class="badge badge--${tone}">${word}</span>${h.self ? ' <span class="tag">قفّل واستلم بنفسه</span>' : ''}</p>${more ? `<p class="note">${more}</p>` : ''}
      ${h.inPlace ? `<p data-in-place>أكّد <bdi>${esc(h.answeredBy?.name ?? '—')}</bdi> مكان <bdi>${esc(h.to.name)}</bdi></p>${h.status === 'differs' ? '' : why}` : ''}
      ${h.status === 'differs' ? `<div class="opening-off" data-differs><p><b>${h.inPlace ? 'المبلغ اللي اتسجل' : 'استلم'} ${price(h.received)} بدل ${price(h.amount)}</b></p>${why}</div>` : ''}`;
  };
  const confirmButton = (id, h) => `<div class="tools"><button class="btn btn--small" type="button" data-handover="${esc(id)}">${h.mine ? 'أكّد الاستلام' : 'أكّد مكانه'}</button></div>`;
  // `act` offers the confirm button, where there is a handler for it (the shift's screen and a closed shift's sheet).
  const handedLine = (shift, act = false) => {
    if (shift.handedOver === undefined || shift.handedOver === null) return '';
    const h = shift.handover;
    const name = h?.to?.name ?? shift.handedTo;
    return `<div class="stack stack--tight" data-handed><p>اتسلّم من الخزنة ${price(shift.handedOver)}${name ? ' لـ <bdi>' + esc(name) + '</bdi>' : ''}</p>
      ${h ? handoverState(h) : ''}${act && canConfirm(h) ? confirmButton(shift.id, h) : ''}</div>`;
  };
  const waitingHandovers = (list) => (list?.length ? `<section class="card stack waiting" data-handovers>
    <h2>كاش مستني تأكيد (${list.length})</h2>
    ${[...list].sort((x, y) => Number(canConfirm(y)) - Number(canConfirm(x))).map((h) => `<article class="stack stack--tight" data-handover-item="${esc(h.shiftId)}">
      <div class="live-bar"><h3>وردية ${esc(dateAr(h.businessDate))} · <bdi>${esc(h.to.name)}</bdi></h3>${price(h.amount)}</div>
      <p class="note">قفّلها <bdi>${esc(h.closedBy)}</bdi> · ${esc(entryDate(h.closedAt))}</p>
      ${handoverState(h)}${canConfirm(h) ? confirmButton(h.shiftId, h) : ''}</article>`).join('')}
  </section>` : '');

  // Received in full, or another amount (nothing included) with why. An answer is given once; the same one again is fine.
  // In the place of the one named, why is always asked, whatever the amount.
  function confirmHandover(shiftId, businessDate, h) {
    const place = !h.mine;
    const name = `<bdi>${esc(h.to.name)}</bdi>`;
    const sent = h.amount;
    const why = (title) => `<label class="field"><span>${title}</span><textarea class="input" name="reason" rows="2" maxlength="500"${place ? ' required' : ''}></textarea></label>`;
    actSheet({
      title: place ? `تأكيد مكان ${h.to.name}` : 'تأكيد استلام الكاش',
      body: `<p>وردية ${esc(dateAr(businessDate))}: متسجل إن${place ? ' ' + name + ' استلم' : 'ك استلمت'} ${price(sent)} من الخزنة.</p>
        <div class="field"><span>${place ? 'المبلغ اللي اتستلم كام؟' : 'استلمت كام؟'}</span><div class="seg" role="radiogroup">
          <label><input type="radio" name="how" value="full" required><span>المبلغ كله</span></label>
          <label><input type="radio" name="how" value="other"><span>مبلغ تاني</span></label></div></div>
        <div class="stack" data-other hidden>${amountField('received', place ? 'المبلغ اللي اتستلم' : 'اللي استلمته')}${place ? '' : why('السبب')}</div>
        ${place ? why('ليه بتأكد مكانه؟ (مطلوب)') : ''}
        <p class="note">التأكيد مرة واحدة، وبيتسجل باسمك${place ? ' إنك أكدت مكانه' : ''}.</p>`,
      ok: 'أكّد',
      onOpen: (el) => {
        const other = $('[data-other]', el);
        const need = (on) => {
          other.hidden = !on;
          $('[name="received"]', el).required = on;
        };
        need(false);
        el.addEventListener('change', (event) => { if (event.target.name === 'how') need(event.target.value === 'other'); });
      },
      run: async (f) => {
        const how = f.get('how');
        if (!how) throw bad('اختار: المبلغ كله ولا مبلغ تاني.');
        const received = how === 'full' ? sent : amount(f, 'received', 0);
        const text = !place && how === 'full' ? '' : reason(f, place || received !== sent);
        try {
          await api.post(`/shifts/${encodeURIComponent(shiftId)}/handover`, { received, ...(text ? { reason: text } : {}) });
        } catch (error) {
          // Answered meanwhile, or whose it is to answer changed: read it again.
          if ([403, 404, 409].includes(error.status)) refresh();
          throw error;
        }
        toast(received !== sent ? 'اتسجل المبلغ، والأونر هيشوف الفرق.' : place ? 'اتأكد الاستلام، واتسجل باسمك.' : 'اتأكد الاستلام.');
        refresh();
      },
    });
  }

  const way = (value) => `<bdi>${label(methods, value)}</bdi>`;
  const entryItem = (entry, change) => `<article data-entry><div class="live-bar"><h3>${entryName(entry)}</h3>${price(entry.amount)}</div>
    <p class="note">${way(entry.method)} · ${esc(entryDate(entry.at))}${entry.actor ? ' · ' + esc(entry.actor) : ''}</p>
    ${entry.reason ? `<p>${esc(entry.reason)}</p>` : ''}${change ? '<button class="link-quiet" type="button" data-shift-op="method">غيّر طريقة الدفع</button>' : ''}</article>`;

  const corrected = (list) => (list.length ? `<section class="card stack" data-corrections>
    <h2>طرق دفع اتصلّحت</h2>
    ${list.map((c) => `<article><div class="live-bar"><h3>${label(labels, c.kind)}${c.code ? ' · ' + code(c.code) : ''}</h3>${price(c.amount)}</div>
      <p class="note">من ${way(c.from)} لـ ${way(c.to)} · ${esc(entryDate(c.at))} · ${esc(c.actor)}</p>${c.reason ? `<p>${esc(c.reason)}</p>` : ''}</article>`).join('')}
  </section>` : '');

  // The visit record: every act that took a visit off its day, or made it owe less, as it stood then. The server adds it
  // up (`recordVisits` per booking and day, `recordSum`, `recordAfterClose`): the panel shows those figures and adds
  // nothing. One entry per visit, the one that took the most off first; what was done before the visit's own day with
  // nobody signed is routine, and stands apart. What was written after the shift closed is a part of its own.
  const WHAT = {
    no_show: 'ما جوش', no_show_undone: 'رجع من «ما جوش»', cancelled: 'اتلغى', moved: 'اتنقل', smaller_team: 'العدد قلّ',
    agreed_price: 'اتحجز بسعر متفق عليه',
    bigger_team: 'العدد زاد على سعر متفق عليه', agreed_price_moved: 'السعر المتفق عليه اتنقل مع الميعاد',
    smaller_team_undone: 'العدد زاد تاني', smaller_team_moved: 'عدد قلّ من قبل، على اليوم الجديد', rebooked: 'اتحدد له ميعاد تاني', transfer_not_found: 'التحويل ما وصلش', transfer_cleared: 'صورة التحويل اتشالت',
    transfer_late: 'العربون وصل بعد ما الحجز راح', back_on_day: 'رجع لنفس اليوم',
  };
  const CAUSE = { venue: 'من المكان', customer: 'من العميل' };
  // A start after midnight is still the evening before's: said as the board says it.
  const slotTime = (day, startsAt, house) => {
    const at = new Date(startsAt);
    const actual = calendar.format(at);
    return `${esc(dateAr(day))} ${esc(t12(clock.format(at)))}${actual === day ? '' : ` (بعد نص الليل، ${esc(dateAr(actual))})`}${house ? ' · ' + esc(houseName(house)) : ''}`;
  };
  const visitKey = (r) => r.bookingId + ' ' + r.businessDate;
  function visits(rows, figures, late) {
    const by = new Map();
    for (const row of rows) {
      if (!by.has(visitKey(row))) by.set(visitKey(row), []);
      by.get(visitKey(row)).push(row);
    }
    return [...by].map(([key, list]) => {
      const figure = figures.get(key);
      return {
        key, list, routine: list.every((r) => r.early), late,
        off: (late ? figure?.afterClose : figure?.offDay) ?? 0, parts: (late ? figure?.afterCloseParts : figure?.parts) ?? {},
        laterAct: figure?.laterAct ?? null,
        signed: Math.max(0, ...list.map((r) => r.signed)),
      };
    }).sort((x, y) => Number(x.routine) - Number(y.routine) || Math.abs(y.off) - Math.abs(x.off) || y.signed - x.signed);
  }
  // A day's sum as the server sends it: what came off the day, in its three parts. After the close a figure may be minus:
  // that much came back.
  const PARTS = { gone: 'اتلغت أو ما جاتش', anotherDay: 'بقت يوم تاني', lowerPrice: 'بسعر أقل' };
  const partKeys = Object.keys(PARTS);
  const many = (n, one, two, few, more) => (n === 1 ? one : n === 2 ? two : `${n} ${n % 100 >= 3 && n % 100 <= 10 ? few : more}`);
  const partLine = (key, n) => (n < 0 ? `رجع ${price(-n)} من «${PARTS[key]}»` : `${PARTS[key]} ${price(n)}`);
  const sumLine = (sum, late = false) => {
    if (!sum?.count) return '';
    const total = sum.offDay > 0 ? `<b data-off-day>${late ? 'اتشال كمان بعد التقفيل' : 'اتشال من اليوم'} ${price(sum.offDay)}</b>`
      : sum.offDay < 0 ? `<b data-came-back>رجع بعد التقفيل ${price(-sum.offDay)}</b>`
        : late ? 'مفيش فرق في فلوس اليوم بعد التقفيل' : 'مفيش فلوس اتشالت من اليوم';
    const acts = `${many(sum.count, 'تسجيل واحد', 'تسجيلين', 'تسجيلات', 'تسجيل')} على ${many(sum.visits, 'زيارة واحدة', 'زيارتين', 'زيارات', 'زيارة')}`;
    return `<span>${acts} · ${total}${sum.signed ? ` · <b class="diff-bad">${sum.signed} وقّعوا الإقرار</b>` : ''}</span>
      ${sum.offDay || partKeys.some((key) => sum[key]) ? `<span class="day-sum__parts">${partKeys.map((key) => `<span data-part="${key}">${partLine(key, sum[key])}</span>`).join('')}</span>` : ''}`;
  };
  // A visit's own figure, under each name it has; one that came back after the close says so.
  const figureLines = (v) => partKeys.filter((key) => v.parts[key]).map((key) => (v.parts[key] < 0
    ? `<b class="visit__back">رجع بعد التقفيل ${price(-v.parts[key])} · كان «${PARTS[key]}»</b>`
    : `<b class="visit__off">${v.late ? 'اتشال بعد التقفيل' : 'اتشال'} ${price(v.parts[key])} · ${PARTS[key]}</b>`)).join('');
  // Money a visit had paid and was given back, so it is owed again: how much, and why.
  const backLine = (b) => {
    if (!b.givenBack) return '';
    const { amount: back, reasons } = b.givenBack;
    return `<p class="note" data-given-back>اترجع لهم ${price(back)}${back > b.due ? '، واتحصّل جزء منها بعدها' : '، فبقت عليهم تاني'}.${reasons.length ? ' السبب: ' + reasons.map((r) => esc(r)).join('، ') : ''}</p>`;
  };

  const PRICES = ['agreed_price', 'agreed_price_moved', 'bigger_team', 'smaller_team', 'smaller_team_undone', 'smaller_team_moved'];
  const teams = (r) => `من <bdi class="num">${r.team.from}</bdi> لـ <bdi class="num">${r.team.to}</bdi> لاعبين`;
  // What a price gives away in all by this row, so a price's lines lead to the visit's figure.
  const givenSoFar = (r) => {
    if (!PRICES.includes(r.what) || r.givenAway == null) return '';
    if (r.givenAway) return ` · <span data-given-away>اتساب من السعر لحد هنا ${price(r.givenAway)}</span>`;
    return ['bigger_team', 'agreed_price_moved', 'smaller_team_undone'].includes(r.what) ? ' · <span data-given-away>مبقاش فيه حاجة متسابة من السعر</span>' : '';
  };
  function howMuch(r) {
    if (['agreed_price', 'agreed_price_moved', 'bigger_team'].includes(r.what)) {
      const agreed = r.price.from === null ? `السعر ${price(r.price.to)} (العدد ده ملهوش سعر في الجدول)` : `السعر ${price(r.price.to)} بدل ${price(r.price.from)} في الجدول`;
      return (r.what === 'bigger_team' ? `${teams(r)} · ${agreed}` : agreed) + givenSoFar(r);
    }
    if (['smaller_team', 'smaller_team_undone'].includes(r.what)) return `${teams(r)} · السعر من ${price(r.price.from)} لـ ${price(r.price.to)}` + givenSoFar(r);
    if (r.what === 'smaller_team_moved') return `السعر ${price(r.price.to)} بدل ${price(r.price.from)}` + givenSoFar(r);
    // A deposit found for a visit already off its day: it came in, and is no loss to the day.
    if (r.paid > 0) return `وصل عربون ${price(r.paid)}${r.owedAfter > r.owedBefore ? ` · رجع عليهم ${price(r.owedAfter)}` : ''}`;
    if (r.owedAfter > r.owedBefore) return `رجع عليهم ${price(r.owedAfter)}`;
    if (r.owedBefore > r.owedAfter) return r.owedAfter ? `المطلوب قلّ من ${price(r.owedBefore)} لـ ${price(r.owedAfter)}` : `كان عليهم ${price(r.owedBefore)}`;
    return '';
  }

  const causeOf = (r) => (CAUSE[r.cause] ? ` ${r.what === 'moved' && r.cause === 'customer' ? 'بطلب العميل' : CAUSE[r.cause]}` : '');
  // Why a visit of a closed shift is now under another name: the last act since the close. It is in no total.
  const laterLine = (a) => `<div class="visit__later" data-later><p><span class="tag tag--warn">بعد التقفيل</span> <b>${label(WHAT, a.what)}${causeOf(a)}</b>${a.to ? ` لـ ${slotTime(a.to.businessDate, a.to.startsAt, a.to.house)}` : ''} · مش في أي إجمالي</p>
    <p class="note">${[a.actor ? `<bdi>${esc(a.actor)}</bdi>` : '', esc(entryDate(a.at))].filter(Boolean).join(' · ')}</p>${a.reason ? `<p>السبب: ${esc(a.reason)}</p>` : ''}</div>`;

  function actLine(r, before, day) {
    const sameSlot = before && before.startsAt === r.startsAt && before.house === r.house;
    const facts = [
      sameSlot ? '' : `${day && r.businessDate !== day ? 'زيارة يوم تاني:' : 'الزيارة'} ${slotTime(r.businessDate, r.startsAt, r.house)} · ${r.teamSize} لاعبين`,
      r.signed ? `<b class="diff-bad">${r.signed} وقّعوا الإقرار</b>${r.voided ? ` (منهم ${r.voided} اتلغى)` : ''}`
        : ['no_show', 'cancelled'].includes(r.what) ? 'محدش وقّع الإقرار' : '',
      r.began && ['cancelled', 'moved'].includes(r.what) ? 'بعد ما الميعاد بدأ' : '',
      r.actor ? `<bdi>${esc(r.actor)}</bdi>` : '',
      r.at ? esc(entryDate(r.at)) : '',
    ].filter(Boolean).join(' · ');
    const cause = causeOf(r);
    const moved = r.to ? ` لـ ${slotTime(r.to.businessDate, r.to.startsAt, r.to.house === r.house ? '' : r.to.house)}` : '';
    const sent = r.transfer ? `<p class="note">التحويل: ${label(methods, r.transfer.method)}${r.transfer.sender ? ` من <bdi class="num" dir="ltr">${esc(r.transfer.sender)}</bdi>` : ''}</p>` : '';
    return `<li data-row="${esc(r.id)}"><p>${r.afterClose ? '<span class="tag tag--warn">بعد التقفيل</span> ' : ''}<b>${label(WHAT, r.what)}${cause}</b>${moved}${howMuch(r) ? ' · ' + howMuch(r) : ''}</p>
      ${facts ? `<p class="note">${facts}</p>` : ''}${r.reason ? `<p>السبب: ${esc(r.reason)}</p>` : ''}${sent}</li>`;
  }

  function visitEntry(v, day) {
    const last = v.list[v.list.length - 1];
    const now = last.now;
    const after = [
      `<span class="badge badge--${esc(now.crmStatus)}">${esc(now.statusLabel)}</span>`,
      now.startsAt !== last.startsAt && now.status !== 'cancelled'
        ? `${v.list.some((r) => r.what === 'cancelled') ? 'اتحدد له ميعاد تاني:' : 'ميعاده'} ${slotTime(now.businessDate, now.startsAt)}` : '',
      now.due ? `لسه عليه ${price(now.due)}` : '',
    ].filter(Boolean).join(' · ');
    const undoable = canManage() && now.status === 'no_show' && v.list.some((r) => r.what === 'no_show');
    // A visit of another day shows its figure, and is in no sum of this shift.
    const elsewhere = day && last.businessDate !== day;
    return `<article class="visit" data-visit="${esc(last.bookingId)}" data-visit-day="${esc(last.businessDate)}">
      <div class="live-bar"><h3><bdi>${esc(last.name || 'عميل')}</bdi> · ${code(last.code)}</h3>${figureLines(v)}</div>
      ${elsewhere ? '<p class="note" data-other-day>زيارة يوم تاني: مش في إجمالي الوردية دي.</p>' : ''}
      <ul class="visit__acts">${v.list.map((r, i) => actLine(r, v.list[i - 1], day)).join('')}</ul>
      ${v.laterAct ? laterLine(v.laterAct) : v.seeAfter ? '<p class="note" data-see-after>فيه حاجة اتسجلت عليها بعد التقفيل: مين وإمتى وليه تحت، في «بعد تقفيل الوردية».</p>' : ''}
      <p class="visit__now">دلوقتي: ${after}</p>
      ${undoable ? `<div class="tools"><button class="btn btn--small btn--ghost" type="button" data-undo="${esc(last.bookingId)}">رجّعه متأكد</button></div>` : ''}</article>`;
  }

  const SHOWN = 5;
  function visitList(all, day) {
    const counted = all.filter((v) => !v.routine);
    const routine = all.filter((v) => v.routine);
    const list = (items) => items.map((v) => visitEntry(v, day)).join('');
    return `${list(counted.slice(0, SHOWN))}
      ${counted.length > SHOWN ? `<details data-record-more><summary>الباقي (${counted.length - SHOWN})</summary>${list(counted.slice(SHOWN))}</details>` : ''}
      ${routine.length ? `<details data-record-early${counted.length ? '' : ' open'}><summary>قبل يومها ومحدش وقّع (${routine.length})، مش في الإجمالي</summary>${list(routine)}</details>` : ''}`;
  }
  // `data`: an answer with `record` and the server's figures for it.
  function recordCard(data, day) {
    const { record = [], recordVisits = [], recordSum, recordAfterClose } = data;
    if (!record.length) return '';
    const figures = new Map(recordVisits.map((v) => [visitKey(v), v]));
    // The later act is said once: on the visit's entry in the shift's own list, else in the list after the close.
    const own = new Set(record.filter((r) => !r.afterClose).map(visitKey));
    const since = new Set(record.filter((r) => r.afterClose).map(visitKey));
    const card = (rows, late, sum, name, title, note, mark) => {
      if (!rows.length) return '';
      const list = visits(rows, figures, late).map((v) => (late && own.has(v.key) ? { ...v, laterAct: null } : { ...v, seeAfter: !late && since.has(v.key) }));
      return `<section class="card stack${sum?.signed ? ' waiting' : ''}" ${name}>
        <h2>${title}</h2>
        <p class="note">${note}</p>
        ${sum?.count ? `<p class="day-sum" ${mark}>${sumLine(sum, late)}</p>` : ''}
        ${visitList(list, day)}
      </section>`;
    };
    return card(record.filter((r) => !r.afterClose), false, recordSum, 'data-record', 'سجل الزيارات',
      'كل زيارة اتشالت من يومها، أو المطلوب عليها قلّ، أو عددها زاد على سعر متفق عليه. الأكبر فوق.', 'data-record-sum')
      + card(record.filter((r) => r.afterClose), true, recordAfterClose, 'data-record-after', 'بعد تقفيل الوردية',
        'اتسجل بعد ما الوردية اتقفلت: مش داخل في إجماليها.', 'data-after-sum');
  }
  const undo = (rows, btn) => {
    const row = btn && canManage() ? rows.findLast((r) => r.bookingId === btn.dataset.undo && r.what === 'no_show') : null;
    if (row && row.now.status === 'no_show') {
      undoNoShow({ id: row.bookingId, code: row.code, name: row.name, teamSize: row.teamSize, businessDate: row.now.businessDate, startsAt: row.now.startsAt });
    }
  };

  const dayLine = (d) => `<li><p><b>${esc(dateAr(d.businessDate))}</b>${d.visits ? ` · ${d.visits} زيارة · الباقي ${price(d.owed)}` : ''}</p>
    ${d.recordSum?.count ? `<p class="note day-sum">${sumLine(d.recordSum)}</p>` : ''}<button class="link-quiet" type="button" data-day-open="${esc(d.businessDate)}">افتح اليوم</button></li>`;
  const missedDays = (days) => (days?.length ? `<section class="card stack" data-days-without>
    <h2>أيام فيها رحلات ومفيش وردية (${days.length})</h2>
    <ul class="days">${days.slice(0, 5).map(dayLine).join('')}</ul>
    ${days.length > 5 ? `<details><summary>الأيام الأقدم (${days.length - 5})</summary><ul class="days">${days.slice(5).map(dayLine).join('')}</ul></details>` : ''}
  </section>` : '');

  // A day nobody opened a drawer for, opened like a closed shift: what is still owed on it, and its record.
  function openDay(date) {
    kit.openSheet({
      title: `يوم ${dateAr(date)} من غير وردية`,
      body: '<div data-day></div>',
      foot: '<button class="btn btn--ghost" value="cancel" formnovalidate>رجوع</button>',
      onOpen: (el) => {
        region($('[data-day]', el), (signal) => api.get(`/shifts/days/${encodeURIComponent(date)}`, { signal }), (data, box) => {
          if (!box.isConnected) return;
          const { day, balances, record } = data;
          box.innerHTML = `<div class="stack">
            <p>${day.visits} زيارة · الباقي ${price(day.owed)}</p>
            <section class="card stack" data-day-debts><h2>لسه ما اتحصّلش</h2>
              ${balances.length ? balances.map((b) => `<article><div class="live-bar"><h3><bdi>${esc(b.name)}</bdi> · ${code(b.code)}</h3>${price(b.due)}</div>${b.statusLabel ? `<p><span class="badge badge--${esc(b.crmStatus)}">${esc(b.statusLabel)}</span></p>` : ''}${backLine(b)}</article>`).join('') : noRows('مفيش أرصدة متبقية.')}</section>
            ${recordCard(data, day.businessDate) || noRows('مفيش حاجة في سجل الزيارات.')}</div>`;
          box.onclick = (event) => undo(record, event.target.closest('button[data-undo]'));
        }, { track: false });
      },
    });
  }

  function paint(data, box) {
    const { shift, balances, entries, requests, canApprove, oldDebts = [], record = [], daysWithoutShift, corrections = [], nextOpening, handoverAccounts = [], handoversWaiting } = data;
    handoverAccounts.forEach((account) => takers.set(account.id, account.name));
    const early = entries.filter(before);
    const open = shift?.status === 'open';
    const hasDebt = balances.some((row) => row.due > 0);
    const waiting = requests.filter((item) => item.status === 'pending');
    const decided = requests.filter((item) => item.status !== 'pending');
    const decides = open && canApprove && canManage();
    const hasPending = waiting.length > 0;
    if (canManage()) {
      setCount('requests', waiting.length);
      setCount('handovers', (handoversWaiting ?? []).filter(canConfirm).length);
    }
    const canClose = open && !hasPending && (!hasDebt || canManage());
    // The closed shift on show has its own line and button; one card for it is enough.
    const elsewhere = (handoversWaiting ?? []).filter((h) => h.shiftId !== shift?.id);
    box.innerHTML = `
      ${waitingHandovers(elsewhere)}
      ${hasPending ? `<section class="card stack waiting" data-waiting>
        <h2>${canManage() ? 'مستني موافقتك' : 'مستني موافقة المدير'} (${waiting.length})</h2>
        ${waiting.map((item) => requestItem(item, requests.indexOf(item), decides)).join('')}
      </section>` : ''}
      <section class="card stack">
        <div class="card__head"><h2>${open ? 'الوردية مفتوحة' : shift ? 'الوردية متقفّلة' : 'مفيش وردية مفتوحة'}</h2>${shift ? `<span>${esc(dateAr(shift.businessDate))}</span>` : ''}</div>
        ${shift ? `<p>رصيد البداية النقدي ${price(shift.opening)}</p>${openingLine(shift)}${reconciliation(shift.expected, shift.counted, shift.difference)}${shift.status === 'closed' ? handedLine(shift, true) : ''}` : ''}
        ${!open && nextOpening != null ? `<p class="note" data-next-opening>الكاش اللي اتساب للوردية الجاية ${price(nextOpening)}</p>` : ''}
        ${early.length ? `<p data-before-shift>اتحصّل قبل فتح الوردية ${price(early.reduce((sum, e) => sum + e.amount, 0))} (${methodKeys.filter((m) => early.some((e) => e.method === m)).map((m) => `${methods[m]} ${price(early.filter((e) => e.method === m).reduce((sum, e) => sum + e.amount, 0))}`).join(' · ')}) · داخل في المتوقع.</p>` : ''}
        <div class="tools">${open ? button('expense', canManage() ? 'سجّل مصروف' : 'اطلب مصروف') + (canClose ? button('close', 'طابق وقفّل الوردية') : '') : button('open', 'افتح وردية')}</div>
        ${open && hasPending ? `<p class="note" data-blocked>${canManage() ? 'وافق أو ارفض الطلبات المستنية فوق قبل تقفيل الوردية.' : 'فيه طلب مستني المدير أو الأونر، والوردية ما تتقفلش لحد ما يتقرر.'}</p>` : ''}
        ${open && hasDebt ? `<p class="note">${canManage() ? 'فيه أرصدة لسه متحصّلتش. التقفيل محتاج تأكيد الإدارة وسبب.' : 'فيه أرصدة لسه متحصّلتش. لو هتقفّل قبل التحصيل، ارجع للإدارة.'}</p>` : ''}
      </section>
      <section class="card stack">
        <h2>حجوزات الوردية</h2>
        ${balances.length ? balances.map((b, i) => `<article class="stack"><div class="live-bar"><h3>${esc(b.name)} · ${code(b.code)}</h3><span>الباقي ${price(b.due)}</span></div>
          ${b.statusLabel ? `<p><span class="badge badge--${esc(b.crmStatus)}">${esc(b.statusLabel)}</span></p>` : ''}${backLine(b)}
          ${open ? `<div class="tools" data-shift-booking="${i}">${button('collect', 'تحصيل')}${b.due > 0 ? button('discount', 'طلب خصم') : ''}${button('refund', 'طلب استرداد يدوي')}</div>` : ''}</article>`).join('') : noRows('مفيش أرصدة متبقية.')}
      </section>
      ${oldDebts.length ? `<section class="card stack" data-old-debts>
        <h2>أرصدة من أيام فاتت</h2>
        <p class="note">رحلات من أيام فاتت ولسه عليها فلوس، حتى اللي محدش علّم إنها خلصت. بتتحصّل في الوردية المفتوحة، ومش بتمنع التقفيل.</p>
        ${oldDebts.map((b, i) => `<article class="stack"><div class="live-bar"><h3>${esc(b.name)} · ${code(b.code)}</h3><span>الباقي ${price(b.due)}</span></div>
          <p class="note">يوم ${esc(dateAr(b.businessDate))}${b.statusLabel ? ` · <span class="badge badge--${esc(b.crmStatus)}">${esc(b.statusLabel)}</span>` : ''}</p>${backLine(b)}
          ${open ? `<div class="tools" data-shift-old="${i}">${button('collect', 'تحصيل')}</div>` : ''}</article>`).join('')}
      </section>` : ''}
      ${recordCard(data, shift?.businessDate)}
      ${missedDays(daysWithoutShift)}
      <section class="card stack">
        <h2>طلبات اتقررت (خصم، استرداد، مصروف)</h2>
        ${decided.length ? decided.map((item) => requestItem(item, requests.indexOf(item), false)).join('') : noRows('مفيش طلبات اتقررت.')}
      </section>
      <section class="card stack">
        <h2>حركات الوردية</h2>
        ${entries.length ? entries.map((entry, i) => `<div data-shift-entry="${i}">${entryItem(entry, open && canManage())}</div>`).join('') : noRows('مفيش حركات مسجلة.')}
      </section>
      ${corrected(corrections)}`;

    box.onclick = (event) => {
      const btn = event.target.closest('button');
      if (!btn || !box.contains(btn) || !canUse()) return;
      if (btn.dataset.undo) { undo(record, btn); return; }
      if (btn.dataset.dayOpen) { if (canManage()) openDay(btn.dataset.dayOpen); return; }
      if (btn.dataset.handover) {
        const id = btn.dataset.handover;
        const h = String(shift?.id) === id && shift.handover ? { ...shift.handover, businessDate: shift.businessDate } : (handoversWaiting ?? []).find((x) => String(x.shiftId) === id);
        if (canConfirm(h)) confirmHandover(id, h.businessDate, h);
        return;
      }
      const op = btn.dataset.shiftOp;
      if (!op) return;
      if (op === 'open' && !open) opening(nextOpening);
      const entry = entries[btn.closest('[data-shift-entry]')?.dataset.shiftEntry];
      if (open && entry && canManage() && op === 'method') changeMethod(entry);
      if (op === 'expense' && open) expense();
      if (op === 'close' && canClose) closing(shift, hasDebt, handoverAccounts);
      const debt = oldDebts[btn.closest('[data-shift-old]')?.dataset.shiftOld];
      if (open && debt && op === 'collect') collection(debt, true);
      const booking = balances[btn.closest('[data-shift-booking]')?.dataset.shiftBooking];
      if (open && booking && op === 'collect') collection(booking);
      if (open && booking?.due > 0 && op === 'discount') request(op, booking);
      if (open && booking && op === 'refund') request(op, booking);
      const item = requests[btn.closest('[data-shift-request]')?.dataset.shiftRequest];
      if (open && canApprove && canManage() && item?.status === 'pending' && ['approve', 'reject'].includes(op)) decision(op, item);
    };
  }

  // ---- the closed shifts, for the owner and the manager -------------------------------------------------------------
  const addDays = (day, n) => new Date(Date.parse(day + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
  const range = { from: '', to: '' };
  const byMethod = (amounts) => (amounts ? methodKeys.map((m) => `${methods[m]} ${price(amounts[m] ?? 0)}`).join(' · ') : '—');
  const pastShift = (s, i) => `<article class="stack" data-past-shift>
      <div class="live-bar"><h3>وردية ${esc(dateAr(s.businessDate))}</h3><span class="badge">${s.closedAt ? 'متقفّلة' : 'لسه مفتوحة'}</span></div>
      <p class="note">فتحها ${esc(s.openedBy ?? '—')} · ${esc(entryDate(s.openedAt))}${s.closedAt ? `<br>قفّلها ${esc(s.closedBy ?? '—')} · ${esc(entryDate(s.closedAt))}` : ''}</p>
      <dl class="facts"><dt>رصيد البداية</dt><dd>${price(s.opening)}</dd><dt>المتوقع</dt><dd>${byMethod(s.expected)}</dd>
        ${s.closedAt ? `<dt>الفعلي</dt><dd>${byMethod(s.counted)}</dd><dt>الفرق</dt><dd class="${methodKeys.some((m) => s.difference?.[m]) ? 'diff-bad' : 'diff-ok'}">${byMethod(s.difference)}</dd>` : ''}</dl>
      ${openingLine(s)}${handedLine(s)}
      ${s.recordSum?.count ? `<p class="note day-sum" data-past-record>${sumLine(s.recordSum)}</p>` : ''}
      ${s.recordAfterClose ? `<div class="stack stack--tight" data-past-after><p><span class="tag tag--warn">فيه حاجة اتسجلت بعد التقفيل</span></p><p class="note day-sum">${sumLine(s.recordAfterClose, true)}</p></div>` : ''}
      ${s.reason ? `<p>السبب: ${esc(s.reason)}</p>` : ''}
      <div class="tools"><button class="btn btn--small btn--ghost" type="button" data-past-open="${i}">افتح الوردية دي</button></div></article>`;

  // One closed shift, whole, in a sheet: nothing in it can be changed but a "did not come".
  function paintClosed(data, box) {
    const { shift, entries, requests, corrections, debts, record = [] } = data;
    box.innerHTML = `<div class="stack">
      <p class="note">فتحها ${esc(shift.openedBy ?? '—')} · ${esc(entryDate(shift.openedAt))}<br>قفّلها ${esc(shift.closedBy ?? '—')} · ${esc(entryDate(shift.closedAt))}</p>
      <p>رصيد البداية النقدي ${price(shift.opening)}</p>${openingLine(shift)}${reconciliation(shift.expected, shift.counted, shift.difference)}
      ${handedLine(shift, true)}${shift.reason ? `<p>السبب: ${esc(shift.reason)}</p>` : ''}
      <section class="card stack" data-closed-debts><h2>فلوس كانت لسه ما اتحصّلتش وقت التقفيل</h2>
        ${debts.length ? debts.map((d) => `<article><div class="live-bar"><h3>${esc(d.name)} · ${code(d.code)}</h3>${price(d.due)}</div><p class="note">${d.dueNow ? `لسه عليه ${price(d.dueNow)}` : 'اتحصّل بعدها'}</p>${backLine(d)}</article>`).join('') : noRows('مكانش فيه.')}</section>
      ${recordCard(data, shift.businessDate)}
      <section class="card stack"><h2>الطلبات</h2>${requests.length ? requests.map((item, i) => requestItem(item, i, false)).join('') : noRows('مفيش طلبات.')}</section>
      <section class="card stack"><h2>الحركات</h2>${entries.length ? entries.map((entry) => entryItem(entry, false)).join('') : noRows('مفيش حركات مسجلة.')}</section>
      ${corrected(corrections)}</div>`;
    box.onclick = (event) => {
      const btn = event.target.closest('button');
      if (!btn || !box.contains(btn)) return;
      if (btn.dataset.undo) undo(record, btn);
      if (btn.dataset.handover && canConfirm(shift.handover)) confirmHandover(shift.id, shift.businessDate, shift.handover);
    };
  }
  function openClosed(s) {
    kit.openSheet({
      title: `وردية ${dateAr(s.businessDate)}`,
      body: '<div data-closed></div>',
      foot: '<button class="btn btn--ghost" value="cancel" formnovalidate>رجوع</button>',
      onOpen: (el) => {
        region($('[data-closed]', el), (signal) => api.get(`/shifts/${encodeURIComponent(s.id)}`, { signal }), (data, box) => {
          if (box.isConnected) paintClosed(data, box);
        }, { track: false });
      },
    });
  }

  function pastShifts(el, mine) {
    const card = $('[data-past]', el);
    card.hidden = !canManage();
    if (!canManage()) return null;
    if (!range.to) {
      range.to = calendar.format(new Date());
      range.from = addDays(range.to, -29);
    }
    const form = $('form', card);
    form.from.value = range.from;
    form.to.value = range.to;
    let latest = 0;
    let shifts = [];
    $('[data-past-list]', card).addEventListener('click', (event) => {
      const chosen = shifts[event.target.closest('[data-past-open]')?.dataset.pastOpen];
      if (chosen && canManage()) openClosed(chosen);
    });
    const load = region($('[data-past-list]', card), async (signal) => {
      const read = ++latest;
      const data = await api.get(`/shifts?from=${range.from}&to=${range.to}`, { signal });
      if (read !== latest || mine !== version) throw new DOMException('Superseded shifts read', 'AbortError');
      return data;
    }, (data, box) => {
      shifts = data.shifts;
      box.innerHTML = shifts.length ? shifts.map(pastShift).join('') : noRows('مفيش ورديات في الأيام دي.');
    }, { track: false });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const { value: from } = form.from;
      const { value: to } = form.to;
      const message = $('[data-past-error]', card);
      message.textContent = !from || !to || from > to ? 'اختار من يوم لحد يوم بعده.'
        : addDays(from, 61) < to ? 'أقصى مدة 62 يوم.' : '';
      if (message.textContent) return;
      range.from = from;
      range.to = to;
      load();
    });
    return load;
  }

  function viewShift() {
    return {
      title: 'الوردية والخزنة',
      sub: 'التحصيل والمصروفات ومطابقة رصيد الوردية',
      html: `<div class="stack">
        <div class="tools"><button class="btn btn--small btn--ghost" type="button" data-shift-reload>حدّث</button>
          <button class="btn btn--small" type="button" data-shift-retry hidden>استكمل العملية المعلقة</button></div>
        <div class="stack" data-shift-live></div>
        <section class="card stack" data-past hidden>
          <h2>الورديات المقفولة</h2>
          <form class="past-range" novalidate>
            <label class="field"><span>من يوم</span><input class="input" type="date" lang="en-GB" name="from"></label>
            <label class="field"><span>لحد يوم</span><input class="input" type="date" lang="en-GB" name="to"></label>
            <button class="btn btn--small" type="submit">اعرض</button>
          </form>
          <p class="err" data-past-error role="alert"></p>
          <div class="stack" data-past-list></div>
        </section>
      </div>`,
      after: (el) => {
        const mine = version;
        let latest = 0;
        const box = $('[data-shift-live]', el);
        const retry = $('[data-shift-retry]', el);
        redraw = () => { retry.hidden = !activeAttempt(); retry.disabled = Boolean(pending?.busy); };
        invalidate = () => box.querySelectorAll('[data-shift-op]').forEach((control) => { control.disabled = true; });
        redraw();
        const history = pastShifts(el, mine);
        let painted = false;
        retry.addEventListener('click', () => { if (activeAttempt()) transact({}); });
        $('[data-shift-reload]', el).addEventListener('click', () => refresh());
        region(box, async (signal) => {
          const read = ++latest;
          try {
            const data = await api.get('/shift', { signal });
            if (read === latest && mine === version) return data;
          } catch (error) {
            if (read === latest && mine === version) throw error;
          }
          throw new DOMException('Superseded shift read', 'AbortError');
        }, (data, target) => {
          paint(data, target);
          // After an act the list of shifts is read again too (a close adds to it).
          if (painted) history?.(true);
          painted = true;
        });
      },
    };
  }

  return {
    views: { shift: viewShift },
    actions,
    handle,
    leave() {
      version += 1;
      redraw = null;
      invalidate = null;
      activeAttempt();
    },
  };
};
