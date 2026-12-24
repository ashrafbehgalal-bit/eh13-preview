// The staff booking sheet: who signed the waiver, a link for the team, and voiding a wrong signature. Invitations stay in
// this sheet for the current booking. EH13_ROSTER draws the list itself, for the server's answer and the demo alike.

// First what the game master needs before opening the door (who said no to touch, who stays out of pictures, the levels
// chosen), then the players. `extra` adds what stands at a player's end of the row.
window.EH13_ROSTER = ({ players, teamSize, esc, fmt, extra = () => '' }) => {
  const LEVELS = { easy: 'سهل', medium: 'متوسط', hard: 'صعب' };
  const level = (p) => (Object.hasOwn(LEVELS, p.fearLevel) ? LEVELS[p.fearLevel] : '');
  const names = (list) => list.map((p) => `<bdi>${esc(p.name)}</bdi>`).join('، ');
  const line = (kind, title, text = '') => `<div class="brief__line brief__line--${kind}"><b>${title}</b>${text ? `<span>${text}</span>` : ''}</div>`;
  const refused = players.filter((p) => p.touch === false);
  const unknown = players.filter((p) => p.touch !== false && p.touch !== true);
  const hidden = players.filter((p) => !p.filming);
  const missing = Math.max(0, teamSize - players.length);
  const lines = [];
  if (players.length) {
    lines.push(refused.length ? line('stop', `ممنوع لمس (${esc(fmt(refused.length))}):`, names(refused))
      : line('plain', 'ممنوع لمس:', 'محدش من اللي مضوا'));
    if (unknown.length) lines.push(line('warn', 'اللمس مش متسجل:', names(unknown)));
    lines.push(hidden.length ? line('warn', `من غير تصوير (${esc(fmt(hidden.length))}):`, names(hidden))
      : line('plain', 'من غير تصوير:', 'محدش من اللي مضوا'));
    const chosen = Object.entries(LEVELS).map(([key, name]) => [name, players.filter((p) => p.fearLevel === key)])
      .filter(([, list]) => list.length)
      .map(([name, list]) => `<span class="brief__level">${name} (${esc(fmt(list.length))}): ${names(list)}</span>`).join('');
    lines.push(line('plain', 'مستوى الرعب:', chosen || 'مش متسجل'));
  }
  if (missing) lines.push(line('warn', `لسه ${esc(fmt(missing))} ما مضوش:`, 'اختيارهم في اللمس والتصوير مش معروف.'));
  const touchTag = (p) => (p.touch === false ? '<span class="tag tag--stop">ممنوع لمس</span>'
    : p.touch === true ? '<span class="tag">اللمس: نعم</span>' : '<span class="tag tag--warn">اللمس: مش متسجل</span>');
  const row = (p, i) => `<li class="player${p.touch === false ? ' player--stop' : ''}"><div><bdi class="player__name">${esc(p.name)}</bdi>
      <span class="tags">${touchTag(p)}${level(p) ? `<span class="tag">رعب: ${level(p)}</span>` : ''}${p.minor ? '<span class="tag tag--warn">تحت 18</span>' : ''}${p.filming ? '<span class="tag tag--back">موافق على التصوير</span>' : '<span class="tag tag--warn">من غير تصوير</span>'}</span>
      ${p.when ? `<span class="note">${esc(p.when)}</span>` : ''}</div>
    ${extra(p, i)}</li>`;
  return `${lines.length ? `<section class="brief" aria-label="قبل ما تفتح الباب">${lines.join('')}</section>` : ''}
    <p role="status">مضى <b>${esc(fmt(players.length))}</b> من <b>${esc(fmt(teamSize))}</b> لاعب</p>
    ${players.length ? `<ul class="players">${players.map(row).join('')}</ul>` : '<p class="note">لسه محدّش مضى الإقرار.</p>'}`;
};

