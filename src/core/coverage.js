// تغطية صفقات كل عملة من اشتراك بثها (اشتراك لكل عملة):
//  - متى يصبح سجل صفقات العملة كاملاً (منذ إطلاقها، أو من لحظة معينة)، فلا تُحسب مؤشرات من سجل ناقص.
//  - الصفقة التي تصل قبل حدث إطلاق عملتها (قنّاصة نفس البلوك) تنتظر قليلاً ثم تُضاف.
//  - فحص الاكتمال بتسلسل الاحتياطي: كل حدث صفقة يحمل احتياطي SOL الحقيقي بعده، والفرق بين صفقتين متتاليتين
//    يساوي مبلغ الثانية بالضبط. أي فرق آخر = صفقة فاتت البث بينهما → تُجلب من البلوكتشين فوراً.
//  - وآخر صفقات العملة (التي لا تليها صفقة تكشفها): من تغيّر احتياطي منحناها في بث المنحنيات المستقل.
//  - نسبة الاكتمال = الصفقات التي وصلت من البث ÷ كل الصفقات المعروفة (البث + المجلوبة).
//  - الصفقة الفائتة المفردة تُجلب في الخلفية والعملة تبقى معروضة (لا نخفي بياناتها لأجل صفقة واحدة).
//  - عند انقطاع اشتراك عملة (اتصاله انقطع، أو أُوقف لخمولها): نحفظ آخر احتياطي معروف لها. بعد عودة الاشتراك،
//    أول صفقة (أو قراءة منحناها) تحسم: احتياطي «قبل» يطابق المحفوظ = لم يفتها شيء؛ وإلا تُجلب صفقات الانقطاع فقط.
//    وحتى الحسم تُعرض «تقريبية».

export const COVER = {
  BIRTH_SLACK_MS: 3000, // البث حي قبل رصد الإطلاق بثلاث ثوانٍ على الأقل → السجل كامل منذ الإطلاق بدون جلب
  PARK_MS: 15_000,      // مدة انتظار صفقة لعملة لم يصل إطلاقها بعد
  PARK_MAX: 20_000,
  MISS_CHECK_MS: 8000,  // مهلة وصول صفقة تغيّر الاحتياطي قبل اعتبارها فائتة
};

export class StreamCoverage {
  /**
   * live(coin): هل اشتراك صفقات العملة مؤكد وحي الآن. slotFor(coin): أعلى بلوك وصل على اتصالها.
   * readCurves(coins): قراءة فورية لاحتياطي منحنياتها → Map(mint → حالة).
   */
  constructor({ tracker, fill, now = () => Date.now(), setTimer = (f, ms) => setTimeout(f, ms), onMiss = () => {}, live = () => false, slotFor = () => null, readCurves = null, cfg = COVER }) {
    Object.assign(this, { tracker, fill, now, setTimer, onMiss, live, slotFor, readCurves, cfg });
    this.parked = new Map(); this.parkedN = 0;
    // live: صفقات وصلت من البث، breaks: فجوات اكتُشفت بتسلسل الاحتياطي، tail: آخر صفقات فاتت (من بث المنحنيات)،
    // curveOk: تغيّرات احتياطي وصلت صفقتها من البث (مع tail = نسبة الاكتمال)
    this.checks = { live: 0, curveOk: 0, breaks: 0, tail: 0, repairs: 0, gaps: 0 };
  }

  // ── صفقات لعملات لم يصل إطلاقها بعد ──
  park(ev, sig, slot, t) {
    if (this.parkedN >= this.cfg.PARK_MAX) return;
    let a = this.parked.get(ev.mint);
    if (!a) this.parked.set(ev.mint, (a = []));
    a.push({ ev, sig, slot, t }); this.parkedN++;
  }

  unpark(coin) {
    const a = this.parked.get(coin.mint);
    if (!a) return;
    this.parked.delete(coin.mint); this.parkedN -= a.length;
    for (const p of a) this.tracker.addTrade(coin.mint, p.ev, p.sig, p.slot, p.t);
  }

  prune(now = this.now()) {
    for (const [m, a] of this.parked) {
      const keep = a.filter((p) => now - p.t <= this.cfg.PARK_MS);
      this.parkedN -= a.length - keep.length;
      if (keep.length) this.parked.set(m, keep); else this.parked.delete(m);
    }
  }

