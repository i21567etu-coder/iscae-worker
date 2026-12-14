/* UNEM ISCAE AutoSync Worker — يعمل 24/7 بدون أن تفتح الموقع.
   يفتح موقعك في متصفح بلا واجهة، يسجّل دخول المشرف، ويترك وحدة UnemAutoSync
   (الموجودة داخل resultats.html) تفحص iscae.mr كل 60 ثانية وترفع النتائج بنفس
   خط الرفع الجماعي. الإيميلات تُرسل هنا عبر SMTP حقيقي. */
const { chromium } = require('playwright');
const nodemailer = require('nodemailer');

const { SITE_URL, ADMIN_EMAIL, ADMIN_PASSWORD, SMTP_USER, SMTP_PASS, RESEND_API_KEY } = process.env;
const MAIL_TO = process.env.MAIL_TO || 'agwfmhmd@gmail.com';
for (const k of ['SITE_URL', 'ADMIN_EMAIL', 'ADMIN_PASSWORD']) {
  if (!process.env[k]) { console.error('Missing env var: ' + k); process.exit(1); }
}
process.on('unhandledRejection', (e) => console.log(new Date().toISOString(), 'unhandledRejection:', e && e.message || e));
process.on('uncaughtException', (e) => console.log(new Date().toISOString(), 'uncaughtException:', e && e.message || e));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString(), ...a);

const fs = require('fs');
function readNum(p) { try { const t = fs.readFileSync(p, 'utf8').trim(); return t === 'max' ? Infinity : Number(t); } catch (e) { return null; } }
function procRss() { // احتياطي عندما لا تتوفر ملفات cgroup: مجموع ذاكرة كل العمليات (Node + Chromium)
  try {
    let total = 0;
    for (const d of fs.readdirSync('/proc')) {
      if (!/^\d+$/.test(d)) continue;
      try { total += Number(fs.readFileSync('/proc/' + d + '/statm', 'utf8').split(' ')[1]) * 4096; } catch (e) {}
    }
    return total || null;
  } catch (e) { return null; }
}
function memInfo() { // حدّ وذاكرة الحاوية الفعلية (cgroup v2 ثم v1 ثم /proc)
  let cur = readNum('/sys/fs/cgroup/memory.current') ?? readNum('/sys/fs/cgroup/memory/memory.usage_in_bytes');
  let max = readNum('/sys/fs/cgroup/memory.max') ?? readNum('/sys/fs/cgroup/memory/memory.limit_in_bytes');
  if (cur === null) cur = procRss();
  if (max === null || max === Infinity || max > 1e13) max = Number(process.env.MEM_LIMIT_MB || 950) * 1048576;
  const mb = (n) => (n === null ? '?' : Math.round(n / 1048576));
  return { cur, max, text: `mem ${mb(cur)}/${mb(max)} MB` };
}
setInterval(() => { const m = memInfo(); log('[mem]', m.text); }, 15000);

/* Railway يمنع منافذ SMTP، لذلك الإرسال عبر HTTPS:
   1) Resend (إن وُجد RESEND_API_KEY)  2) FormSubmit (مفعّل مسبقاً لإيميلك)  3) SMTP فقط إن USE_SMTP=1 */
async function viaResend(subject, text) {
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + RESEND_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: 'ISCAE AutoSync <onboarding@resend.dev>', to: [MAIL_TO], subject, text })
  });
  if (!r.ok) throw new Error('Resend HTTP ' + r.status + ' ' + (await r.text()).slice(0, 200));
}
async function viaFormSubmit(subject, text) {
  const origin = new URL(SITE_URL).origin;
  const r = await fetch('https://formsubmit.co/ajax/' + MAIL_TO, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', Origin: origin, Referer: origin + '/' },
    body: JSON.stringify({ _subject: subject, message: text, _captcha: 'false', _template: 'table' })
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.success === 'false' || j.success === false) throw new Error('FormSubmit: ' + (j.message || r.status));
}
async function viaSmtp(subject, text) {
  const nodemailer = require('nodemailer');
  const tx = nodemailer.createTransport({ service: 'gmail', auth: { user: SMTP_USER, pass: SMTP_PASS } });
  await tx.sendMail({ from: `ISCAE AutoSync <${SMTP_USER}>`, to: MAIL_TO, subject, text });
}
async function sendOnce(subject, text) {
  const tries = [];
  if (RESEND_API_KEY) tries.push(['resend', viaResend]);
  tries.push(['formsubmit', viaFormSubmit]);
  if (process.env.USE_SMTP === '1' && SMTP_PASS) tries.push(['smtp', viaSmtp]);
  let last;
  for (const [name, fn] of tries) {
    for (let a = 1; a <= 2; a++) {                       // محاولتان لكل وسيلة
      try { await fn(subject, text); log('email sent via ' + name + ':', subject); return true; }
      catch (e) { last = e; log('email via ' + name + ' failed (' + a + '/2):', e.message); await sleep(3000); }
    }
  }
  throw last;
}
// صندوق صادر: إذا فشلت كل الوسائل نحتفظ بالرسالة ونعيد المحاولة كل دقيقة حتى تصل (لا تضيع إشعارات)
const outbox = [];
async function notify(subject, text) {
  try { await sendOnce(subject, text); }
  catch (e) { outbox.push({ subject, text, at: Date.now() }); if (outbox.length > 30) outbox.shift(); log('email queued for retry (' + outbox.length + ' pending)'); }
}
setInterval(async () => {
  if (!outbox.length) return;
  const item = outbox[0];
  try { await sendOnce(item.subject, item.text + '\n\n(أُرسلت متأخرة — الوقت الأصلي: ' + new Date(item.at).toLocaleString() + ')'); outbox.shift(); }
  catch (e) { /* نحاول لاحقاً */ }
}, 60000);

