// The tour: the panel explained step by step, part by part, and where things stand (what works today, what waits).
// It opens by itself the first time each account signs in on this browser, and again from "جولة في اللوحة" in the
// menu. A step about a part the signed-in role cannot see is left out.
(() => {
  const UI = window.EH13_CRM_UI;
  if (!UI) return;
  const $ = (s, r = document) => r.querySelector(s);
  const wide = () => matchMedia('(min-width: 1024px)').matches;

  // Wired to the server (crm/live.js): a shorter tour, about what works there today.
  const LIVE_STEPS = [
    {
      title: 'أهلاً في لوحة Escape Hub 13',
      text: 'دي اللوحة اللي الفريق كله بيشتغل عليها. الجولة دي بتعرّفك على الأجزاء اللي شغالة دلوقتي، وبتقولك إيه اللي جاي بعد كده.',
    },
    {
      title: 'الوضع دلوقتي',
      text: `<b>اللوحة متوصلة بالسيرفر، وكل اللي بتشوفه حقيقي.</b>
        <ul><li>كل حجز من الموقع بينزل هنا لوحده.</li>
        <li>اللي تعمله (وصلوا، تأكيد تحويل، حجز يدوي) بيتسجل باسمك.</li>
        <li>رسايل الواتساب بتتبعت بإيدك من موبايل المكان، لحد ما Meta توافق على القوالب.</li></ul>
        الأقسام اللي عليها «قريب» لسه مش متوصلة.`,
    },
    {
      title: 'القايمة',
      text: 'كل حساب بيشوف الأقسام المسموح له بيها بس، والسيرفر هو اللي بيقرر. الرقم جنب «التحويلات» و«رسايل واتساب» يعني فيه حاجة مستنياك، وعند المدير والأونر الرقم جنب «الوردية والخزنة» يعني فيه طلب مستني موافقتكم أو كاش مستني تأكيدك.',
      target: '[data-nav]', drawer: true,
    },
    {
      title: 'النهارده: جدول الوردية',
      text: 'كل بيت ليه عمود، وكل ميعاد صف. الحجز اللي بييجي واتساب أو تليفون بيتعمل من «+ حجز يدوي» في الميعاد الفاضي، عشان الميعاد ما يتحجزش مرتين. وتقدر تمشي لأي يوم قبله أو بعده.',
      route: 'today', target: '.board',
    },
    {
      title: 'الحجوزات',
      text: 'دوّر على أي حجز بالكود أو الاسم أو الرقم، وفي أي يوم لحد 92 يوم. ومن هنا: وصلوا، وغيّر الميعاد، وغيّر العدد، والغي الحجز، على حسب صلاحيتك. وفوق خالص «محتاجة متابعة»: كل حجز فلوسه لسه مستنية حد، ورقمها جنب «الحجوزات».',
      route: 'bookings', need: 'bookings',
    },
    {
      title: 'التحويلات',
      text: 'اللي بعت صورة تحويل InstaPay أو فودافون كاش للعربون، صورته هنا. افتح تطبيق البنك أو المحفظة، ودوّر على نفس المبلغ من الرقم اللي اتبعت منه. لو لقيته داس «الفلوس وصلت» والحجز يتأكد، ولو لأ الحجز بيروح والميعاد يرجع متاح. الصورة لوحدها ما بتأكدش حاجة.',
      route: 'transfers', need: 'transfers',
    },
    {
      title: 'رسايل واتساب',
      text: 'كل رسالة مستنية حد يبعتها: تأكيد الحجز، أو إن صورة التحويل وصلت. «افتح واتساب» بيفتح المحادثة والرسالة جاهزة، وبعد ما تبعتها داس «اتبعتت».',
      route: 'inbox', need: 'inbox',
    },
    {
      title: 'العملاء',
      text: 'كل اللي حجز ليه ملف: حجوزاته، وكام مرة جه، وصرف كام، وموافقاته. للأونر والمدير بس.',
      route: 'customers', need: 'customers',
    },
    {
      title: 'إقرارات الفريق',
      text: 'زرار «الإقرارات» على الحجز بيوريك مين مضى، ومين تحت 18. وفوق خالص: مين قال لأ للمس، ومين من غير تصوير، ومستوى الرعب اللي كل واحد اختاره. «طلّع لينك للفريق» بيعمل لينك تنسخه وتبعته لهم، وكل لاعب يمضي من موبايله.',
      route: 'today', need: 'players',
    },
    {
      title: 'الوردية والخزنة',
      text: 'افتح الوردية برصيد البداية، وسجّل التحصيل والمصروفات (مصروف الاستقبال بيستنى موافقة المدير أو الأونر)، وآخر الليل عدّ الفلوس وقفّل، واكتب كام كاش اتسلّم واختار مين استلمه، واللي استلم يأكد من حسابه. أرصدة الأيام اللي فاتت بتفضل ظاهرة لحد ما تتحصّل، وكمان «سجل الزيارات»: كل زيارة ما جوش أو اتلغت أو اتنقلت أو المطلوب عليها قلّ.',
      route: 'shift', need: 'shift',
    },
    {
      title: 'حسابك',
      text: 'اسمك في القايمة بيفتح «حسابي»: الباسورد، وتطبيق المصادقة، والأجهزة اللي دخلت منها. وعلى جهاز مشترك داس «بدّل الشخص / اخرج» قبل ما تسيبه. الأونر والمدير عندهم كمان «الحسابات والأمان»: الحسابات، والسجل، ووقف الحجز من الموقع.',
      target: '[data-me]', drawer: true,
    },
    {
      title: 'اللي جاي',
      text: 'سجل الرحلات، والحملات، والآراء، وكروت الهدايا، ولوحة الأرقام: كل واحد هيتوصل بالسيرفر في دفعة جاية. الجولة دي تتفتح تاني من «جولة في اللوحة».',
      target: '.side__tools', drawer: true,
    },
  ];

  const STEPS = UI.live ? LIVE_STEPS : window.EH13_DEMO_TOUR(UI);

  let steps = [];
  let at = 0;
  let root = null;
  const pick = () => STEPS.filter((s) => !s.need || UI.sees(s.need));
  const seenKey = () => `eh13-tour-${UI.live ? 'live-' : ''}${UI.user()}`;

  function build() {
    root = document.createElement('div');
    root.className = 'tour';
    root.innerHTML = `<div class="tour__dim"></div><div class="tour__spot"></div>
      <section class="tour__card" role="dialog" aria-modal="true" aria-labelledby="tour-title">
        <p class="tour__count"></p><h2 id="tour-title" class="tour__title"></h2><div class="tour__text"></div>
        <div class="tour__acts"><button class="btn btn--small" type="button" data-next></button><button class="btn btn--small btn--ghost" type="button" data-back>السابق</button><button class="tour__close" type="button" data-close>اقفل الجولة</button></div>
      </section>`;
    document.body.append(root);
    $('[data-next]', root).addEventListener('click', () => (at < steps.length - 1 ? show(at + 1) : close()));
    $('[data-back]', root).addEventListener('click', () => show(at - 1));
    $('[data-close]', root).addEventListener('click', close);
    root.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') close();
      else if (e.key === 'ArrowLeft' && at < steps.length - 1) show(at + 1);
      else if (e.key === 'ArrowRight' && at > 0) show(at - 1);
    });
    addEventListener('resize', place);
  }

  function show(i) {
    at = i;
    const s = steps[i];
    if (s.route && location.hash.slice(2).split('?')[0] !== s.route) location.hash = `#/${s.route}`;
    $('.tour__count', root).textContent = `${i + 1} من ${steps.length}`;
    $('.tour__title', root).textContent = typeof s.title === 'function' ? s.title() : s.title;
    $('.tour__text', root).innerHTML = typeof s.text === 'function' ? s.text() : s.text;
    $('[data-next]', root).textContent = i === steps.length - 1 ? 'تمام، فهمت' : 'التالي';
    $('[data-back]', root).hidden = i === 0;
    // Let the screen change first, then light the part.
    setTimeout(() => {
      UI.drawer(!!s.drawer && !wide());
      const el = s.target ? $(s.target) : null;
      if (el && !el.closest('[hidden]')) el.scrollIntoView({ block: 'center' });
      else if (s.route) scrollTo(0, 0);
      setTimeout(place, 280);
      $('[data-next]', root).focus({ preventScroll: true });
    }, 120);
  }

  function place() {
    if (!root) return;
    const s = steps[at];
    const el = s.target ? $(s.target) : null;
    const spot = $('.tour__spot', root);
    const card = $('.tour__card', root);
    const r = el && !el.closest('[hidden]') ? el.getBoundingClientRect() : null;
    root.classList.toggle('tour--plain', !r || r.width === 0);
    card.style.top = '';
    card.style.bottom = '';
    if (!r || r.width === 0) return;
    const top = Math.max(8, r.top - 6);
    const bottom = Math.min(innerHeight - 8, r.bottom + 6);
    Object.assign(spot.style, { top: `${top}px`, left: `${Math.max(8, r.left - 6)}px`, width: `${Math.min(innerWidth - 16, r.width + 12)}px`, height: `${Math.max(24, bottom - top)}px` });
    // The card stays clear of the lit part: under it if there is room, else over it.
    const h = card.offsetHeight;
    if (!wide()) {
      if (innerHeight - bottom > h + 24) { card.style.top = `${bottom + 12}px`; card.style.bottom = 'auto'; }
      else if (top > h + 24) { card.style.top = `${Math.max(8, top - h - 12)}px`; card.style.bottom = 'auto'; }
    }
  }

  function open() {
    steps = pick();
    if (!root) build();
    root.hidden = false;
    document.documentElement.classList.add('touring');
    show(0);
  }
  function close() {
    if (!root) return;
    root.hidden = true;
    document.documentElement.classList.remove('touring');
    UI.drawer(false);
    try { localStorage.setItem(seenKey(), '1'); } catch { /* fine */ }
    $('[data-tour-start]').focus();
  }

  document.querySelector('[data-tour-start]').addEventListener('click', open);
  const auto = () => {
    let seen = false;
    try { seen = localStorage.getItem(seenKey()) === '1'; } catch { /* fine */ }
    if (!seen) setTimeout(open, 400);
  };
  if (UI.signedIn()) auto();
  document.addEventListener('eh13:open', auto);
})();
