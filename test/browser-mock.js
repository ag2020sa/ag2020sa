
// محاكاة المصادر داخل المتصفح لاختبار الصفحة بدون إنترنت (تُحقن قبل تحميل الصفحة).
(() => {
  const K = 30 * 1073000000, W = 'So11111111111111111111111111111111111111112';
  const names = ['Kneepads','dogbaton','Chair Force One','Kolcards','PEPE ai robo cat','BULLCEMBER','KOTA','Warren','Moon Duck','Solana Cat','Tiny Frog','Based Ape'];
  const sim = new Map(); let seq = 0;
  const rnd = (a, b) => a + Math.random() * (b - a);
  const mintOf = (i) => (i.toString(36) + 'Mint').padEnd(40, 'x') + 'pump';
  window.__sim = sim;
  function add(mint, vSol, opts = {}) { sim.set(mint, Object.assign({ vSol, vol: [], buys: [], sells: [], amm: false, liq: 0, hot: Math.random() < 0.4 }, opts)); }
  class FakeWS {
    constructor(url) {
      this.url = url; this.readyState = 0;
      // بث سولانا غير محاكى هنا: اتصال صامت (لا تأكيد للاشتراكات) فتعمل الصفحة بمصادرها الاحتياطية
      if (!String(url).includes('pumpportal')) { setTimeout(() => { this.readyState = 1; this.onopen && this.onopen(); }, 60); return; }
      setTimeout(() => { this.readyState = 1; this.onopen && this.onopen(); this.loop(); }, 60);
    }
    send() {} close() {}
    emit(o) { this.onmessage && this.onmessage({ data: JSON.stringify(o) }); }
    loop() {
      const spawn = () => {
        const i = seq++, mint = mintOf(i), initSol = rnd(0, 3), vSol = 30 + initSol;
        add(mint, vSol);
        this.emit({ signature: 'sig' + i, mint, traderPublicKey: 'Dev' + i, txType: 'create', initialBuy: 1073000000 - K / vSol, solAmount: initSol,
          bondingCurveKey: 'Curve' + i + 'x'.repeat(30), vTokensInBondingCurve: K / vSol, vSolInBondingCurve: vSol, marketCapSol: 28,
          name: names[i % names.length] + ' ' + i, symbol: names[i % names.length].split(' ')[0].toUpperCase().slice(0, 8), uri: '', is_mayhem_mode: i % 7 === 3, pool: 'pump' });
      };
      for (let k = 0; k < 6; k++) spawn();
      setInterval(spawn, 3000);
      setTimeout(() => { const s = sim.get(mintOf(0)); s.amm = true; s.liq = 84; this.emit({ signature: 'mig', mint: mintOf(0), txType: 'migrate', pool: 'pump-amm' }); }, 2500);
    }
  }
  window.WebSocket = FakeWS;
  // عملات "قبل الفتح" تظهر في GeckoTerminal new_pools
  const pre = []; for (let j = 0; j < 8; j++) { const m = ('pre' + j).padEnd(40, 'y') + 'pump'; pre.push(m); add(m, rnd(31, 60)); }
  setInterval(() => {
    const t = Date.now();
    for (const s of sim.values()) {
      if (Math.random() < (s.hot ? 0.9 : 0.25)) {
        const buy = Math.random() < (s.hot ? 0.62 : 0.45), amt = rnd(0.05, s.hot ? 2.5 : 0.6);
        s.vSol = Math.max(30, s.vSol + (buy ? amt : -amt)); s.vol.push({ t, usd: amt * 180 }); (buy ? s.buys : s.sells).push(t);
      }
      const cut = t - 300000; s.vol = s.vol.filter((x) => x.t >= cut); s.buys = s.buys.filter((x) => x >= cut); s.sells = s.sells.filter((x) => x >= cut);
    }
  }, 1000);
  const json = (b) => Promise.resolve(new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } }));
  const realFetch = window.fetch.bind(window);
  window.__calls = {};
  window.fetch = function (url, opt) {
    if (this !== undefined && this !== window && this !== globalThis) throw new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation");
    const u = String(url);
    const host = (u.match(/^https:\/\/([^/]+)/) || [])[1]; if (host) window.__calls[host] = (window.__calls[host] || 0) + 1;
    if (u.includes('coinbase')) return json({ data: { amount: '180.25' } });
    if (u.includes('dexscreener')) {
      const mints = u.split('/').pop().split(',');
      return json(mints.filter((m) => sim.has(m)).map((m) => {
        const s = sim.get(m), price = s.amm ? 4e-7 : s.vSol * s.vSol / K, v = s.vol.reduce((a, x) => a + x.usd, 0);
        return { chainId: 'solana', dexId: s.amm ? 'pumpswap' : 'pumpfun', pairAddress: (s.amm ? 'Pool' : 'Pair') + m.slice(0, 8), baseToken: { address: m, name: 'Pre ' + m.slice(3, 4), symbol: 'PRE' }, quoteToken: { address: W },
          priceNative: String(price), priceUsd: String(price * 180.25), marketCap: price * 1e9 * 180.25, volume: { m5: v, h1: v, h24: v * 1.4 },
          txns: { m5: { buys: s.buys.length, sells: s.sells.length } }, priceChange: { m5: rnd(-30, 60) }, liquidity: s.amm ? { usd: s.liq * 360.5, quote: s.liq } : undefined };
      }));
    }
    if (u.includes('geckoterminal') && u.includes('new_pools')) {
      const page = Number((u.match(/page=(\d+)/) || [])[1] || 1);
      if (page > 1) return json({ data: [] });
      return json({ data: pre.map((m, j) => ({ attributes: { address: 'Pair' + m.slice(0, 8), name: 'Pre ' + j + ' / SOL', pool_created_at: new Date(Date.now() - (j + 1) * 90000).toISOString() }, relationships: { dex: { data: { id: 'pump-fun' } }, base_token: { data: { id: 'solana_' + m } } } })) });
    }
    if (u.includes('geckoterminal')) {
      const pools = u.split('/').pop().split(',');
      return json({ data: pools.map((p) => ({ attributes: { address: p, transactions: { m5: { buyers: Math.floor(rnd(1, 60)), sellers: Math.floor(rnd(0, 30)) } } } })) });
    }
    if (u.includes('publicnode')) {
      const body = JSON.parse(opt.body);
      if (body.method === 'getMultipleAccounts') return json({ jsonrpc: '2.0', id: 1, result: { value: body.params[0].map(() => null) } });
      if (body.method === 'getSignaturesForAddress') return json({ jsonrpc: '2.0', id: 1, result: [{ signature: 'MISSEDsig', err: null, blockTime: Math.floor(Date.now() / 1000) }] });
      if (body.method === 'getTransaction') return json({ jsonrpc: '2.0', id: 1, result: { meta: { logMessages: [
        'Program 6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P invoke [1]', 'Program log: Instruction: CreateV2',
        'Program data: G3KpTd7rY3YIAAAAS25lZXBhZHMIAAAAS05FRVBBRFM0AAAAaHR0cHM6Ly9tZXRhZGF0YS5sZXZpdGF0aW5nYmFuYW5hdHJlZS54eXovclFvY2haMkpvbYrp9lNqVjzhq4cM+ej8YK8umvNvWrQZNuFi2njuzFnOKq8mULTifyzmyRKYbqMe4Bi5FyvFmSaf6DvQnbRgG68Jc4ytUrKeDLNhnnChWXNhOQA00az1Umh0Pcz6dxpvXJqJzbopxxRp6JHDEe+nxTe1MjTf5kl9H7EzkLplk/J3sz8QawAAAAAAENhH488DAACsI/wGAAAAAHjF+1HRAgAAgMakfo0DAAbd9uHudY/eGEJdvORszdq2GvxNg7kNJ/69+SjYoYv8AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACsI/wGAAAAAAAAAAAAAAABAA==', 'Program data: vdt/007mYe6K6fZTalY84auHDPno/GCvLprzb1q0GTbhYtp47sxZznbyb04CAAAACZeq9j7yAAABCXOMrVKyngyzYZ5woVlzYTkANNGs9VJodD3M+ncab1yzPxBrAAAAAHaek0oJAAAA93gtUaTdAgB28m9OAgAAAPfgGgUT3wEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABfAAAAAAAAAIrxmwUAAAAAmonNuinHFGnokcMR76fFN7UyNN/mSX0fsTOQumWT8nceAAAAAAAAALN0xQEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAwAAAGJ1eQAAAAAAAAAAAAAAAAAAAAAAiBMAAAAAAADF+M0CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAHbyb04CAAAAdp6TSgkAAAB28m9OAgAAAB4AAAAAAAAAs3TFAQAAAACzdMUBAAAAAAAAAAAAAAAAAAAAAAAAAAA=', 'Program 6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P success'] } } });
    }
    return realFetch(url, opt);
  };
})();
