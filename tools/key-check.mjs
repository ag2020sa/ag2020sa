// تحقق: هل يعمل الفوليوم الحقيقي في متصفح جديد تماماً (بدون أي مفتاح ملصوق فيه)؟
// كروم بملف تعريف جديد على سيرفر GitHub يفتح الصفحة الرئيسية، فلا يوجد مفتاح في المتصفح إلا ما تقرؤه الصفحة من key.txt.
// لا يُقرأ المفتاح ولا يُطبع: نقيس فقط حالة البث ووجود الفوليوم الحقيقي.

import { chromium } from 'playwright-core';
import { writeFile, mkdir } from 'node:fs/promises';

const SECONDS = Number(process.env.TEST_SECONDS || 120);
const TARGET = process.env.TARGET_URL || 'https://ag2020sa.github.io/ag2020sa/';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await mkdir('verify', { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const ctx = await browser.newContext(); // ملف تعريف جديد بلا أي تخزين
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(TARGET + '?fresh=' + Date.now(), { waitUntil: 'load' });
await page.waitForFunction(() => window.MI && window.MI.snapshot, null, { timeout: 30_000 });
const localBefore = await page.evaluate(() => localStorage.getItem('mi.heliusKey') !== null);
const samples = [];
const t0 = Date.now();
while (Date.now() - t0 < SECONDS * 1000) {
  await sleep(15_000);
  samples.push(await page.evaluate(() => {
    const s = window.MI.snapshot(), L = s.status.live || {}, tr = L.trades || {};
    return { sec: Math.round((Date.now() - s.status.startedAt) / 1000), liveTrades: s.status.liveTrades, shards: tr.shards, live: tr.live, subs: tr.subs, noAck: tr.noAck, notes: tr.notes, rejected: tr.rejected,
      withReal: s.rows.filter((r) => r.m.orgVol5 != null).length, curve: s.rows.filter((r) => r.m.phase === 'curve').length };
  }));
}
const pill = await page.evaluate(() => [...document.querySelectorAll('#status .keybtn')].map((b) => b.textContent.trim()).join(' | '));
const localAfter = await page.evaluate(() => localStorage.getItem('mi.heliusKey') !== null);
await page.screenshot({ path: 'verify/key-check.png' }).catch(() => {});
await browser.close();
const last = samples[samples.length - 1] || {};
const ok = !localBefore && !localAfter && last.liveTrades && last.live > 0 && last.notes > 0;
const md = [
  `# تحقق المفتاح في متصفح جديد — ${new Date(t0).toISOString()}`,
  `متصفح كروم بملف تعريف جديد على سيرفر GitHub، الصفحة: ${TARGET}`,
  `- مفتاح محفوظ في هذا المتصفح: ${localBefore || localAfter ? 'نعم' : 'لا (أي مفتاح مستخدم جاء من الصفحة المنشورة)'}`,
  `- النتيجة: ${ok ? '✅ الفوليوم الحقيقي يعمل بدون لصق أي مفتاح' : '❌ لم يعمل'}`,
  `- الشريط العلوي: ${pill}`,
  `- أخطاء الصفحة: ${errors.length ? errors.slice(0, 3).join(' | ') : 'لا يوجد'}`,
  '', '| الثانية | بث الصفقات | اتصالات حية | اشتراكات | بلا تأكيد | إشعارات | عملات بفوليوم حقيقي |', '|---|---|---|---|---|---|---|',
  ...samples.map((x) => `| ${x.sec} | ${x.liveTrades ? 'يعمل' : 'متوقف'} | ${x.live ?? 0}/${x.shards ?? 0} | ${x.subs ?? 0} | ${x.noAck ?? 0} | ${x.notes ?? 0} | ${x.withReal} من ${x.curve} |`),
].join('\n');
await writeFile('verify/key-check.md', md + '\n');
console.log(md);
process.exit(0);
