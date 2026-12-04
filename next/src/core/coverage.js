// تغطية صفقات العملات من بث البرنامج الواحد (كل معاملات pump.fun لكل العملات):
//  - متى يصبح سجل صفقات العملة كاملاً (منذ إطلاقها، أو من لحظة معينة)، فلا تُحسب مؤشرات من سجل ناقص.
//  - الصفقة التي تصل قبل حدث إطلاق عملتها (قنّاصة نفس البلوك) تنتظر قليلاً ثم تُضاف.
//  - فحص الاكتمال بتسلسل الاحتياطي: كل حدث صفقة يحمل احتياطي SOL الحقيقي بعده، والفرق بين صفقتين متتاليتين
//    يساوي مبلغ الثانية بالضبط. أي فرق آخر = صفقة فاتت البث بينهما → تُجلب من البلوكتشين فوراً.
//  - وآخر صفقات العملة (التي لا تليها صفقة تكشفها): من تغيّر احتياطي منحناها في بث المنحنيات المستقل.
//  - نسبة الاكتمال = الصفقات التي وصلت من البث ÷ كل الصفقات المعروفة (البث + المجلوبة).
//  - عند انقطاع البث: لا نعتمد على السجلات، وعند عودته نجلب صفقات العملات التي تغيّر منحناها أثناء الانقطاع فقط.

export const COVER = {
  BIRTH_SLACK_MS: 3000, // البث حي قبل رصد الإطلاق بثلاث ثوانٍ على الأقل → السجل كامل منذ الإطلاق بدون جلب
  PARK_MS: 15_000,      // مدة انتظار صفقة لعملة لم يصل إطلاقها بعد
  PARK_MAX: 20_000,
  MISS_CHECK_MS: 8000,  // مهلة وصول صفقة تغيّر الاحتياطي قبل اعتبارها فائتة
};

export class StreamCoverage {
  constructor({ tracker, fill, now = () => Date.now(), setTimer = (f, ms) => setTimeout(f, ms), onMiss = () => {}, cfg = COVER }) {
    Object.assign(this, { tracker, fill, now, setTimer, onMiss, cfg });
    this.since = null;   // منذ متى البث حي بلا انقطاع (null = منقطع أو لم يبدأ)
    this.gapFrom = null; // بداية آخر انقطاع لم يُرمَّم بعد
    this.parked = new Map(); this.parkedN = 0;
    // live: صفقات وصلت من البث، breaks: فجوات اكتُشفت بتسلسل الاحتياطي، tail: آخر صفقات فاتت (من بث المنحنيات)
    this.checks = { live: 0, breaks: 0, tail: 0, repairs: 0, gaps: 0 };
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
   * جلب ما فات من صفقات عملة من البلوكتشين (بعد آخر صفقة معروفة، أو منذ إطلاقها)، ولا نعتمد على سجلها حتى يكتمل.
   * العملة المرصودة لحظة إطلاقها يصبح سجلها كاملاً منذ الإطلاق.
   */
  repair(coin, at = this.now(), from = null) {
    if (!this.tracker.coins.has(coin.mint)) return;
    const birth = coin.fresh && !!coin.sig;
    const until = from || coin.lastSig || (birth ? coin.sig : null);
    if (!until) { if (coin.tradeCov == null || coin.covHold) coin.tradeCov = at; coin.covHold = false; return; }
    const hadCov = coin.tradeCov != null;
    coin.covHold = true;
    this.checks.repairs++;
    this.fill.request(coin.mint, {
      until, includeSig: birth && !coin.devSeen ? coin.sig : null,
      onDone: (ok) => {
        if (ok) { if (!hadCov) coin.tradeCov = birth ? coin.createdAt - 1 : at; }
        else coin.tradeCov = at; // تعذر الجلب: السجل كامل من الآن فقط
        coin.covHold = false;
      },
    });
  }

  /** بداية تغطية عملة: منذ إطلاقها إذا كان البث حياً قبله، وإلا من الآن مع جلب ما فات. */
  cover(coin) {
    if (!coin || coin.phase !== 'curve') return coin;
    this.unpark(coin);
    if (this.since == null || coin.tradeCov != null) return coin;
    if (coin.fresh && coin.sig && this.since <= coin.createdAt - this.cfg.BIRTH_SLACK_MS) coin.tradeCov = coin.createdAt - 1;
    else this.repair(coin, this.now());
    return coin;
  }

  /** البث صار حياً: أول مرة نغطي كل العملات، وبعد انقطاع نرمم ما فات. */
  up(t = this.now()) {
    this.since = t;
    if (this.gapFrom != null) this.recover(t);
    else for (const c of this.tracker.coins.values()) this.cover(c);
  }

  /** انقطع البث (كل اتصالاته): لا نعتمد على أي سجل حتى نرمم. */
  gap(t = this.now()) {
    this.since = null;
    if (this.gapFrom == null) this.gapFrom = t;
    this.checks.gaps++;
    for (const c of this.tracker.coins.values()) if (c.tradeCov != null) c.covHold = true;
  }

  /** بعد الانقطاع: العملات التي تغيّر منحناها أثناءه تُجلب صفقاتها، والبقية لم يفتها شيء. */
  recover(t = this.now()) {
    const from = this.gapFrom;
    // بث المنحنيات كان حياً طوال الانقطاع → نعرف بالضبط أي منحنى تغيّر؛ وإلا نجلب للكل (طلب واحد للعملة الهادئة)
    const steady = this.tracker.curvesLiveSince != null && from != null && this.tracker.curvesLiveSince <= from;
    for (const c of this.tracker.coins.values()) {
      if (c.phase !== 'curve') continue;
      if (c.tradeCov == null) { this.cover(c); continue; }
      const changed = !steady || (c.chain?.at || 0) >= from - 3000; // هامش: صفقة مؤكدة متأخرة عن تغيّر منحناها
      if (changed) this.repair(c, t); else c.covHold = false;
    }
    this.gapFrom = null;
  }

  /** تغيّر احتياطي منحنى من بثه المستقل (بعد تطبيقه على المتتبع): آخر صفقة يجب أن تصل من البث خلال ثوانٍ. */
  curve(coin, a, slot) {
    if (!coin) return;
    const prev = coin.acctSol; coin.acctSol = a.realSol;
    if (coin.phase !== 'curve' || slot == null || prev == null || Math.abs(a.realSol - prev) <= 1e-9) return;
    if (this.since == null || coin.tradeCov == null || coin.covHold) return;
    this.setTimer(() => {
      if (coin.phase !== 'curve' || !this.tracker.coins.has(coin.mint)) return;
      if (coin.lastSlot >= slot || coin.covHold || this.since == null) return; // وصلت، أو يعالجها ترميم جارٍ
      this.checks.tail++;
      this.onMiss(coin);
      this.repair(coin, this.now());
    }, this.cfg.MISS_CHECK_MS);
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
    if (coin.chainSol != null && Math.abs(before - coin.chainSol) > 2 && coin.tradeCov != null && !coin.covHold && this.since != null) {
      this.checks.breaks++;
      this.onMiss(coin);
      this.repair(coin, this.now(), prevSig);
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

  /** filled = صفقات أضافها الجلب من البلوكتشين (فاتت البث أو كانت قبل بدايته). */
  info(filled = 0) {
    const { live } = this.checks;
    return { since: this.since, parked: this.parkedN, live, filled, complete: live + filled ? live / (live + filled) : null };
  }
}
