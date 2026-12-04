// عند فتح الصفحة: جلب العملات التي انطلقت قبل الفتح مباشرة (أحدث مجمعات pump.fun في GeckoTerminal)،
// حتى لا تبدأ القائمة فارغة. العملات التي تنطلق بعد الفتح تأتي من البث لحظياً.

import { guardedFetch } from '../util/limiter.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Backfill {
  constructor({ tracker, fetchImpl = (...a) => globalThis.fetch(...a), windowMs = 20 * 60_000, maxPages = 5, gapMs = 0, onAdd = null }) {
    Object.assign(this, { tracker, fetch: fetchImpl, windowMs, maxPages, gapMs, onAdd });
    this.status = 'idle'; this.added = 0;
  }

  async run() {
    this.status = 'running';
    const now = Date.now();
    try {
      for (let page = 1; page <= this.maxPages; page++) {
        let j = null;
        for (let attempt = 0; attempt < 3 && !j; attempt++) {
          try {
            // الحد المشترك ينظم المسافة بين الصفحات ويهدّئ بعد أي رفض (كل طلب مرفوض يُحسب على الحد أيضاً)
            const r = await guardedFetch(this.fetch, `https://api.geckoterminal.com/api/v2/networks/solana/new_pools?include=dex,base_token&page=${page}`, { headers: { accept: 'application/json' } });
            if (!r.ok) throw new Error('HTTP ' + r.status);
            j = await r.json();
          } catch (e) { if (attempt === 2) throw e; }
        }
        let older = false;
        for (const p of j?.data || []) {
          const a = p?.attributes || {}, rel = p?.relationships || {};
          if (rel.dex?.data?.id !== 'pump-fun') continue;
          const created = Date.parse(a.pool_created_at);
          if (!Number.isFinite(created)) continue;
          if (now - created > this.windowMs) { older = true; continue; }
          const mint = String(rel.base_token?.data?.id || '').replace(/^solana_/, '');
          if (mint.length < 32 || this.tracker.coins.has(mint)) continue;
          const name = String(a.name || '').split(' / ')[0];
          const coin = this.tracker.addCreate({ mint, name, symbol: '', curve: a.address, t: created }, 'backfill');
          this.added++;
          this.onAdd?.(coin); // بث الصفقات يغطيها من الآن
        }
        if (older || !(j?.data || []).length) break;
        if (this.gapMs) await sleep(this.gapMs);
      }
      this.status = 'done';
    } catch (e) {
      this.status = 'error: ' + e.message;
    }
  }
}