window.EH13_PLAYERS = function ({ kit, api, region, actSheet, esc, fmt, toast }) {
  const { openSheet, sheet } = kit;
  const dateTime = new Intl.DateTimeFormat('ar-EG-u-nu-latn', {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Cairo',
  });
  const timestamp = (value) => value && Number.isFinite(Date.parse(value))
    ? dateTime.format(new Date(value)) : '—';
  const dismiss = '<button class="btn btn--ghost" value="cancel" formnovalidate>رجوع</button>';
  const role = () => kit.me()?.role ?? kit.me()?.staff?.role;
  const canRead = () => ['owner', 'manager', 'front_desk', 'game_master'].includes(role());
  const canVoid = () => ['owner', 'manager', 'front_desk'].includes(role());
  const canIssue = (b) => canRead() && ['confirmed', 'arrived'].includes(b.crmStatus);
  let active = null;

  function leave() {
    if (!active) return;
    const { body, controller } = active;
    active = null;
    controller.abort();
    if (!body.isConnected) return;
    if (sheet.open) sheet.close();
    body.replaceChildren();
  }

  sheet.addEventListener('close', () => { if (!sheet.open) leave(); });

  function voidSheet(b, player) {
    const path = `/bookings/${encodeURIComponent(b.id)}/players/${encodeURIComponent(player.id)}/void`;
    actSheet({
      title: `إلغاء إقرار · ${b.code}`,
      body: `<p><bdi>${esc(player.name)}</bdi></p>
        <label class="field"><span>السبب</span><input class="input" name="reason" maxlength="300" required></label>
        <p class="note">الإقرار بيفضل متسجل باسمك، بس ما بيتعدّش، ومكانه بيرجع للفريق.</p>`,
      ok: 'الغِ الإقرار',
      run: async (f) => {
        const reason = String(f.get('reason') ?? '').trim();
        if (!reason) throw new api.ApiError(422, 'validation_failed', 'اكتب السبب.');
        await api.post(path, { reason });
        toast('الإقرار اتلغى.');
        show(b);
      },
    });
  }

  function show(b, invite = null) {
    leave();
    const path = `/bookings/${encodeURIComponent(b.id)}/players`;
    const title = `إقرارات الفريق · ${b.code}`;
    const body = '<div data-player-roster></div>' + (invite ? `
      <div class="stack">
        <p class="note">اللينك شغال لحد ${esc(timestamp(invite.expiresAt))} بتوقيت القاهرة. انسخه وابعته للفريق، أو افتحه على جهاز مش داخل عليه حساب موظف.</p>
        <label class="field"><span>لينك الإقرار للفريق</span><input class="input ltr" data-player-url readonly></label>
        <div class="tools"><button class="btn btn--small" type="button" data-player-copy>انسخ اللينك</button></div>
        <p class="note" data-player-copy-status role="status"></p>
      </div>` : '');
    const onOpen = (el) => {
      const controller = new AbortController();
      const current = () => sheet.open && el.isConnected && active?.body === el;
      active = { body: el, controller };
      const go = sheet.querySelector('[data-ok]');
      if (go && !invite) go.disabled = true;
      if (invite) {
        // Beside the panel, wherever it is served from. A developer's machine tells the page where its server is.
        const url = new URL('waiver.html', location.href);
        if (/^https?:/.test(api.base)) url.search = '?api=local';
        url.hash = new URLSearchParams({ token: invite.token }).toString();
        const input = el.querySelector('[data-player-url]');
        input.value = url.href;
        el.querySelector('[data-player-copy]').addEventListener('click', async () => {
          const status = el.querySelector('[data-player-copy-status]');
          try {
            await navigator.clipboard.writeText(input.value);
            if (current()) status.textContent = 'اللينك اتنسخ.';
          } catch {
            if (!current()) return;
            input.select();
            status.textContent = 'اللينك اتحدد. انسخه من الحقل.';
          }
        });
      }
      region(el.querySelector('[data-player-roster]'), () => current()
        ? api.get(path, { signal: controller.signal }) : null, (data, box) => {
        if (!current() || !data) return;
        const { players, teamSize } = data;
        box.innerHTML = window.EH13_ROSTER({
          players: players.map((p) => ({ ...p, when: timestamp(p.signedAt) })), teamSize, esc, fmt,
          extra: (p, i) => (canVoid() ? `<button class="link-quiet" type="button" data-void="${i}">الغِ الإقرار</button>` : ''),
        });
        box.onclick = (event) => {
          const player = players[event.target.closest('[data-void]')?.dataset.void];
          if (player && canVoid()) voidSheet(b, player);
        };
        // A full team may still be given a new link: that is how a leaked one is stopped.
        if (go) {
          go.disabled = false;
          if (players.length >= teamSize) {
            go.textContent = 'طلّع لينك جديد';
            el.querySelector('[data-player-full]')?.removeAttribute('hidden');
          }
        }
      }, { track: false });
    };
    if (!invite && canIssue(b)) {
      actSheet({
        title,
        body: `${body}<p class="note" data-player-full hidden>الفريق كله مضى. اللينك الجديد بيوقف القديم (لو اتبعت لحد غلط). ولو فيه لاعب زيادة، ${canVoid() ? 'دوس «غيّر العدد» على كارت الحجز الأول.' : 'اطلب من الاستقبال يزوّد العدد الأول.'}</p>
          <p class="note">اللينك للفريق ده بس، وشغال لحد نهاية الرحلة. لينك جديد بيوقف أي لينك قديم، وتغيير الميعاد كمان.</p>`,
        ok: 'طلّع لينك للفريق',
        onOpen,
        run: async () => {
          const request = active;
          if (!request || !sheet.open || !canIssue(b)) return;
          const data = await api.post(path, {}, { signal: request.controller.signal });
          if (active !== request || !sheet.open || !request.body.isConnected) return;
          if (typeof data?.token !== 'string' || !data.token || !Number.isFinite(Date.parse(data.expiresAt))) {
            throw new Error('Invalid player invitation');
          }
          show(b, data);
        },
      });
      return;
    }
    openSheet({ title, body, foot: dismiss, onOpen });
  }

  return {
    actions(b) {
      return canRead() && ['confirmed', 'arrived', 'completed'].includes(b.crmStatus)
        ? `<button type="button" data-module="players" data-op="list" data-bid="${esc(b.id)}" class="btn btn--small btn--ghost">الإقرارات</button>` : '';
    },
    handle(action, b) {
      if (action === 'list' && canRead()) show(b);
    },
    leave,
  };
};