async function login(page) {
  return page.evaluate(async ([email, password]) => {
    const { error } = await _supabase.auth.signInWithPassword({ email, password });
    if (error) return 'ERR:' + error.message;
    try { if (typeof showAdminPanelByRole === 'function') await showAdminPanelByRole(); } catch (e) {}
    return 'OK';
  }, [ADMIN_EMAIL, ADMIN_PASSWORD]);
}
const hasSession = (page) => page.evaluate(async () => !!(await _supabase.auth.getSession()).data.session);

let safeConc = 99;   // يُخفَّض تلقائياً إذا اقتربت الذاكرة من الحد
async function runSession() {
  const SHARDS = Math.max(1, Number(process.env.SHARDS || 2));          // عدد المتصفحات المتوازية (كل واحد عملية مستقلة)
  const CONC = Math.max(1, Math.min(Number(process.env.CONCURRENCY || 1), safeConc));  // مجموعات متزامنة داخل كل صفحة
  let guard = null, emergency = null;
  const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--disable-extensions', '--disable-background-networking', '--mute-audio', '--disable-features=IsolateOrigins,site-per-process,Translate'] });
  try {
    // وضع الذاكرة المنخفضة (الافتراضي): نُظهر المتصفح كهاتف فيفعّل كود الموقع مساره الموفّر للذاكرة
    // (دقة أقل + صفحة واحدة في كل مرة)، وهو نفس مسار الرفع من الهاتف. LOW_MEMORY=0 لتعطيله على خادم أقوى.
    const LOW = process.env.LOW_MEMORY !== '0';
    const ctx = await browser.newContext(LOW ? {
      ignoreHTTPSErrors: true, isMobile: true, hasTouch: true, deviceScaleFactor: 1, viewport: { width: 412, height: 915 },
      userAgent: 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36'
    } : { ignoreHTTPSErrors: true });
    log('low-memory (mobile) mode:', LOW);
    // iscae.mr لا يرسل رؤوس CORS: نجلب الطلب من جهة Playwright ونضيف الرؤوس قبل تسليمه للصفحة
    const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    await ctx.route(/^https:\/\/(www\.)?iscae\.mr\//, async (route) => {
      try {
        if (route.request().method() === 'OPTIONS') return await route.fulfill({ status: 204, headers: CORS });
        const resp = await route.fetch({ timeout: 90000 });
        await route.fulfill({ response: resp, headers: { ...resp.headers(), ...CORS } });
      } catch (e) { await route.abort().catch(() => {}); }
    });
    const pages = [];
    for (let i = 0; i < SHARDS; i++) {
      const page = await ctx.newPage();
      await page.addInitScript(([days, only, shard, conc]) => {
        window.__UNEM_LOOKBACK_DAYS = days; if (only) window.__UNEM_ONLY = only;
        window.__UNEM_SHARD = shard; window.__UNEM_CONC = conc;
      }, [Number(process.env.LOOKBACK_DAYS || 14), process.env.AUTOSYNC_ONLY || '', [i, SHARDS], CONC]);
      page.on('dialog', (d) => d.dismiss().catch(() => {}));
      page.on('crash', () => log(`[p${i}] PAGE CRASHED (غالباً نفاد الذاكرة)`));
      page.on('console', (m) => { const t = m.text(); if (/AutoSync/i.test(t)) log(`[p${i}]`, t); });
      await page.exposeFunction('__unemNotify', async (subject, text) => { await notify(subject, text); });
      pages.push(page);
    }
    // الصفحة 0 تسجّل الدخول، والبقية تقرأ الجلسة نفسها من التخزين المشترك
    await pages[0].goto(SITE_URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await pages[0].waitForFunction(() => typeof _supabase !== 'undefined' && typeof UnemAutoSync !== 'undefined' && typeof processBulkGroup === 'function', null, { timeout: 90000 });
    const r = await login(pages[0]);
    if (r !== 'OK') throw new Error('Admin login failed: ' + r);
    for (let i = 1; i < pages.length; i++) {
      await pages[i].goto(SITE_URL, { waitUntil: 'domcontentloaded', timeout: 90000 });
      await pages[i].waitForFunction(() => typeof _supabase !== 'undefined' && typeof UnemAutoSync !== 'undefined', null, { timeout: 90000 });
      if (!(await hasSession(pages[i]))) { const rr = await login(pages[i]); if (rr !== 'OK') throw new Error('Admin login failed (page ' + i + '): ' + rr); }
    }
    log(`admin logged in; AutoSync running every 20s on ${SHARDS} parallel pages (concurrency ${CONC})`);
    await Promise.all(pages.map((p) => p.evaluate(() => UnemAutoSync.setEnabled(true))));
    // حارس الذاكرة: إذا ارتفع الاستهلاك والصفحة غير مشغولة، نعيد تحميلها لتحرير الذاكرة (الجلسة محفوظة)
    let killSession; const killed = new Promise((_, rej) => { killSession = rej; });
    killed.catch(() => {});
    emergency = setInterval(() => {                // طوارئ: قبل أن تقتل Railway الحاوية نغلق المتصفح بأنفسنا
      const m = memInfo();
      if (m.max && m.max !== Infinity && m.cur / m.max > 0.92) { safeConc = 1; killSession(new Error('MEMORY_EMERGENCY ' + m.text)); }
    }, 3000);
    const lastReload = pages.map(() => Date.now());
    const REFRESH_MS = Number(process.env.REFRESH_MINUTES || 15) * 60000;   // نعيد تحميل الصفحة عند الخمول ليلتقط تحديثات الموقع ويحرّر الذاكرة
    guard = setInterval(async () => {
      try {
        const m = memInfo();
        const high = m.max && m.max !== Infinity && m.cur / m.max >= 0.7;
        for (let i = 0; i < pages.length; i++) {
          if (!high && Date.now() - lastReload[i] < REFRESH_MS) continue;
          const p = pages[i];
          const busy = await p.evaluate(() => !!(window.UnemAutoSync && UnemAutoSync.isBusy && UnemAutoSync.isBusy())).catch(() => true);
          if (busy) continue;
          log(`[p${i}] reloading page (${high ? 'memory high: ' + m.text : 'scheduled refresh'})`);
          await p.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
          await p.waitForFunction(() => typeof UnemAutoSync !== 'undefined' && typeof _supabase !== 'undefined', null, { timeout: 60000 });
          lastReload[i] = Date.now();
          await p.evaluate(() => UnemAutoSync.setEnabled(true));
        }
      } catch (e) { log('guard error:', e.message); }
    }, 15000);
    const startedAt = Date.now();
    while (Date.now() - startedAt < 6 * 3600 * 1000) { // إعادة تشغيل نظيفة كل 6 ساعات
      await Promise.race([sleep(60000), killed]);
      for (let i = 0; i < pages.length; i++) {
        if (!(await hasSession(pages[i]))) {
          log('session lost on page ' + i + ', logging in again');
          const rr = await login(pages[i]);
          if (rr !== 'OK') throw new Error('Re-login failed: ' + rr);
        }
      }
    }
  } finally { if (guard) clearInterval(guard); if (emergency) clearInterval(emergency); await browser.close().catch(() => {}); }
}

(async () => {
  try { await notify('🟢 تم تشغيل مراقب ISCAE التلقائي', 'العامل يعمل الآن على الخادم ويفحص iscae.mr/resultats كل دقيقة.\n' + new Date().toLocaleString()); }
  catch (e) { log('startup email failed:', e.message); }
  let failures = 0;
  for (;;) {
    try { await runSession(); failures = 0; }
    catch (e) {
      failures++;
      log('session error:', e.message);
      if (failures === 3) { try { await notify('⚠️ مشكلة في مراقب ISCAE التلقائي', 'تكرر فشل العامل 3 مرات.\nالسبب: ' + e.message); } catch (_) {} }
      await sleep(Math.min(30000 * failures, 300000));
    }
  }
})();