  /**
   * جلب ما فات من صفقات عملة من البلوكتشين (بعد توقيع معيّن، أو آخر صفقة معروفة، أو منذ إطلاقها).
   * hold: لا نعرف حجم ما فات (بداية تغطية أو انقطاع البث) → العملة «تقريبية» حتى يكتمل الجلب، وإن تعذر
   *       يصبح سجلها كاملاً من الآن فقط. بدونه (صفقة فائتة مفردة): جلب في الخلفية والتغطية كما هي.
   * العملة المرصودة لحظة إطلاقها يصبح سجلها كاملاً منذ الإطلاق.
   */
  repair(coin, at = this.now(), from = null, hold = true) {
    if (!this.tracker.coins.has(coin.mint)) return;
    const birth = coin.fresh && !!coin.sig;
    const until = from || coin.lastSig || (birth ? coin.sig : null);
    if (!until) { if (coin.tradeCov == null || coin.covHold) coin.tradeCov = at; coin.covHold = false; return; }
    const hadCov = coin.tradeCov != null;
    if (hold) coin.covHold = true;
    this.checks.repairs++;
    this.fill.request(coin.mint, {
      until, includeSig: birth && !coin.devSeen ? coin.sig : null,
      onDone: (ok) => {
        if (!hold) return; // صفقة مفردة: أُضيفت إن وُجدت، والتغطية لم تتغير
        if (ok) { if (!hadCov) coin.tradeCov = birth ? coin.createdAt - 1 : at; }
        else coin.tradeCov = at; // تعذر الجلب بعد انقطاع: السجل كامل من الآن فقط
        coin.covHold = false;
      },
    });
  }

  /** عملة جديدة في المتتبع: صفقاتها التي سبقت إطلاقها تُضاف. */
  added(coin) { if (coin) this.unpark(coin); return coin; }

  /**
   * اشتراك صفقات العملة تأكد (أول مرة، أو بعد انقطاع/خمول): أول مرة نجلب ما سبق التأكيد (منذ الإطلاق للعملة
   * المرصودة لحظتها)؛ وبعد انقطاع نحسم هل فاتها شيء.
   */
  up(coin, t = this.now()) {
    if (!coin || coin.phase !== 'curve') return;
    if (coin.gapCheck) {
      const g = coin.gapCheck;
      // بث المنحنيات حي منذ قبل الانقطاع → آخر احتياطي عندنا حديث، فنحسم فوراً؛ وإلا نقرأ المنحنى الآن
      const steady = this.tracker.curvesLiveSince != null && this.tracker.curvesLiveSince <= g.at;
      if (steady) { this.decide(coin, coin.acctSol ?? coin.chain?.realSol ?? null, t); return; }
      if (!this.readCurves) { this.gapRepair(coin, t); return; }
      Promise.resolve().then(() => this.readCurves([coin])).then(
        (m) => { if (coin.gapCheck) this.decide(coin, m.get(coin.mint)?.realSol ?? null, t); },
        () => { if (coin.gapCheck) this.gapRepair(coin, t); },
      );
      return;
    }
    if (coin.tradeCov == null) this.repair(coin, t);
  }

  /**
   * انقطع اشتراك العملة (اتصاله انقطع → hold: «تقريبية» حتى الحسم؛ أو أُوقف لخمولها → بلا تعليم).
   * نحفظ آخر احتياطي معروف لنحسم عند عودته.
   */
  gap(coin, t = this.now(), hold = true) {
    if (!coin || coin.tradeCov == null) return;
    if (hold) this.checks.gaps++;
    if (!coin.gapCheck) {
      const sol = coin.chainSol ?? (coin.chain?.realSol != null ? Math.round(coin.chain.realSol * 1e9) : null);
      coin.gapCheck = { sol, sig: coin.chainSig || coin.lastSig || null, at: t };
    }
    if (hold) coin.covHold = true;
  }

  /** جلب صفقات الانقطاع لعملة (من آخر صفقة قبله)، وهي «تقريبية» حتى يكتمل. */
  gapRepair(coin, t = this.now()) {
    const g = coin.gapCheck; delete coin.gapCheck;
    this.repair(coin, t, g?.sig || null, true);
  }

  /** حسم عملة بعد الانقطاع باحتياطي معروف الآن: مطابق لما قبل الانقطاع = لم يفتها شيء. */
  decide(coin, realSol, t = this.now()) {
    const g = coin.gapCheck;
    if (!g) return;
    if (realSol != null && g.sol != null && Math.round(realSol * 1e9) === g.sol) { delete coin.gapCheck; coin.covHold = false; return; }
    this.gapRepair(coin, t);
  }

