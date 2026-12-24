// «الحسابات والأمان» on the live panel: the staff's accounts, the record of who used the panel, and each one's own
// account; and, before the panel opens, the new password or the authenticator app the server asks for first.
// The server decides who may do what (openapi: /staff/team, /staff/audit, /staff/me/*, /staff/two-factor); this only
// shows it. A password, a recovery code or the app's key is written with textContent or an input's value, never into a
// title, an address, the browser's storage or the console, and is taken off the page when its sheet or screen closes.
window.EH13_GUARD = ({ kit, api, region, refresh, esc, fmt, stamp, toast, standing }) => {
  const { $, $$, sheet } = kit;
  const { ApiError, WORDS } = api;
  const role = () => kit.me()?.staff?.role;
  const owner = () => role() === 'owner';
  const boss = () => ['owner', 'manager'].includes(role());
  const bad = (field, message) => new ApiError(422, 'validation_failed', message, { field });
  const say = (e) => {
    if (!(e instanceof ApiError)) return WORDS.server;
    return e.message + (e.status === 429 && e.retryAfter ? ` استنى ${Math.max(1, Math.ceil(e.retryAfter / 60))} دقيقة.` : '');
  };

  // ---- a small form -----------------------------------------------------------------------------------------------
  let ids = 0;
  const field = (name, label, attrs = '', hint = '') => {
    ids += 1;
    return `<div class="form-row"><label class="field"><span>${label}</span><input class="input" name="${name}" ${attrs}>${hint ? `<small>${hint}</small>` : ''}</label>
      <p class="err" id="err-${ids}" data-err="${name}" role="alert" hidden></p></div>`;
  };
  const password = (name, label, kind = 'current-password', hint = '') => field(name, label, `type="password" dir="ltr" autocomplete="${kind}" maxlength="200" required`, hint);
  const own = () => password('ownPassword', 'الباسورد بتاعك إنت', 'current-password', 'بنسألك تاني عشان محدش غيرك يعدّل على الحسابات.');
  const general = '<p class="err" data-err="" role="alert" hidden></p>';

  // Its button cannot be pressed twice, what is wrong stands by its field, and after a lost answer the same button
  // tries again. `run` gets the values by name.
  function bind(root, button, run) {
    const inputs = () => $$('input, select, textarea', root);
    const show = (name, text) => {
      const line = $$('[data-err]', root).find((p) => p.dataset.err === name) || $('[data-err=""]', root);
      if (!line) { toast(text); return; }
      line.textContent = text;
      line.hidden = false;
      const input = name && inputs().find((i) => i.name === name);
      if (input) {
        input.setAttribute('aria-invalid', 'true');
        if (line.id) input.setAttribute('aria-describedby', line.id);
        input.focus();
      }
    };
    let busy = false;
    const go = async () => {
      if (busy) return;
      busy = true;
      $$('[data-err]', root).forEach((p) => { p.textContent = ''; p.hidden = true; });
      inputs().forEach((i) => i.removeAttribute('aria-invalid'));
      const values = Object.fromEntries(inputs().filter((i) => i.name).map((i) => [i.name, i.type === 'checkbox' ? i.checked : i.value]));
      const label = button.textContent;
      const held = inputs().filter((i) => !i.disabled);
      held.forEach((i) => { i.disabled = true; });
      button.disabled = true;
      button.textContent = WORDS.busy;
      let failed = null;
      try {
        await run(values);
      } catch (e) {
        failed = e;
      }
      busy = false;
      if (!button.isConnected) return;
      held.forEach((i) => { i.disabled = false; });
      button.disabled = false;
      button.textContent = failed ? WORDS.retry : label;
      if (failed && failed.code !== 'not_signed_in') show(failed.field || '', say(failed));
    };
    button.addEventListener('click', go);
    root.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || !e.target.matches('input:not([type="checkbox"])') || !button.isConnected) return;
      e.preventDefault();
      go();
    });
  }

  // A fresh box inside `host` for one step, so no listener of an earlier step stays on it.
  const step = (host, html) => {
    const box = document.createElement('div');
    box.className = 'stack';
    box.innerHTML = html;
    host.replaceChildren(box);
    return box;
  };

  // Copy, or (where the browser refuses) select the words so they can be copied by hand.
  function copyButton(button, status, text, source, done) {
    button.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(text);
        status.textContent = done;
      } catch {
        getSelection().selectAllChildren(source);
        status.textContent = 'المتصفح ما رضيش ينسخ. الكلام متحدد: انسخه بإيدك.';
      }
    });
  }

  // ---- the sheet --------------------------------------------------------------------------------------------------
  // Its body is emptied as it closes: what was typed or shown does not stay in the page.
  const wipe = () => {
    const body = $('[data-sheet-body]');
    if (body?.hasAttribute('data-guard')) body.replaceChildren();
  };
  sheet.addEventListener('close', () => { if (!sheet.open) wipe(); });
  function openPanel(title) {
    kit.openSheet({ title, body: '', foot: '', onSubmit: () => false });
    const body = $('[data-sheet-body]');
    body.setAttribute('data-guard', '');
    return body;
  }
  function formSheet({ title, html, ok, run }) {
    const body = openPanel(title);
    const box = step(body, `${html}${general}<div class="tools"><button class="btn" type="button" data-go>${ok}</button><button class="btn btn--ghost" value="cancel" formnovalidate>رجوع</button></div>`);
    bind(box, $('[data-go]', box), async (values) => {
      const next = await run(values);
      if (!box.isConnected) return;
      if (next) next(body);
      else sheet.close();
    });
    $('input, select', box)?.focus();
  }

  // ---- the authenticator app --------------------------------------------------------------------------------------
  const codesStep = (host, codes, done) => {
    const box = step(host, `<p><b>دي أكواد الاسترجاع: احفظها دلوقتي، مش هتظهر تاني.</b></p>
      <p class="note">لو الموبايل ضاع، كل كود منها يدخّلك مرة واحدة بدل كود التطبيق. احفظها في مكان غير الموبايل.</p>
      <ul class="codes" data-codes></ul>
      <p class="note" role="status" data-copied></p>
      <div class="tools"><button class="btn btn--ghost" type="button" data-copy>انسخ الأكواد</button><button class="btn" type="button" data-kept>حفظتهم</button></div>`);
    const list = $('[data-codes]', box);
    list.append(...codes.map((code) => Object.assign(document.createElement('li'), { textContent: code })));
    copyButton($('[data-copy]', box), $('[data-copied]', box), codes.join('\n'), list, 'الأكواد اتنسخت.');
    $('[data-kept]', box).addEventListener('click', () => { host.replaceChildren(); done(); });
  };

  // The password (and, for a second app, a code from the first), then the key with its link and QR, then the first code.
  function enrol(host, { again, done }) {
    const start = step(host, `<p class="note">محتاج تطبيق مصادقة على موبايلك (زي Google Authenticator). ${again ? 'التطبيق القديم هيقف بعد ما تفعّل الجديد.' : 'بعد كده كل دخول من جهاز جديد هيطلب منك كود منه.'}</p>
      ${password('password', 'الباسورد بتاعك')}
      ${again ? field('code', 'الكود اللي ظاهر في التطبيق القديم (أو كود استرجاع)', 'dir="ltr" autocomplete="one-time-code" autocapitalize="none" spellcheck="false" maxlength="12" required') : ''}
      ${general}<div class="tools"><button class="btn" type="button" data-go>ابدأ</button></div>`);
    bind(start, $('[data-go]', start), async (v) => {
      if (!v.password) throw bad('password', 'اكتب الباسورد.');
      const r = await api.post('/two-factor', again ? { password: v.password, code: String(v.code).trim() } : { password: v.password });
      if (start.isConnected) keyStep(host, r, done);
    });
    $('input', start).focus();
  }

  function keyStep(host, { secret, otpauthUri }, done) {
    const box = step(host, `<p><b>1.</b> ضيف الحساب في تطبيق المصادقة.</p>
      <a class="btn" data-open>افتح تطبيق المصادقة على الموبايل ده</a>
      <p class="note">أو لو التطبيق على موبايل تاني، صوّر الكود ده منه:</p>
      <div class="qr" data-qr></div>
      <p class="note">أو اكتب المفتاح ده بإيدك في التطبيق:</p>
      <p class="secret secret--key" dir="ltr" data-key></p>
      <div class="tools"><button class="btn btn--small btn--ghost" type="button" data-copy>انسخ المفتاح</button><span class="note" role="status" data-copied></span></div>
      <p><b>2.</b> اكتب الكود اللي ظهر في التطبيق.</p>
      ${field('code', 'كود التحقق (6 أرقام)', 'dir="ltr" inputmode="numeric" autocomplete="one-time-code" maxlength="6" required')}
      ${general}<div class="tools"><button class="btn" type="button" data-go>فعّل</button></div>`);
    const link = $('[data-open]', box);
    if (String(otpauthUri).startsWith('otpauth://')) link.href = otpauthUri;
    else link.hidden = true;
    try { $('[data-qr]', box).append(window.EH13_QR.svg(otpauthUri, 'كود QR لتطبيق المصادقة')); } catch { $('[data-qr]', box).textContent = 'مقدرناش نرسم الكود. اكتب المفتاح بإيدك.'; }
    $('[data-key]', box).textContent = String(secret).replace(/(.{4})(?=.)/g, '$1 ');
    copyButton($('[data-copy]', box), $('[data-copied]', box), secret, $('[data-key]', box), 'المفتاح اتنسخ.');
    let lost = false;
    bind(box, $('[data-go]', box), async (v) => {
      const code = String(v.code).replace(/\s/g, '');
      if (!/^\d{6}$/.test(code)) throw bad('code', 'اكتب الـ 6 أرقام اللي في التطبيق.');
      let r;
      try {
        r = await api.post('/two-factor/confirm', { code });
      } catch (e) {
        // The first try may have got there: then the app is on, and only its codes were lost on the way.
        if (lost && e.status) {
          const me = await api.me().catch(() => null);
          if (me && me.next !== 'two_factor' && me.twoFactor?.enrolled) {
            toast('تطبيق المصادقة اتفعّل. اعمل أكواد استرجاع جديدة من «حسابي».');
            host.replaceChildren();
            done(me);
            return;
          }
        }
        lost = lost || !e.status;
        throw e;
      }
      api.adopt(r.me);
      if (box.isConnected) codesStep(host, r.recoveryCodes, () => done(r.me));
    });
  }

  // ---- before the panel opens -------------------------------------------------------------------------------------
  function first(screen, me, done) {
    const change = me.next === 'password';
    screen.innerHTML = `<p class="gate__brand">Escape Hub 13</p>
      <h1 class="gate__title" tabindex="-1">${change ? 'باسورد جديد' : 'تطبيق المصادقة'}</h1>
      <p class="note">${change ? 'الباسورد اللي دخلت بيه مؤقت. اختار باسورد ليك إنت بس قبل ما تدخل اللوحة.' : 'حسابك لازم يتأمّن بكود من موبايلك قبل ما تدخل اللوحة.'}</p>
      <div data-step-host></div>
      <button class="link-quiet" type="button" data-leave>بدّل الشخص / اخرج</button>`;
    $('[data-leave]', screen).addEventListener('click', (e) => kit.signOut(e.currentTarget));
    const host = $('[data-step-host]', screen);
    if (change) passwordForm(host, { me, label: 'الباسورد اللي دخلت بيه', done });
    else enrol(host, { again: false, done });
    $('.gate__title', screen).focus();
  }

  function passwordForm(host, { me, label, done }) {
    const box = step(host, `<input type="text" name="" autocomplete="username" hidden>
      ${password('currentPassword', label)}
      ${password('newPassword', 'الباسورد الجديد', 'new-password', '12 حرف على الأقل. أسهل حاجة: 4 كلمات ملهاش علاقة ببعض.')}
      ${password('again', 'اكتب الجديد تاني', 'new-password')}
      ${general}<div class="tools"><button class="btn" type="button" data-go>غيّر الباسورد</button></div>`);
    $('input[autocomplete="username"]', box).value = me.staff.username;
    let lost = false;
    bind(box, $('[data-go]', box), async (v) => {
      if (!v.currentPassword) throw bad('currentPassword', `اكتب ${label}.`);
      if ([...v.newPassword].length < 12) throw bad('newPassword', 'الباسورد الجديد 12 حرف على الأقل.');
      if (v.newPassword !== v.again) throw bad('again', 'الاتنين مش زي بعض. اكتبهم تاني.');
      let after;
      try {
        after = await api.put('/me/password', { currentPassword: v.currentPassword, newPassword: v.newPassword });
      } catch (e) {
        // The first try may have got there: then the old password is no longer the one.
        const now = lost && e.status ? await api.me().catch(() => null) : null;
        lost = lost || !e.status;
        if (!now || now.next === 'password' || e.field !== 'currentPassword') throw e;
        after = now;
      }
      api.adopt(after);
      host.replaceChildren();
      done(after);
    });
  }

  // ---- pausing the site's booking ---------------------------------------------------------------------------------
  // One tap and one «أكيد؟», on the transfers and on the record. `standing` paints it again when the state changes.
  function pauseControl(host) {
    const state = kit.me()?.onlineBooking;
    if (!boss() || !state) { host.replaceChildren(); return; }
    const paused = !!state.paused;
    if (host.dataset.paused === String(paused) && host.firstChild) return;
    host.dataset.paused = String(paused);
    const name = paused ? 'افتح الحجز من الموقع تاني' : 'وقّف الحجز من الموقع';
    host.innerHTML = `<div class="pause-row"><p class="note">${paused ? 'الموقع دلوقتي بيبعت الزوار على واتساب. اللي حاجز قبل كده بيكمّل عادي.' : 'لو فيه حجوزات مش حقيقية كتير أو غلطة في الموقع: وقّف الحجز منه، واشتغلوا على واتساب.'}</p>
      <button class="btn btn--small${paused ? '' : ' btn--ghost'}" type="button" data-pause>${name}</button><p class="err" role="alert" data-pause-err></p></div>`;
    const button = $('[data-pause]', host);
    let sure = false;
    button.addEventListener('click', async () => {
      if (!sure) { sure = true; button.textContent = `أكيد؟ ${name}`; return; }
      button.disabled = true;
      button.textContent = WORDS.busy;
      $('[data-pause-err]', host).textContent = '';
      try {
        const answer = await api.put('/online-booking', { paused: !paused });
        standing({ onlineBooking: answer });
        toast(answer.paused ? 'الحجز من الموقع وقف.' : 'الحجز من الموقع اتفتح.');
        refresh();
      } catch (e) {
        if (e.code === 'not_signed_in' || !button.isConnected) return;
        $('[data-pause-err]', host).textContent = say(e);
        button.disabled = false;
        button.textContent = WORDS.retry;
      }
    });
  }

  // ---- the accounts -----------------------------------------------------------------------------------------------
  const roleName = (r) => kit.roleName(r);
  const roles = (picked) => ['owner', 'manager', 'front_desk', 'game_master', 'marketer', 'media_buyer']
    .map((r) => `<option value="${r}"${r === picked ? ' selected' : ''}>${esc(roleName(r))}</option>`).join('');
  const roleField = (picked) => `<div class="form-row"><label class="field"><span>الدور</span><select name="role" required>${picked ? '' : '<option value="">اختار الدور</option>'}${roles(picked)}</select></label><p class="err" data-err="role" role="alert" hidden></p></div>`;

  // The password the server made, shown once.
  const given = (account, answer) => (body) => {
    const box = step(body, `<p>الباسورد المؤقت لحساب <b><bdi data-who></bdi></b> (<span class="ltr" data-user></span>):</p>
      <p class="secret" dir="ltr" data-password></p>
      <div class="tools"><button class="btn" type="button" data-copy>انسخ الباسورد</button><button class="btn btn--ghost" value="cancel" formnovalidate>خلصت</button></div>
      <p class="note" role="status" data-copied></p>
      <p class="note">بيموت بعد 72 ساعة (${esc(stamp(answer.goodUntil))}) أو بعد أول دخول، وأول دخول لازم يغيّره. مش هيظهر تاني: لو ضاع، اعمل باسورد جديد.</p>`);
    $('[data-who]', box).textContent = account.name;
    $('[data-user]', box).textContent = account.username;
    $('[data-password]', box).textContent = answer.temporaryPassword;
    copyButton($('[data-copy]', box), $('[data-copied]', box), answer.temporaryPassword, $('[data-password]', box), 'الباسورد اتنسخ.');
    refresh();
  };

  const done = (text) => { toast(text); refresh(); };
  const path = (a) => `/team/${encodeURIComponent(a.id)}`;

  function newAccount() {
    formSheet({
      title: 'حساب جديد',
      html: `${field('username', 'اسم الدخول (بالإنجليزي)', 'dir="ltr" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="40" required')}
        ${field('name', 'الاسم اللي هيظهر في اللوحة', 'autocomplete="off" maxlength="80" required')}
        ${roleField('')}${own()}`,
      ok: 'اعمل الحساب',
      run: async (v) => {
        const username = v.username.trim().toLowerCase();
        const name = v.name.trim();
        if (!username) throw bad('username', 'اكتب اسم الدخول.');
        if (!name) throw bad('name', 'اكتب الاسم.');
        if (!v.role) throw bad('role', 'اختار الدور.');
        if (!v.ownPassword) throw bad('ownPassword', 'اكتب الباسورد بتاعك.');
        try {
          const r = await api.post('/team', { username, name, role: v.role, ownPassword: v.ownPassword });
          return given(r.account, r);
        } catch (e) {
          // With a lost answer the account may be there already: the list behind shows it.
          if (!e.status) refresh();
          throw e;
        }
      },
    });
  }

  // One act on one account: the owner's own password in the same sheet.
  function act(title, intro, ok, run, fields = '') {
    formSheet({
      title,
      html: `${intro}${fields}${own()}`,
      ok,
      run: async (v) => {
        if (!v.ownPassword) throw bad('ownPassword', 'اكتب الباسورد بتاعك.');
        return run(v);
      },
    });
  }

  function acts(a, what) {
    const who = `<p><b><bdi>${esc(a.name)}</bdi></b> · <span class="ltr">${esc(a.username)}</span></p>`;
    const change = (body, words) => async (v) => { await api.patch(path(a), { ...body, ownPassword: v.ownPassword }); done(words); };
    if (what === 'edit') {
      act('تعديل الحساب', who, 'احفظ', async (v) => {
        const body = {};
        if (v.name.trim() && v.name.trim() !== a.name) body.name = v.name.trim();
        if (v.role !== a.role) body.role = v.role;
        if (!Object.keys(body).length) throw bad('name', 'مفيش حاجة اتغيرت.');
        await api.patch(path(a), { ...body, ownPassword: v.ownPassword });
        done(body.role ? 'الدور اتغيّر، وخرج من كل الأجهزة.' : 'التعديل اتحفظ.');
      }, `${field('name', 'الاسم', `value="${esc(a.name)}" autocomplete="off" maxlength="80" required`)}${roleField(a.role)}<p class="note">لو غيّرت الدور هيخرج من كل الأجهزة، ويدخل تاني بالدور الجديد.</p>`);
    } else if (what === 'off') {
      act('اقفل الحساب', `${who}<p class="note">هيخرج من كل الأجهزة، ومش هيعرف يدخل لحد ما تفتحه.</p>`, 'اقفل الحساب', change({ active: false }, 'الحساب اتقفل.'));
    } else if (what === 'on') {
      act('افتح الحساب', who, 'افتح الحساب', change({ active: true }, 'الحساب اتفتح.'));
    } else if (what === 'require') {
      act('كود الدخول لازم', `${who}<p class="note">هيتطلب منه يفعّل تطبيق المصادقة قبل ما يدخل اللوحة.</p>`, 'خليه لازم', change({ twoFactorRequired: true }, 'بقى لازم يفعّل تطبيق المصادقة.'));
    } else if (what === 'unrequire') {
      act('كود الدخول مش لازم', who, 'خليه مش لازم', change({ twoFactorRequired: false }, 'ما بقاش لازم.'));
    } else if (what === 'password') {
      act('باسورد جديد', `${who}<p class="note">الباسورد القديم هيقف، وهيخرج من كل الأجهزة.</p>`, 'اعمل باسورد جديد', async (v) => {
        const r = await api.post(`${path(a)}/password`, { ownPassword: v.ownPassword });
        return given(a, r);
      });
    } else if (what === 'clear') {
      act('شيل تطبيق المصادقة', `${who}<p class="note">للي ضاع منه الموبايل. تأكد الأول إنه هو اللي طالب.</p>`, 'شيله', async (v) => {
        await api.post(`${path(a)}/two-factor/clear`, { ownPassword: v.ownPassword });
        done('تطبيق المصادقة اتشال من الحساب.');
      });
    } else if (what === 'out') {
      act('طلّعه من كل الأجهزة', who, 'طلّعه', async (v) => {
        const r = await api.post(`${path(a)}/sign-out`, { ownPassword: v.ownPassword });
        done(r.ended ? `خرج من ${fmt(r.ended)} جهاز.` : 'ما كانش داخل من أي جهاز.');
      });
    }
  }

  function accountCard(a) {
    const two = a.twoFactor || {};
    const tags = [
      `<span class="tag">${esc(roleName(a.role))}</span>`,
      a.me ? '<span class="tag tag--back">إنت</span>' : '',
      a.active ? '' : '<span class="tag tag--warn">مقفول</span>',
      a.mustChangePassword ? '<span class="tag tag--new">لسه بالباسورد المؤقت</span>' : '',
      two.enrolled ? '<span class="tag tag--back">تطبيق المصادقة متفعّل</span>' : two.required ? '<span class="tag tag--warn">لازم يفعّل تطبيق المصادقة</span>' : '',
    ].join('');
    const button = (what, label) => `<button class="btn btn--small btn--ghost" type="button" data-acct-act="${what}" aria-label="${esc(`${label}: ${a.name}`)}">${label}</button>`;
    const buttons = owner() ? [
      button('edit', 'تعديل'),
      a.me ? '' : button('password', 'باسورد جديد'),
      a.me ? '' : button(a.active ? 'off' : 'on', a.active ? 'اقفل الحساب' : 'افتح الحساب'),
      a.me || !a.sessions ? '' : button('out', 'طلّعه من كل الأجهزة'),
      button(two.required ? 'unrequire' : 'require', two.required ? 'كود الدخول مش لازم' : 'خلي كود الدخول لازم'),
      a.me || !two.enrolled ? '' : button('clear', 'شيل تطبيق المصادقة'),
    ].join('') : '';
    return `<section class="card stack--tight acct" data-acct="${esc(a.id)}">
      <div class="card__head"><h2><bdi>${esc(a.name)}</bdi> <span class="muted small ltr">${esc(a.username)}</span></h2><span class="tags">${tags}</span></div>
      <p class="note">${a.lastLoginAt ? `آخر دخول ${esc(stamp(a.lastLoginAt))}` : 'لسه ما دخلش'} · ${a.sessions ? `داخل دلوقتي على ${fmt(a.sessions)} جهاز` : 'مش داخل دلوقتي'}</p>
      ${buttons ? `<div class="tools">${buttons}</div>` : ''}</section>`;
  }

  function accounts(el) {
    const box = $('[data-live]', el);
    let list = [];
    box.addEventListener('click', (e) => {
      const b = e.target.closest('[data-acct-act], [data-acct-new]');
      if (!b || !owner()) return;
      if (b.hasAttribute('data-acct-new')) { newAccount(); return; }
      const a = list.find((x) => String(x.id) === b.closest('[data-acct]').dataset.acct);
      if (a) acts(a, b.dataset.acctAct);
    });
    region(box, (signal) => api.get('/team', { signal }), (data) => {
      list = data.staff;
      box.innerHTML = `${owner() ? '<div class="tools"><button class="btn" type="button" data-acct-new>+ حساب جديد</button></div>' : '<p class="note">إنت بتشوف الحسابات. التعديل عليها للأونر.</p>'}
        ${list.map(accountCard).join('')}`;
    });
  }

  // ---- the record -------------------------------------------------------------------------------------------------
  // What happened, and for an alert what to do about it.
  const KINDS = {
    signed_in: ['دخول على اللوحة', 'دخول من متصفح جديد', 'لو مش هو، اعمل له باسورد جديد من «الحسابات».'],
    sign_in_failed: ['باسورد غلط'],
    locked_out: ['الدخول وقف من كتر الغلط', 'محاولات دخول غلط كتير على حساب', 'لو مش هو اللي بيحاول، اعمل له باسورد جديد.'],
    signed_out: ['خرج من اللوحة'],
    password_changed: ['غيّر الباسورد'],
    password_given: ['اتعمل باسورد جديد لحساب', '', 'لو مش إنت اللي طلبته، اقفل الحساب من «الحسابات».'],
    two_factor_on: ['اتفعّل تطبيق المصادقة'],
    two_factor_cleared: ['اتشال تطبيق المصادقة من حساب', '', 'لو مش بعلمك، اقفل الحساب من «الحسابات».'],
    recovery_code_used: ['حد دخل بكود استرجاع', '', 'لو مش هو، اعمل له باسورد جديد حالًا.'],
    account_made: ['اتعمل حساب جديد', '', 'لو مش بعلمك، اقفله من «الحسابات».'],
    account_changed: ['حساب اتعدّل', 'صلاحيات حساب زادت', 'لو مش بعلمك، رجّعها زي ما كانت من «الحسابات».'],
    account_off: ['حساب اتقفل'],
    account_on: ['حساب كان مقفول اتفتح', '', 'لو مش بعلمك، اقفله من «الحسابات».'],
    sessions_ended: ['حساب خرج من كل الأجهزة'],
    customers_listed: ['فتح قايمة العملاء', 'حساب فتح بيانات عملاء كتير', 'اسأل صاحبه، ولو مش هو اعمل له باسورد جديد.'],
    customer_opened: ['فتح ملف عميل'],
    booking_paused: ['الحجز من الموقع وقف', '', 'لما تخلصوا، افتحه تاني من فوق.'],
    booking_opened: ['الحجز من الموقع اتفتح'],
    pictures_cleared: ['صور تحويلات اتشالت مرة واحدة'],
    pictures_piling_up: ['صور تحويلات كتير مستنية مراجعة', '', 'افتح «التحويلات»، ولو شكلها مش حقيقي وقّف الحجز من الموقع.'],
    files_changed: ['ملفات الموقع على السيرفر اتغيّرت', '', 'كلّم اللي بيشغّل السيرفر حالًا.'],
    backup_late: ['آخر نسخة احتياطية قديمة', '', 'كلّم اللي بيشغّل السيرفر.'],
  };
  function eventRow(ev, seen) {
    const [plain, loud, todo] = Object.hasOwn(KINDS, ev.kind) ? KINDS[ev.kind] : [ev.kind];
    const title = (ev.alert && loud) || plain;
    const count = Number(ev.count) > 1 ? (ev.kind === 'customers_listed' ? `${fmt(ev.count)} عميل` : `${fmt(ev.count)} مرة`) : '';
    const facts = [
      esc(stamp(ev.at)),
      ev.account ? `الحساب: <bdi>${esc(ev.account)}</bdi>` : '',
      ev.actor && ev.actor !== ev.account ? `مين عملها: <bdi>${esc(ev.actor)}</bdi>` : '',
      ev.device ? `<bdi>${esc(ev.device)}</bdi>` : '',
      // The address is kept only as a mark: the same mark is the same place.
      ev.address ? `من مكان <bdi class="ltr">#${esc(String(ev.address).slice(0, 6))}</bdi>` : '',
      count,
    ].filter(Boolean).join(' · ');
    return `<li class="event${ev.alert ? ' event--alert' : ''}" data-event="${esc(ev.id)}">
      <p class="event__what">${ev.alert ? '<span class="tag tag--warn">تنبيه</span> ' : ''}${ev.alert && ev.id > seen ? '<span class="tag tag--new">جديد</span> ' : ''}<b>${esc(title)}</b></p>
      <p class="note">${facts}</p>${ev.alert && todo ? `<p class="event__do">${esc(todo)}</p>` : ''}</li>`;
  }

  function record(el) {
    const fresh = $('[data-unseen]', el);
    const box = $('[data-live]', el);
    let only = false;

    // What was not seen yet leads, whatever came after it.
    region(fresh, (signal) => api.get('/audit?alerts=1', { signal }), (data) => {
      const list = data.events.filter((ev) => ev.id > (data.seenUpTo || 0));
      fresh.innerHTML = list.length ? `<section class="card waiting"><div class="card__head"><h2>تنبيهات لسه ما اتشافتش</h2><button class="btn btn--small" type="button" data-seen>شفتهم</button></div>
        <ul class="events">${list.map((ev) => eventRow(ev, data.seenUpTo || 0)).join('')}</ul><p class="err" role="alert" data-seen-err></p></section>` : '';
      const button = $('[data-seen]', fresh);
      button?.addEventListener('click', async () => {
        button.disabled = true;
        button.textContent = WORDS.busy;
        try {
          await api.post('/audit/seen', { upTo: Math.max(...list.map((ev) => ev.id)) });
          standing({ alertCount: 0 });
          fresh.replaceChildren();
          load();
        } catch (e) {
          if (e.code === 'not_signed_in' || !button.isConnected) return;
          $('[data-seen-err]', fresh).textContent = say(e);
          button.disabled = false;
          button.textContent = WORDS.retry;
        }
      });
    }, { track: false });

    function load() {
      const rows = [];
      let next = null;
      let seen = 0;
      const wanted = only;
      const page = async (signal) => {
        const query = [wanted ? 'alerts=1' : '', next ? `before=${encodeURIComponent(next)}` : ''].filter(Boolean).join('&');
        const r = await api.get(`/audit${query ? `?${query}` : ''}`, { signal });
        rows.push(...r.events);
        next = r.nextBefore;
        seen = r.seenUpTo || 0;
      };
      const paint = () => {
        box.innerHTML = `<section class="card">${rows.length ? `<ul class="events">${rows.map((ev) => eventRow(ev, seen)).join('')}</ul>` : `<p class="empty">${wanted ? 'مفيش تنبيهات.' : 'لسه مفيش حاجة متسجلة.'}</p>`}
          ${next ? '<div class="more"><button class="btn btn--ghost" type="button" data-older>اعرض أقدم</button></div>' : ''}</section>`;
        const more = $('[data-older]', box);
        more?.addEventListener('click', async () => {
          more.disabled = true;
          more.textContent = WORDS.busy;
          try {
            await page();
            if (more.isConnected && wanted === only) paint();
          } catch (e) {
            if (e.code === 'not_signed_in' || !more.isConnected) return;
            toast(say(e));
            more.disabled = false;
            more.textContent = WORDS.retry;
          }
        });
      };
      region(box, async (signal) => { rows.length = 0; next = null; await page(signal); }, () => { if (wanted === only) paint(); });
    }
    $$('[data-only]', el).forEach((chip) => chip.addEventListener('click', () => {
      only = chip.dataset.only === '1';
      $$('[data-only]', el).forEach((c) => c.setAttribute('aria-pressed', String(c === chip)));
      load();
    }));
    pauseControl($('[data-pause-control]', el));
    load();
  }

  // ---- my own account ---------------------------------------------------------------------------------------------
  function mine(el) {
    const me = () => kit.me();
    const twoBox = $('[data-two]', el);
    const paintTwo = () => {
      const two = me().twoFactor || {};
      const left = two.recoveryCodesLeft;
      twoBox.innerHTML = `<div class="card__head"><h2>تطبيق المصادقة</h2><span class="tag ${two.enrolled ? 'tag--back' : 'tag--warn'}">${two.enrolled ? 'متفعّل' : 'مش متفعّل'}</span></div>
        ${two.enrolled ? `<p class="note">${left === undefined || left === null ? 'معاك أكواد استرجاع لو الموبايل ضاع.' : `فاضل ${fmt(left)} من أكواد الاسترجاع.`}${left !== undefined && left !== null && left <= 2 ? ' اعمل أكواد جديدة.' : ''}</p>
          <div class="tools"><button class="btn btn--small btn--ghost" type="button" data-again>موبايل جديد</button><button class="btn btn--small btn--ghost" type="button" data-codes-new>أكواد استرجاع جديدة</button></div>`
          : two.available ? `<p class="note">كود من موبايلك فوق الباسورد: لو حد عرف الباسورد، مش هيعرف يدخل.</p><div class="tools"><button class="btn btn--small" type="button" data-on>فعّل تطبيق المصادقة</button></div>`
            : '<p class="note">لسه مش متفتح للحساب ده.</p>'}`;
      const enrolSheet = (title, again) => {
        const body = openPanel(title);
        enrol(body, {
          again,
          done: (after) => {
            me().twoFactor = after.twoFactor;
            sheet.close();
            if (twoBox.isConnected) { paintTwo(); devices(); }
          },
        });
      };
      $('[data-on]', twoBox)?.addEventListener('click', () => enrolSheet('فعّل تطبيق المصادقة', false));
      $('[data-again]', twoBox)?.addEventListener('click', () => enrolSheet('موبايل جديد', true));
      $('[data-codes-new]', twoBox)?.addEventListener('click', () => formSheet({
        title: 'أكواد استرجاع جديدة',
        html: `<p class="note">الأكواد القديمة كلها هتقف.</p>${password('password', 'الباسورد بتاعك')}
          ${field('code', 'الكود اللي ظاهر في التطبيق', 'dir="ltr" inputmode="numeric" autocomplete="one-time-code" maxlength="6" required')}`,
        ok: 'اعمل أكواد جديدة',
        run: async (v) => {
          if (!v.password) throw bad('password', 'اكتب الباسورد.');
          const r = await api.post('/two-factor/recovery-codes', { password: v.password, code: String(v.code).replace(/\s/g, '') });
          me().twoFactor = { ...me().twoFactor, recoveryCodesLeft: r.recoveryCodes.length };
          return (body) => codesStep(body, r.recoveryCodes, () => { sheet.close(); if (twoBox.isConnected) paintTwo(); });
        },
      }));
    };

    const list = $('[data-devices]', el);
    function devices() {
      region(list, (signal) => api.get('/me/devices', { signal }), (data) => {
        list.innerHTML = `${data.devices.length ? `<ul class="events">${data.devices.map((d) => `<li class="event"><p class="event__what"><b><bdi>${esc(d.label)}</bdi></b>${d.current ? ' <span class="tag tag--back">ده اللي إنت عليه</span>' : ''}</p>
          <p class="note">أول مرة ${esc(stamp(d.firstSeen))} · آخر مرة ${esc(stamp(d.lastSeen))}${d.trustedUntil ? ` · مش بيتسأل عن الكود لحد ${esc(stamp(d.trustedUntil))}` : ''}</p></li>`).join('')}</ul>` : '<p class="note">مفيش متصفحات محفوظة.</p>'}
          <p class="note">لو فيه حاجة مش بتاعتك: انسى كل المتصفحات، وغيّر الباسورد.</p>
          <div class="tools"><button class="btn btn--small btn--ghost" type="button" data-forget>انسى كل المتصفحات</button></div><p class="err" role="alert" data-forget-err></p>`;
        const button = $('[data-forget]', list);
        let sure = false;
        button.addEventListener('click', async () => {
          if (!sure) { sure = true; button.textContent = 'أكيد؟ اخرج من كل الأجهزة التانية'; return; }
          button.disabled = true;
          button.textContent = WORDS.busy;
          try {
            await api.del('/me/devices');
            toast('اتنسوا كلهم، وأي دخول تاني على حسابك اتقفل.');
            devices();
          } catch (e) {
            if (e.code === 'not_signed_in' || !button.isConnected) return;
            $('[data-forget-err]', list).textContent = say(e);
            button.disabled = false;
            button.textContent = WORDS.retry;
          }
        });
      }, { track: false });
    }

    const host = $('[data-password-host]', el);
    const change = () => passwordForm(host, {
      me: me(),
      label: 'الباسورد الحالي',
      done: (after) => {
        if (after.twoFactor) me().twoFactor = after.twoFactor;
        toast('الباسورد اتغيّر، وأي جهاز تاني داخل على حسابك خرج.');
        if (!host.isConnected) return;
        change();
        devices();
      },
    });
    change();
    paintTwo();
    devices();
  }

  // ---- the screen ----------------------------------------------------------------------------------------------------
  function view(tab) {
    const staff = kit.me().staff;
    const tabs = boss() ? `<nav class="chips" aria-label="الحسابات والأمان">${[['', 'الحسابات', '#/team'], ['log', 'السجل', '#/team?tab=log'], ['me', 'حسابي', '#/team?tab=me']]
      .map(([key, name, href]) => `<a class="chip" href="${href}"${key === tab ? ' aria-current="page"' : ''}>${name}</a>`).join('')}</nav>` : '';
    const parts = {
      '': '<div data-live class="stack"></div>',
      log: `<div data-pause-control></div><div data-unseen></div>
        <div class="chips" role="group" aria-label="اعرض"><button class="chip" type="button" data-only="0" aria-pressed="true">الكل</button><button class="chip" type="button" data-only="1" aria-pressed="false">التنبيهات بس</button></div>
        <div data-live class="stack"></div>`,
      me: `<section class="card"><h2><bdi>${esc(staff.name)}</bdi></h2><p class="note"><span class="ltr">${esc(staff.username)}</span> · ${esc(roleName(staff.role))}</p></section>
        <section class="card stack"><h2>غيّر الباسورد</h2><div data-password-host></div></section>
        <section class="card stack--tight" data-two></section>
        <section class="card stack"><h2>الأجهزة والمتصفحات</h2><div data-devices class="stack"></div></section>`,
    };
    return {
      title: boss() ? 'الحسابات والأمان' : 'حسابي',
      sub: '',
      html: `<div class="stack guard">${tabs}${parts[tab]}</div>`,
      after: (el) => {
        if (tab === '') accounts(el);
        else if (tab === 'log') record(el);
        else mine(el);
      },
    };
  }

  return {
    views: {
      team: (params) => view(['log', 'me'].includes(params.get('tab')) ? params.get('tab') : ''),
      account: () => view('me'),
    },
    first,
    pauseControl,
    leave() {
      if (!$('[data-sheet-body]')?.hasAttribute('data-guard')) return;
      if (sheet.open) sheet.close();
      wipe();
    },
  };
};
