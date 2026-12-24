// The booking counter: pick a house, a day, a time and a team size, and the price for each player follows the team.
//
// With no server (data-endpoint on the counter is empty, as in the committed page and the public preview) it works from
// what is written in the page: the prices below, the pre-rendered times, and the device's clock; "كمّل الحجز" opens the
// walk-through (checkout.js), which books and sends nothing.
// With a server (data-endpoint holds the API's base, "/api/v1" on the live site; docs/api/openapi.yaml) the prices come
// from GET /catalogue and the times from GET /availability, the server's clock and the server's word on which times are
// open. Both are asked for only once the counter is near the screen, and for the picked house only; the page's own
// times and prices stay as the fallback when the server cannot be reached. The checkout (checkout.js) books.
//
// Trying it against the local server (`php artisan serve --port=8010` in server/): open the page on localhost with
// `?api=local` (that is http://localhost:8010/api/v1) or `?api=<a localhost address>`. Only a page on localhost may do
// this, so no link can point the real site at another server.
(() => {
  const form = document.querySelector('.counter');
  if (!form) return;

  // EGP for each player by team size, from docs/00-business-brief.md section 3. Five and over pay 300.
  // The catalogue (GET /catalogue, in piastres) replaces these once it has been read.
  const PRICE = { 3: 400, 4: 350 };
  const tiers = new Map();
  const priceFor = (n) => tiers.get(n) ?? PRICE[n] ?? 300;

  const LOCAL = /^(localhost|127\.0\.0\.1)$/;
  const endpoint = () => {
    const given = (form.dataset.endpoint || '').trim();
    if (given) return given.replace(/\/+$/, '');
    if (!LOCAL.test(location.hostname)) return '';
    const flag = new URLSearchParams(location.search).get('api');
    if (!flag) return '';
    try {
      const url = new URL(flag === 'local' ? 'http://localhost:8010/api/v1' : flag);
      return LOCAL.test(url.hostname) && url.protocol === 'http:' ? url.href.replace(/\/+$/, '') : '';
    } catch { return ''; }
  };
  const api = endpoint();
  // checkout.js reads the base from here.
  if (api) form.dataset.endpoint = api;
  // The venue's evening runs past midnight, so a 1:30 AM journey belongs to the day before. Its day turns at 4 AM in Cairo.
  const ZONE = 'Africa/Cairo';
  const DAY_TURNS_AT = 4 * 60;
  const DAY_MS = 864e5;
  // The days on show: a week, or as many as the catalogue says the site sells (onlineDays), two weeks at the most.
  // The times are asked for two weeks; the server leaves out the days it does not sell.
  const MOST_DAYS = 14;
  let daysShown = 7;
  const TWEEN_MS = 320;

  const root = document.documentElement;
  const houses = [...form.querySelectorAll('.house')];
  // The scene's sets of pictures, and how long one takes to give way to the next (--dur-world in tokens.css).
  const sets = [...document.querySelectorAll('.scene__set')];
  const WORLD_MS = parseFloat(getComputedStyle(root).getPropertyValue('--dur-world')) * 1000 || 3200;
  const unpicked = form.querySelector('[data-unpicked]');
  const team = form.elements.team;
  const help = form.querySelector('.help');
  const nudge = form.querySelector('[data-nudge]');
  const pick = form.querySelector('[data-pick]');
  const next = form.querySelector('[data-next]');
  const daysStep = form.querySelector('[data-days]');
  const whatsapp = form.querySelector('[data-whatsapp-link]');
  const dockPrice = document.querySelector('[data-dock-price]');
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;

  // The house on show. There is none until a door is picked.
  const current = () => houses.find((h) => !h.hidden);
  const checked = (name) => form.querySelector(`input[name="${name}"]:checked`);
  const clamp = (n) => Math.min(Math.max(n || +team.min, +team.min), +team.max);
  const format = (n) => n.toLocaleString('en-US');
  // The team field is a text field with a number pad: a number field shows its figures as Arabic-Indic ones in an Arabic
  // browser. Its limits are kept here, and what a number field would tell assistive technology is said on it.
  const western = (text) => text.replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) & 15));
  const tellTeam = () => {
    team.setAttribute('aria-valuemin', team.min);
    team.setAttribute('aria-valuemax', team.max);
    if (team.value) team.setAttribute('aria-valuenow', team.value);
    else team.removeAttribute('aria-valuenow');
  };
  const setTeam = (n) => { team.value = clamp(n); tellTeam(); };

  // The server's word on the clock (serverNow in GET /availability) less the device's: a phone set wrong still shows the
  // venue's real day and the real time left.
  let offset = 0;
  // Now in Cairo as the venue counts it: its day (UTC midnight of that date) and the minutes since that day began.
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone: ZONE, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const venueNow = () => {
    const at = Object.fromEntries(clock.formatToParts(new Date(Date.now() + offset)).map((part) => [part.type, +part.value]));
    const minutes = at.hour * 60 + at.minute;
    const day = Date.UTC(at.year, at.month - 1, at.day);
    return minutes < DAY_TURNS_AT ? { day: day - DAY_MS, minutes: minutes + 24 * 60 } : { day, minutes };
  };
  // "12:30 ص" is half past midnight of the same evening, so the morning hours count past 24.
  const slotMinutes = (value) => {
    const [time, half] = value.split(' ');
    const [h, m] = time.split(':').map(Number);
    return ((h % 12) + (half === 'م' ? 12 : 24)) * 60 + m;
  };

  const weekday = new Intl.DateTimeFormat('ar-EG', { weekday: 'long', timeZone: 'UTC' });
  const dayOfMonth = new Intl.DateTimeFormat('en-GB', { day: 'numeric', timeZone: 'UTC' });
  const fullDay = new Intl.DateTimeFormat('ar-EG-u-nu-latn', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const NEAR = ['النهارده', 'بكرة'];
  const pickedDay = () => { const day = checked('day'); return day ? { index: +day.dataset.index, date: new Date(+day.value) } : null; };
  const dayName = ({ index, date }) => NEAR[index] ?? `${weekday.format(date)} ${dayOfMonth.format(date)}`;

  // The business date as the server writes it, 2026-12-21, from a day's value.
  const isoDate = (date) => date.toISOString().slice(0, 10);

  // keep: the index of the day to leave picked when the days are drawn again (the server's day differs from the device's).
  const buildDays = (day = venueNow().day, keep = 0) => {
    const rail = daysStep.querySelector('.days');
    rail.textContent = '';
    keep = Math.min(keep, daysShown - 1);
    for (let index = 0; index < daysShown; index += 1) {
      const date = new Date(day + index * DAY_MS);
      const input = Object.assign(document.createElement('input'), { type: 'radio', name: 'day', id: `day-${index}`, value: String(date.getTime()), checked: index === keep });
      input.dataset.index = index;
      const label = Object.assign(document.createElement('label'), { htmlFor: input.id });
      if (NEAR[index]) label.textContent = NEAR[index];
      else label.append(weekday.format(date), Object.assign(document.createElement('small'), { textContent: dayOfMonth.format(date) }));
      rail.append(input, label);
    }
    daysStep.hidden = false;
  };

  // "بعد ساعة و20 دقيقة": Arabic counts one, two, three to ten, and eleven up differently.
  const count = (n, one, two, few, many) => (n === 1 ? one : n === 2 ? two : `${n} ${n <= 10 ? few : many}`);
  const wait = (minutes) => {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return [h && count(h, 'ساعة', 'ساعتين', 'ساعات', 'ساعة'), m && count(m, 'دقيقة', 'دقيقتين', 'دقايق', 'دقيقة')].filter(Boolean).join(' و') || 'دقيقة';
  };

  // ---- The server's side (only when there is an endpoint) ----
  // board: house -> { days: { '2026-12-21': { <minutes>: { id, state } } }, notes: { '2026-12-21': '...' }, at, pending, failed }
  // A server time "15:30" is the same journey as the page's "3:30 م": both are counted in minutes of the venue's evening.
  const board = {};
  let near = false;
  // The slot the visitor holds right now (set by checkout.js): its time stays pickable, as theirs, while it is held.
  let holding = null;
  const serverMinutes = (hhmm) => {
    const [h, m] = hhmm.split(':').map(Number);
    return (h < 12 ? h + 24 : h) * 60 + m;
  };
  const WHY = { held: 'حد بيحجزه دلوقتي', sold: 'اتحجز', blocked: 'مقفول', cutoff: 'الحجز أونلاين لميعاد زي ده خلص' };
  const retry = Object.assign(document.createElement('button'), { type: 'button', className: 'btn btn--sm btn--ghost', textContent: 'جرّبوا تاني' });
  const say = (text, withRetry = false) => {
    next.textContent = text;
    if (withRetry) next.append(' ', retry);
  };

  // While the venue has paused booking from the site, the counter says so and its button opens WhatsApp. The server's
  // word comes with the catalogue and with every reading of the times.
  const pausedLine = form.querySelector('[data-paused]');
  const submit = form.querySelector('button[type="submit"]');
  const bookLabel = submit.textContent;
  let paused = false;
  const setPaused = (word) => {
    if (word !== 'paused' && word !== 'open') return;
    if (paused === (word === 'paused')) return;
    paused = word === 'paused';
    pausedLine.hidden = !paused;
    pausedLine.textContent = paused ? 'الحجز من الموقع واقف دلوقتي. احجزوا معانا على واتساب.' : '';
    submit.textContent = paused ? 'احجزوا على واتساب' : bookLabel;
  };

  // Today, a journey that has already started cannot be picked, and the line under the days says how far off the next one is.
  // With the server's board for the house, each time is as the server says (open, or held, sold, blocked, past or past
  // the cut-off); without it the page's own times and the clock decide.
  const refreshTimes = () => {
    const day = pickedDay();
    const today = day && day.index === 0;
    const now = venueNow().minutes;
    const shown = current();
    const slots = shown ? [...shown.querySelectorAll('input[name="time"]')] : [];
    const own = shown && board[shown.dataset.house];
    const live = own && own.days;
    const date = day && isoDate(day.date);
    const sameDay = (live && date && live[date]) || {};
    slots.forEach((slot) => {
      if (live) {
        const hit = sameDay[slotMinutes(slot.value)];
        const theirs = hit && holding && hit.id === holding.slotId && hit.state === 'held' && Date.now() + offset < holding.until;
        slot.dataset.slot = hit ? hit.id : '';
        slot.disabled = !hit || (hit.state !== 'open' && !theirs);
        slot.labels[0].title = theirs ? 'محجوز لكم' : hit ? WHY[hit.state] || '' : '';
      } else {
        slot.disabled = Boolean(today) && slotMinutes(slot.value) <= now;
      }
      if (slot.disabled) slot.checked = false;
    });
    const first = slots.find((slot) => !slot.disabled);
    if (!shown) { say(''); return; }
    if (api && own && own.pending && !live) { say('بنشوف المواعيد الفاضية…'); return; }
    if (api && own && own.failed && !live) { say('مش قادرين نشوف المواعيد الفاضية دلوقتي، دي المواعيد العادية.', true); return; }
    if (live && own.notes[date]) { say(own.notes[date]); return; }
    if (live && !first && !today) { say('مفيش ميعاد فاضي في اليوم ده، اختاروا يوم تاني.'); return; }
    say(!today ? '' : first ? `الأقرب ${first.value}، بعد ${wait(slotMinutes(first.value) - now)}.` : 'مواعيد النهارده خلصت، اختاروا بكرة.');
  };

  // Figures roll to their new value. A page that is not being painted gets no frames, so the value is also set on a timer.
  const rolling = new WeakMap();
  const write = (el, n) => { if (el instanceof HTMLOutputElement) el.value = format(n); else el.textContent = format(n); };
  const roll = (el, to) => {
    if (!el) return;
    const from = +(el instanceof HTMLOutputElement ? el.value : el.textContent).replace(/,/g, '');
    const run = (rolling.get(el) || 0) + 1;
    rolling.set(el, run);
    if (still || !from || from === to) { write(el, to); return; }
    const start = performance.now();
    const frame = (now) => {
      if (rolling.get(el) !== run) return;
      const progress = Math.min((now - start) / TWEEN_MS, 1);
      write(el, Math.round(from + (to - from) * (1 - (1 - progress) ** 3)));
      if (progress < 1) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    setTimeout(() => { if (rolling.get(el) === run) write(el, to); }, TWEEN_MS + 80);
  };

  const updatePrice = () => {
    const n = clamp(+team.value);
    const each = priceFor(n);
    const nextPrice = priceFor(n + 1);
    roll(form.elements.per, each);
    roll(form.elements.total, each * n);
    roll(dockPrice, each);
    nudge.textContent = n < +team.max && nextPrice < each ? `لو جبتوا واحد كمان، الفرد يدفع ${nextPrice} بدل ${each}.` : '';
  };

  // The ticket names what is picked so far, and the WhatsApp message carries the same choice.
  const updatePick = () => {
    const shown = current();
    const house = shown && shown.querySelector('h3').textContent;
    const day = pickedDay();
    const time = checked('time');
    pick.textContent = house ? [house, day && dayName(day), time && time.value].filter(Boolean).join('، ') : 'اختاروا بيت';
    const text = `عايزين نحجز ${house || 'رحلة'}${day ? ` يوم ${fullDay.format(day.date)}` : ''}${time ? `، ميعاد ${time.value}` : ''}، وعددنا ${team.value}.${form.elements.area.value ? ` ساكنين في ${form.elements.area.value}.` : ''}`;
    whatsapp.href = `https://wa.me/${form.dataset.whatsapp}?text=${encodeURIComponent(text)}`;
  };

  const update = () => { refreshTimes(); updatePrice(); updatePick(); };

  // The scene behind the page shows the picked house's own pictures if it has a set of them (data-for names the
  // house), and the venue's own picture if not. One set fades out as the next fades in. A set that has faded out is
  // taken out of the page, so its pictures are fetched only once its house is picked.
  const fading = new WeakMap();
  const showSet = (set, on) => {
    clearTimeout(fading.get(set));
    if (!on) {
      if (set.hidden) return;
      set.classList.remove('is-on');
      fading.set(set, setTimeout(() => { set.hidden = true; }, root.classList.contains('no-fade') ? 0 : WORLD_MS));
      return;
    }
    set.querySelectorAll('img').forEach((img) => { img.loading = 'eager'; });
    set.hidden = false;
    // A set just put back has its styles worked out once before it lights, so it fades in rather than appearing.
    // Inside a view transition (no-fade on the root) the change is instant anyway, so the page is not made to work
    // its layout out early there: each such stop cost a slow phone tens of milliseconds (measured 2026-11-18).
    if (!root.classList.contains('no-fade')) void set.offsetWidth;
    set.classList.add('is-on');
  };

  // Once the doors come into view, every house's pictures are fetched and decoded, so a pick does not stop to wait for
  // its picture before the page fades into it (a phone stopped for about a second, measured 2026-11-17).
  const doors = form.querySelector('.doors');
  if (doors && 'IntersectionObserver' in window) {
    const warm = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      warm.disconnect();
      sets.forEach((set) => set.querySelectorAll('img').forEach((img) => {
        img.loading = 'eager';
        if (img.decode) img.decode().catch(() => {});
      }));
    }, { rootMargin: '0px 0px 50% 0px' });
    warm.observe(doors);
  }

  // opening is true for the call as the page loads: a link that opens on a house opens in its world at once.
  // After that, a newly picked house is entered slowly.
  // settleLater: a view transition gives the page its fades back itself, once the new world has been drawn.
  const showHouse = (opening = false, settleLater = false) => {
    const picked = form.elements.house.value;
    if (opening) root.classList.add('no-fade');
    // The whole page moves into the picked house's world: its light, its ground and the voice of its name.
    if (picked) root.dataset.world = picked;
    const own = sets.some((set) => set.dataset.for === picked);
    sets.forEach((set) => showSet(set, set.dataset.for ? set.dataset.for === picked : !own));
    houses.forEach((h) => { h.hidden = h.dataset.house !== picked; });
    unpicked.hidden = Boolean(picked);
    // A time belongs to its house, so one picked for another house is dropped.
    form.querySelectorAll('input[name="time"]:checked').forEach((r) => { if (r.closest('.house').hidden) r.checked = false; });
    help.textContent = '';
    whatsapp.hidden = true;
    const shown = current();
    if (shown) {
      team.max = shown.dataset.max;
      setTeam(+team.value);
      // The panel's entrance runs again by itself: the panel was hidden until now, and a hidden element's animation
      // starts afresh when it is shown (forcing it with a reflow stopped a slow phone for no reason).
      shown.classList.add('is-entering');
    }
    update();
    if (opening && !settleLater) {
      void root.offsetWidth;
      root.classList.remove('no-fade');
    }
  };

  // A newly picked house: the browser takes a picture of the page as it is, the page moves into the new world at once
  // underneath, and the old picture fades away over --dur-world (a view transition, styles.css). Gliding the page's
  // colours themselves made the browser rework the whole page on every frame (about 11 frames a second, measured
  // 2026-11-17); the two pictures fade on the graphics card. Where the browser has no view transitions, or under
  // reduced motion, the colours change at once and the scene, its light and its tint still fade.
  // The page stays without its own fades until the browser has drawn the new world for the crossfade, and gets them
  // back then: waiting for that, instead of forcing an early working-out of the whole page, took about a quarter of a
  // second off the pause at the start of a change on a slow phone (measured 2026-11-18). Only the latest change
  // gives them back, so two quick picks cannot undo each other.
  let changes = 0;
  let fade = null;
  const enterHouse = () => {
    if (!document.startViewTransition || still) { showHouse(); return; }
    const mine = ++changes;
    const change = document.startViewTransition(() => showHouse(true, true));
    const settle = () => { if (mine === changes) root.classList.remove('no-fade'); };
    change.ready.then(settle, settle);
    fade = change;
    const over = () => { if (fade === change) fade = null; };
    change.finished.then(over, over);
  };

  // While the crossfade runs, the whole page is one picture and the browser gives a tap to nothing under it: a visitor
  // who picked a house and went straight on to a day was ignored for the 3.2 s of the fade (measured 2026-11-18).
  // So a touch during the fade hurries the rest of it (about a quarter of a second at most), and the tap then goes to
  // what was under the finger. A visitor who only watches still sees the whole slow fade.
  const HURRY = 12;
  let hurriedAt = 0;
  addEventListener('pointerdown', () => {
    if (!fade) return;
    hurriedAt = performance.now();
    document.getAnimations().forEach((a) => {
      if (String(a.effect && a.effect.pseudoElement).startsWith('::view-transition')) a.updatePlaybackRate(HURRY);
    });
  }, true);
  addEventListener('click', (e) => {
    if (e.target !== root || performance.now() - hurriedAt > 2000) return;
    hurriedAt = 0;
    const { clientX: x, clientY: y } = e;
    const deliver = () => {
      const under = document.elementFromPoint(x, y);
      const control = under && under.closest('label, button, a, input, select, textarea, summary');
      if (!control) return;
      if (control.matches('select, textarea, input:not([type="radio"], [type="checkbox"], [type="button"], [type="submit"])')) control.focus();
      else control.click();
    };
    if (fade) fade.finished.then(deliver, deliver); else deliver();
  }, true);


  // ---- Asking the server (only when there is an endpoint) ----
  // Nothing here runs before the counter is near the screen, and nothing touches the page during the arrival or while a
  // change of house is crossfading: a request waits for the fade to end, and so does what it brings back (a fade is a
  // picture of the whole page; the slow phones lost frames to every early piece of work in it, measured 2026-11-18).
  const TIMEOUT = 12000;
  const calm = async () => { while (fade) await fade.finished.then(() => {}, () => {}); };
  const getJson = async (path, fresh = false) => {
    const res = await fetch(api + path, {
      headers: { Accept: 'application/json' },
      cache: fresh ? 'no-store' : 'default',
      signal: AbortSignal.timeout ? AbortSignal.timeout(TIMEOUT) : undefined,
    });
    if (!res.ok) throw new Error(String(res.status));
    return res.json();
  };

  // The prices (GET /catalogue, in piastres) and what the checkout needs of it. A failure leaves the page's own prices:
  // the server checks the total when the slot is held and answers with the right one if it differs.
  let catalogue = null;
  const loadCatalogue = async (fresh = false) => {
    if (!api || (catalogue && !fresh)) return;
    try {
      const data = await getJson('/catalogue', fresh);
      tiers.clear();
      (data.pricing.tiers || []).forEach((tier) => tiers.set(tier.teamSize, tier.perPerson / 100));
      const deposit = data.pricing.deposit;
      catalogue = { holdMinutes: data.holdMinutes, deposit: deposit && deposit.kind === 'fixed' ? deposit.value / 100 : null };
      await calm();
      updatePrice();
      setPaused(data.onlineBooking);
      const sold = Math.min(MOST_DAYS, Math.max(1, Math.floor(data.onlineDays) || 7));
      if (sold !== daysShown) {
        daysShown = sold;
        const first = daysStep.querySelector('input[name="day"]');
        const picked = pickedDay();
        if (first) buildDays(+first.value, picked ? picked.index : 0);
        refreshTimes();
        updatePick();
      }
    } catch { /* the page's own prices stay */ }
  };

  // The times of the picked house (GET /availability): the days from the server's today, each time with its state.
  const loadBoard = (house, force = false) => {
    if (!api || !near || !house) return Promise.resolve();
    const own = board[house] || (board[house] = {});
    if (own.pending) return own.pending;
    if (!force && own.at && Date.now() - own.at < 25000) return Promise.resolve();
    own.failed = false;
    own.pending = (async () => {
      try {
        await calm();
        const data = await getJson(`/availability?house=${encodeURIComponent(house)}&days=${MOST_DAYS}`, force);
        const days = {};
        const notes = {};
        data.days.forEach((day) => {
          notes[day.businessDate] = day.note || '';
          days[day.businessDate] = Object.fromEntries(day.slots.map((slot) => [serverMinutes(slot.localTime), { id: slot.id, state: slot.state }]));
        });
        await calm();
        setPaused(data.onlineBooking);
        const moved = Date.parse(data.serverNow) - Date.now();
        if (Number.isFinite(moved)) offset = moved;
        own.days = days;
        own.notes = notes;
        own.at = Date.now();
        // The device's clock may name another day than the venue's: the days are drawn again from the server's.
        const first = daysStep.querySelector('input[name="day"]');
        if (first && isoDate(new Date(+first.value)) !== data.businessToday) {
          const picked = pickedDay();
          buildDays(Date.parse(`${data.businessToday}T00:00:00Z`), picked ? picked.index : 0);
        }
      } catch {
        own.failed = true;
      } finally {
        own.pending = null;
      }
      await calm();
      refreshTimes();
      updatePick();
    })();
    // The first look at a house says it is looking (the pending state shows in the line under the days).
    if (!own.days && !fade) refreshTimes();
    return own.pending;
  };
  retry.addEventListener('click', () => {
    const shown = current();
    if (!shown) return;
    loadCatalogue();
    loadBoard(shown.dataset.house, true);
    refreshTimes();
  });

  // Near the screen: the first time the counter comes within a screen of the visitor's view.
  const nearView = () => {
    if (near) return;
    near = true;
    loadCatalogue();
    const shown = current();
    if (shown) loadBoard(shown.dataset.house);
  };
  if (api) {
    if ('IntersectionObserver' in window) {
      const watch = new IntersectionObserver((entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        watch.disconnect();
        nearView();
      }, { rootMargin: '0px' });
      watch.observe(form);
    } else {
      addEventListener('load', () => setTimeout(nearView, 3000));
    }
  }

  // What the checkout tells the counter: the slot is the visitor's own while it is held, a time went (take a fresh look
  // and, if asked, bring the visitor back to the times), or the price differs from the catalogue's.
  document.addEventListener('counter:hold', (e) => { holding = e.detail; refreshTimes(); });
  document.addEventListener('counter:refresh', (e) => {
    const shown = current();
    if (!shown || !api) return;
    const { message, focus } = e.detail || {};
    if (message) help.textContent = message;
    loadBoard(shown.dataset.house, true).then(() => {
      if (!focus) return;
      const first = shown.querySelector('input[name="time"]:not(:disabled)');
      if (first) first.focus();
    });
  });
  document.addEventListener('counter:price', () => { loadCatalogue(true); });

  form.addEventListener('change', (e) => {
    if (e.target.name === 'house') {
      // The times of the new house are asked for once its fade is over (loadBoard waits for it).
      enterHouse();
      loadBoard(e.target.value);
    } else {
      update();
    }
  });
  team.addEventListener('input', () => {
    const digits = western(team.value).replace(/\D/g, '');
    if (digits !== team.value) team.value = digits;
    tellTeam();
    update();
  });
  team.addEventListener('blur', () => { setTeam(+team.value); update(); });
  const stepTeam = (by) => { setTeam((+team.value || +team.min) + by); update(); };
  // The arrow keys step it, as they step a number field.
  team.addEventListener('keydown', (e) => {
    const by = e.key === 'ArrowUp' ? 1 : e.key === 'ArrowDown' ? -1 : 0;
    if (!by) return;
    e.preventDefault();
    stepTeam(by);
  });
  form.querySelectorAll('[data-step]').forEach((button) => button.addEventListener('click', () => stepTeam(+button.dataset.step)));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    // Enter in the team field sends the form before the field is left: what is booked is what the field shows.
    setTeam(+team.value);
    update();
    if (paused) {
      // A tab of its own where the browser allows one, so the page stays as it was.
      const tab = window.open(whatsapp.href, '_blank');
      if (tab) tab.opener = null;
      else location.assign(whatsapp.href);
      return;
    }
    if (!current()) {
      help.textContent = 'اختاروا بيت الأول.';
      form.elements.house[0].focus();
      return;
    }
    if (!checked('time')) {
      help.textContent = 'اختاروا ميعاد الأول.';
      const first = current().querySelector('input[name="time"]:not(:disabled)');
      if (first) first.focus();
      return;
    }
    // The checkout (checkout.js) takes it from here: the rules, the name and number, and the deposit.
    const checkout = document.querySelector('[data-checkout]');
    if (!checkout || typeof checkout.showModal !== 'function') {
      help.textContent = 'الحجز الأونلاين لسه مش متوصل، ومفيش حاجة اتبعتت. ابعتوا اختياركم على واتساب.';
      whatsapp.hidden = false;
      return;
    }
    if (!api) {
      help.textContent = '';
      document.dispatchEvent(new CustomEvent('checkout'));
      return;
    }
    // With the server, the booking needs the slot's own id. If the times have not been read yet (or could not be), ask now.
    const shown = current();
    if (!checked('time').dataset.slot) {
      help.textContent = 'بنأكد الميعاد…';
      near = true;
      loadCatalogue();
      await loadBoard(shown.dataset.house, true);
      if (!checked('time')) {
        help.textContent = 'الميعاد ده مبقاش متاح. اختاروا ميعاد تاني.';
        return;
      }
      if (!checked('time').dataset.slot) {
        help.textContent = 'مش قادرين نأكد الميعاد دلوقتي. جرّبوا تاني، أو ابعتوا اختياركم على واتساب.';
        whatsapp.hidden = false;
        return;
      }
    }
    help.textContent = '';
    const players = clamp(+team.value);
    document.dispatchEvent(new CustomEvent('checkout', {
      detail: {
        api,
        house: shown.dataset.house,
        slotId: checked('time').dataset.slot,
        teamSize: players,
        perPerson: priceFor(players),
        expectedTotal: priceFor(players) * players * 100,
        area: form.elements.area.value,
        offset,
        holdMinutes: catalogue && catalogue.holdMinutes,
        deposit: catalogue && catalogue.deposit,
      },
    }));
  });

  // A link can open the page with a house already picked, the way an ad for one house will: the address ends in
  // #tomb, #case or #morgue.
  const asked = [...form.elements.house].find((door) => door.value === location.hash.slice(1));
  if (asked) asked.checked = true;

  buildDays();
  showHouse(true);
  // The clock moves on while the page is open, and (with the server) a time that went since is seen within half a minute.
  const again = () => {
    const shown = current();
    if (api && near && shown && !document.hidden) loadBoard(shown.dataset.house);
  };
  setInterval(() => { refreshTimes(); updatePick(); again(); }, 30000);
  document.addEventListener('visibilitychange', again);
})();