  /**
   * تغيّر احتياطي منحنى من بثه المستقل (أسرع من بث الصفقات): صفقته يجب أن تصل من البث. نحكم فقط بعد أن يتجاوز
   * البث هذا البلوك (تأخر البث نفسه ليس فقداً)، أو تتطابق آخر صفقة وصلت مع الاحتياطي الجديد.
   */
  curve(coin, a, slot) {
    if (!coin) return;
    const prev = coin.acctSol; coin.acctSol = a.realSol;
    if (coin.phase !== 'curve' || slot == null || prev == null || Math.abs(a.realSol - prev) <= 1e-9) return;
    if (!this.live(coin) || coin.tradeCov == null || coin.covHold) return;
    const target = Math.round(a.realSol * 1e9);
    const check = (tries) => {
      if (coin.phase !== 'curve' || !this.tracker.coins.has(coin.mint)) return;
      if (coin.lastSlot >= slot || coin.chainSol === target) { this.checks.curveOk++; return; } // وصلت (أو وصل ما بعدها)
      if (coin.covHold || !this.live(coin)) return; // انقطاع أو ترميم جارٍ: يُحسم عند عودة الاشتراك
      const ss = this.slotFor(coin);
      if (ss != null && ss < slot + 3 && tries < 6) { this.setTimer(() => check(tries + 1), 5000); return; } // البث لم يصل لهذا البلوك بعد
      this.checks.tail++;
      this.onMiss(coin);
      this.repair(coin, this.now(), null, false);
    };
    this.setTimer(() => check(0), this.cfg.MISS_CHECK_MS);
  }

  /**
   * تسلسل احتياطي العملة من صفقات البث بترتيبها: الاحتياطي قبل الصفقة = بعدها ∓ مبلغها، ويجب أن يساوي
   * الاحتياطي بعد الصفقة السابقة. الفرق = صفقة (أو أكثر) فاتت بينهما → نجلب ما بعد الصفقة السابقة.
   */
  chain(coin, ev, sig, slot) {
    if (slot == null || (coin.chainSlot != null && slot < coin.chainSlot)) return; // وصلت متأخرة عن ترتيبها: لا تُقارن
    const lam = (x) => Math.round(x * 1e9);
    const before = ev.isBuy ? lam(ev.realSol) - lam(ev.sol) : lam(ev.realSol) + lam(ev.sol);
    const prevSig = coin.chainSig;
    // أول صفقة بعد عودة الاشتراك تحسم: احتياطيها «قبل» = آخر احتياطي قبل الانقطاع → لم يفتها شيء
    if (coin.gapCheck && this.live(coin)) {
      const g = coin.gapCheck;
      if (g.sol != null && Math.abs(before - g.sol) <= 2) { delete coin.gapCheck; coin.covHold = false; }
      else this.gapRepair(coin);
      coin.chainSol = lam(ev.realSol); coin.chainSlot = slot; coin.chainSig = sig;
      return;
    }
    if (coin.chainSol != null && Math.abs(before - coin.chainSol) > 2 && coin.tradeCov != null && !coin.covHold && this.live(coin)) {
      this.checks.breaks++;
      this.onMiss(coin);
      this.repair(coin, this.now(), prevSig, false); // في الخلفية: العملة تبقى معروضة
    }
    coin.chainSol = lam(ev.realSol); coin.chainSlot = slot; coin.chainSig = sig;
  }

  /** معاملة من بث البرنامج: كل صفقة لعملتها، والتخرّج يُسجَّل. */
  tx(evs, sig, slot, t = this.now()) {
    for (const ev of evs) {
      if (ev.type === 'TradeEvent') {
        if (!this.tracker.coins.has(ev.mint)) { this.park(ev, sig, slot, t); continue; }
        this.tracker.noteLatency(t, ev.ts);
        if (this.tracker.addTrade(ev.mint, ev, sig, slot, t)) this.checks.live++;
        const coin = this.tracker.coins.get(ev.mint);
        if (coin.phase === 'curve') this.chain(coin, ev, sig, slot);
      } else if (ev.type === 'CompleteEvent') this.tracker.migrate(ev.mint, t, null);
      else if (ev.type === 'CompletePumpAmmMigrationEvent' && ev.mint) this.tracker.migrate(ev.mint, t, ev.pool || null);
    }
  }

  /** complete = تغيّرات احتياطي المنحنيات (لعملات مشترَك فيها) التي وصلت صفقتها من البث مباشرة. */
  info(filled = 0) {
    const { live, curveOk, tail } = this.checks;
    return { parked: this.parkedN, live, filled, curveOk, tail, complete: curveOk + tail ? curveOk / (curveOk + tail) : null };
  }
}
