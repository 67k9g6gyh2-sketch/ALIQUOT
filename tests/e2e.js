// End-to-end check of the web edition in headless Chrome at iPhone widths.
// Usage: node tests/e2e.js [baseURL]   (serve the repo root first)
'use strict';
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const BASE = process.argv[2] || 'http://127.0.0.1:8765/';
const SHOTS = path.join(__dirname, '..', 'test-results');
fs.mkdirSync(SHOTS, { recursive: true });
let checks = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); checks++; };

// From 1.12 the full record and the mix details sit under a "More detail" fold. The functional checks below
// reach into it, so by default this test opens those folds as they render; the simple-view checks turn that off.
async function newPage(browser, width, { openMore = true } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, acceptDownloads: true });
  if (openMore) await ctx.addInitScript(() => { new MutationObserver(() => document.querySelectorAll('details.more:not([open])').forEach((d) => { d.open = true; })).observe(document, { childList: true, subtree: true }); });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.clock.install({ time: new Date('2026-11-28T08:00:00+08:00') });
  return { ctx, page, errors };
}
const tap = (page, sel) => page.locator(sel).first().click();
const act = async (page, a, extra = '') => { await tap(page, `[data-act="${a}"]${extra}`); await page.waitForTimeout(120); };

async function brewStage(page, grams, holdSec, label) {
  await act(page, 'pourDone');
  if (holdSec) {
    ok(await page.locator('.phase').first().textContent().then((t) => /Holding/.test(t)), `${label}: shows hold`);
    await page.clock.runFor((holdSec + 1) * 1000);
    await page.waitForTimeout(50);
    const clock = await page.locator('.clock').first().textContent();
    ok(clock.startsWith('+'), `${label}: overrun clock after hold (${clock})`);
    ok(await page.locator('.phase').first().textContent().then((t) => /open the valve/i.test(t)), `${label}: open prompt`);
  }
  await act(page, 'valveOpen');
  await page.clock.runFor(35_000);
  await act(page, 'flowStop');
  await page.fill(`#w-${label}`, String(grams));
  await act(page, 'saveFraction');
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  try {
    // ------------------------------------------------ full V4.2 at 390 px
    const { page, errors, ctx } = await newPage(browser, 390);
    await page.goto(BASE);
    await page.waitForSelector('.walk');
    await page.screenshot({ path: path.join(SHOTS, '390-00-walkthrough.png') });
    await act(page, 'walkDone');
    ok(await page.locator('[data-act="start"]').textContent().then((t) => /Start V4\.2/.test(t)), 'start button names V4.2');
    await page.fill('input[data-key="bean"]', 'Test bean');
    await page.locator('input[data-key="bean"]').blur(); await page.waitForTimeout(100);
    await page.screenshot({ path: path.join(SHOTS, '390-01-brew-home.png'), fullPage: true });
    await act(page, 'start');
    ok(await page.locator('.target .val').first().textContent().then((t) => t.includes('60.0')), 'E pour target 60 g');
    ok(await page.locator('.rack.brew figure.vessel').count() === 3, 'brew rack shows three fraction vessels');
    ok(await page.locator('.rack.brew figure.vessel.now').count() === 1, 'current vessel marked');
    ok(await page.evaluate(async () => { await document.fonts.ready; return document.fonts.check('500 20px Bitter') && document.fonts.check('400 16px "Fira Sans"'); }), 'bundled fonts load offline');
    ok(await page.evaluate(() => !/mono/i.test(getComputedStyle(document.querySelector('.target .val')).fontFamily)), 'figures are not monospace');
    await page.screenshot({ path: path.join(SHOTS, '390-02-stage-E.png') });
    await act(page, 'pourDone');
    await page.clock.runFor(10_000);
    await page.waitForTimeout(50);
    ok((await page.locator('.clock').first().textContent()) === '00:20', 'hold counts down from pour end');
    await page.screenshot({ path: path.join(SHOTS, '390-03-hold.png') });
    // interruption: reload mid-hold, timer must resume from timestamps
    await page.reload();
    await page.waitForSelector('.clock');
    const afterReload = await page.locator('.clock').first().textContent();
    ok(afterReload === '00:20' || afterReload === '00:19', `hold survives reload (${afterReload})`);
    await page.clock.runFor(21_000); await page.waitForTimeout(50);
    ok((await page.locator('.clock').first().textContent()).startsWith('+'), 'overrun after reload');
    await page.screenshot({ path: path.join(SHOTS, '390-04-open-now.png') });
    await act(page, 'valveOpen'); await page.clock.runFor(30_000); await act(page, 'flowStop');
    await page.screenshot({ path: path.join(SHOTS, '390-05-weigh.png') });
    await page.fill('#w-E', '23.0'); await act(page, 'saveFraction');
    ok(await page.locator('.target .val').first().textContent().then((t) => t.includes('80.0')), 'M stage after E saved');
    await brewStage(page, 80, 120, 'M');
    await brewStage(page, 40, 30, 'L');
    ok(await page.locator('h1').first().textContent().then((t) => t === 'Mix'), 'moves to Mix after L');
    await page.screenshot({ path: path.join(SHOTS, '390-06-mix-start.png'), fullPage: true });

    // ---------------------------------------------------------------- mix
    const readings = ['80.0', '120.0', '135.0', '150.0', '180.0'];
    const expectLabels = [/Pour all of Middle \(M\)/, /Pour all of Late \(L\)/, /Pour Early \(E\)/, /Add room/, /Add hot/];
    for (let i = 0; i < readings.length; i++) {
      const h2 = await page.locator('.card h2').first().textContent();
      ok(expectLabels[i].test(h2), `mix step ${i + 1}: ${h2}`);
      if (i === 2) {
        const target = await page.locator('.card .target .val.pour').first().textContent();
        ok(/15\.0 g|14\.9 g|15\.0/.test(target), `E grams now ≈ 14.95 (shown ${target})`);
      }
      await page.fill('#mix-reading', readings[i]);
      await act(page, 'record');
    }
    ok(await page.locator('.rack.mix figure.vessel.cup rect.liq').count() >= 5, 'mixed cup drawn in layers');
    const summary = await page.locator('main').textContent();
    ok(/is mixed/.test(summary), 'cup mixed');
    ok(/E reserved 8\.00 g/.test(summary), 'E reserved 8.00 g shown');
    ok(/180\.0 g/.test(summary), 'cup mass 180.0 g from logged pours');
    ok(/Measured strength: unknown/.test(summary), 'measured strength still reported unknown without refractometer');
    const res = page.locator('.card.result');
    ok(await res.count() === 1 && /Where your cup should land/.test(await res.locator('h2').textContent()), 'result card first after mixing, as an estimate until measured');
    ok(await res.locator('svg.resultchart polygon.rc-pt-model').count() === 1 && await res.locator('svg.resultchart line.rc-line').count() === 1, 'model point and the cup-size line on the zoomed chart');
    ok(await res.locator('[data-act="r2Open"][data-kind="cup"]').count() === 1, 'reading the cup with the R2 offered without any setting');
    const rt = (await res.textContent()).replace(/\s+/g, ' ');
    ok(/Strength .*classic 1\.15–1\.35 %/.test(rt) && /Delivered yield .*classic 18–22 %/.test(rt), 'verdict against the classic region');
    ok(/held back [0-9]+ % of E/.test(rt) && /delivered yield counts only what you serve and recovered yield adds it back/.test(rt), 'held-back E: delivered and recovered yields told apart');
    {
      const rows = res.locator('table.yields tbody tr');
      const row = async (i) => (await rows.nth(i).textContent()).replace(/\s+/g, ' ');
      ok(await rows.count() === 3, 'three yields, three rows');
      const [d, rc, t] = [await row(0), await row(1), await row(2)];
      const num = (x) => parseFloat(/≈ ([0-9.]+) %/.exec(x)[1]);
      ok(/^Delivered/.test(d) && /model/.test(d) && /Not read yet/.test(d), 'delivered: model until the cup is read');
      ok(/^Recovered/.test(rc) && /model range [0-9.]+–[0-9.]+/.test(rc) && /Read E to measure it/.test(rc) && /As a cup: point A on the chart/.test(rc), 'recovered: model with its range, what to read, and the real cup it means');
      ok(/^Total extraction/.test(t) && /model only/.test(t) && /wet bed/.test(t), 'total extraction: model only, wet-bed liquid named');
      ok(num(d) < num(rc) && num(rc) < num(t), `delivered < recovered < total (${num(d)} < ${num(rc)} < ${num(t)})`);
      ok(await res.locator('svg.resultchart .rc-whole').count() === 0, 'no mixed point on the chart: every mark is a cup you could pour');
      ok(/extraction axis is delivered yield/.test(rt), 'the chart says which yield its axis is');
    }
    ok(/Return the rest of E/.test(rt) && /Leave out the bypass water/.test(rt) && await res.locator('ul.levers li').count() >= 3, 'levers to move the cup listed');
    ok(await res.locator('svg.resultchart g.rc-lever').count() === await res.locator('ul.levers li').count(), 'every lever drawn on the chart');
    ok(await page.locator('details.research').count() === 0 && !/drip-study/i.test(summary), 'Mix shows your cup and the model; drip-study maps are not in the brewing flow');
    ok(/The model/.test(summary) && /Model: total extraction from the grounds/.test(summary) && /Model: all fractions combined, no bypass/.test(summary), 'model-only figures say so in their labels');
    ok(/15\.0\s?g → 180\.0\s?g/.test(summary), 'cup-size line uses 15 g ÷ 180 g');
    const tdsTxt = (summary.match(/Cup strength \(TDS\)≈ ([0-9.]+) %/) || [])[1];
    ok(tdsTxt && +tdsTxt > 0.5 && +tdsTxt < 2.5, `model cup TDS plausible (${tdsTxt})`);
    await res.screenshot({ path: path.join(SHOTS, '390-07b-result-model.png') });
    await page.screenshot({ path: path.join(SHOTS, '390-07-mixed.png'), fullPage: true });

    // over-pour guard: weighed cup discrepancy
    await page.fill('input[data-field="finalMass"]', '170');
    await page.locator('input[data-field="finalMass"]').blur(); await page.waitForTimeout(150);
    {
      const err = (await page.locator('.banner.error').allTextContents()).join(' ');
      ok(/Strength stays blocked until you say why/.test(err) && await page.locator('[data-act="reconcile"][data-type="evaporation"]').count() === 1, 'a 10 g gap blocks strength and asks why: ' + err.slice(0, 80));
    }
    await act(page, 'reconcile', '[data-type="evaporation"]');
    ok(/Reconciled as: evaporation/.test((await page.locator('.banner.warn').allTextContents()).join(' '))
      && await page.evaluate(() => { const s = window.__aliquot.state.sessions.at(-1); return s.cups[0].reconciliation && s.cups[0].reconciliation.type === 'evaporation'; }), 'reconciliation recorded on the cup and stated');

    // --------------------------------------------------------------- taste
    await act(page, 'toTaste');
    await act(page, 'int', '[data-attr="sweetness"][data-v="4"]');
    await act(page, 'like', '[data-v="7"]');
    await page.locator('details.sec.mini summary').first().click();
    await act(page, 'desc', '[data-v="red apple"]');
    await page.screenshot({ path: path.join(SHOTS, '390-08-taste.png'), fullPage: true });
    await act(page, 'saveTaste');
    ok(await page.locator('main').textContent().then((t) => /liking 7/.test(t)), 'tasting saved');
    {
      const tt = await page.locator('main').textContent();
      ok(!/drip-study|as expected/i.test(tt) && /First tasting of .+ at ~60 °C|Your last .+ at ~60 °C/.test(tt), 'after saving: your own previous tasting of this coffee, not a prediction: ' + (/(First tasting[^.]*|Your last[^.]*)/.exec(tt) || [''])[0]);
    }

    // ------------------------------------------------------------- explore
    await act(page, 'open');
    ok(await page.locator('.sheet').textContent().then((t) => /Where this brew sits/.test(t)), 'Explore shows the brew position');
    await page.locator('details.sec summary', { hasText: 'Measured TDS' }).click();
    for (const [id, v] of [['E', '2.0'], ['M', '1.5'], ['L', '0.8']]) {
      await page.fill(`input[data-field="tds"][data-frac="${id}"]`, v);
      await page.locator(`input[data-field="tds"][data-frac="${id}"]`).blur(); await page.waitForTimeout(150);
    }
    const sheet = await page.locator('.sheet').textContent();
    // E actual 15.0 g (reading 135.0) and evaporation reconciliation to 170 g → solids 0.3+1.2+0.32 = 1.82 g / 170 g
    ok(/1\.0706 %/.test(sheet), 'measured-mode cup TDS shown with reconciled mass (1.0706 %)');
    ok(/measured TDS|derived/.test(sheet), 'measured provenance tag');
    ok(/vs model/.test(sheet), 'measured value compared with the model estimate');
    await page.screenshot({ path: path.join(SHOTS, '390-09-explore-measured.png'), fullPage: false });
    await act(page, 'tutorial');
    ok(await page.locator('svg.chart polygon.env').count() === 1, 'tutorial envelope drawn');
    await act(page, 'close');

    // ------------------------------------------------------- journal & I/O
    await act(page, 'tab', '[data-v="journal"]');
    const [dl] = await Promise.all([page.waitForEvent('download'), act(page, 'exportJSON')]);
    const file = path.join(SHOTS, 'export.json');
    await dl.saveAs(file);
    const exp = JSON.parse(fs.readFileSync(file, 'utf8'));
    ok(exp.format === 'aliquot-journal' && exp.payload.sessions.length === 1, 'export envelope');
    ok(/^[0-9a-f]{64}$/.test(exp.checksum.value), 'export checksum');
    const s0 = exp.payload.sessions[0];
    ok(s0.fractions.every((f) => f.collected.provenance === 'observed_manual'), 'fraction weights exported as observed_manual');
    ok(s0.fractions.every((f) => f.concentration.provenance === 'measured_tds'), 'TDS exported as measured_tds');
    await page.locator('details.sec summary', { hasText: 'Backup and files' }).click();
    ok(await page.locator('[data-act="exportCSV"]').isVisible(), 'file tools live under Backup and files');
    const [csvDl] = await Promise.all([page.waitForEvent('download'), act(page, 'exportCSV')]);
    const csvPath = path.join(SHOTS, 'export.csv'); await csvDl.saveAs(csvPath);
    ok(fs.readFileSync(csvPath, 'utf8').split('\r\n')[0].startsWith('session_id,'), 'CSV header');
    // restore into an empty app (a new phone, or Safari → Bluefy): every brew comes back unchanged
    {
      const fresh = await newPage(browser, 390); const fp = fresh.page;
      await fp.goto(BASE); await fp.waitForSelector('.walk'); await act(fp, 'walkDone'); await act(fp, 'tab', '[data-v="journal"]');
      await fp.setInputFiles('#import-file', file); await fp.waitForSelector('text=Import — dry run');
      await act(fp, 'importApply'); await fp.waitForTimeout(250);
      const back = await fp.evaluate(() => JSON.parse(JSON.stringify(window.__aliquot.state.sessions)));
      const C0 = require('../core.js');
      ok(back.length === exp.payload.sessions.length && C0.canonicalJSON(back) === C0.canonicalJSON(exp.payload.sessions), `restored into an empty app: ${back.length} brew(s), identical field for field`);
      await fp.reload(); await fp.waitForSelector('nav.tabs');
      ok(await fp.evaluate(() => window.__aliquot.state.sessions.length) === exp.payload.sessions.length, 'and still there after the app is closed and reopened');
      await fresh.ctx.close();
    }
    // re-import same file → identical skipped
    await page.setInputFiles('#import-file', file);
    await page.waitForSelector('text=Import — dry run');
    {
      const dd = (label) => page.locator('dl.kv dt', { hasText: label }).locator('xpath=following-sibling::dd[1]').textContent();
      ok((await dd('New brews')).trim() === '0' && (await dd('Already here (identical)')).trim() === '1' && (await dd('Same id, different content')).trim() === '0', 'dry run: the same file again is 0 new, 1 identical, 0 conflicts');
      const n0 = await page.evaluate(() => window.__aliquot.state.sessions.length);
      await act(page, 'importApply'); await page.waitForTimeout(200);
      ok(await page.evaluate(() => window.__aliquot.state.sessions.length) === n0, `importing a duplicate adds nothing (${n0} brews before and after)`);
    }
    // tampered file rejected
    exp.payload.sessions[0].dose.valueGrams = 99;
    const bad = path.join(SHOTS, 'tampered.json'); fs.writeFileSync(bad, JSON.stringify(exp));
    const n1 = await page.evaluate(() => window.__aliquot.state.sessions.length);
    await page.setInputFiles('#import-file', bad);
    await page.waitForSelector('text=Nothing was imported');
    ok(/checksum/i.test(await page.locator('.banner.error').textContent()) && await page.locator('[data-act="importApply"]').count() === 0
      && await page.evaluate(() => window.__aliquot.state.sessions.length) === n1, 'tampered file rejected for its checksum, with no way to apply it');
    await act(page, 'importCancel');
    await page.screenshot({ path: path.join(SHOTS, '390-10-journal.png'), fullPage: true });
    ok(await page.locator('button.entry .stdtag').count() >= 1, 'journal rows show whether each brew is within standard');
    ok(await page.locator('button.entry').first().textContent().then((t) => /♥ 7/.test(t)), 'journal rows show liking');
    await act(page, 'tab', '[data-v="brew"]');
    ok(await page.locator('.entry.lastbrew').textContent().then((t) => /Last brew/.test(t) && /within standard|outside standard|not checked/i.test(t)), 'Brew home shows the last brew and whether it is within standard');
    await act(page, 'openEntry');
    ok(await page.locator('main').textContent().then((t) => /Where every gram went/.test(t) && /Edit brew/.test(t)), 'last-brew card opens the journal entry');
    {
      const rc = page.locator('details.research').first();
      ok(await rc.count() === 1 && !(await rc.evaluate((d) => d.open)), 'journal: drip-study maps kept as an optional, closed research comparison');
      const et = (await rc.textContent()).replace(/\s+/g, ' ');
      ok(/hypothesis/.test(et) && /never been checked against your cups/.test(et) && /compared with a classic 1\.25 % \/ 20 % drip cup/.test(et) && await rc.locator('ul.tendencies li').count() === 8, 'research comparison: labelled a hypothesis, headline and eight tendencies');
      ok(/Agreement across the reading accuracy/.test(et) && /not statistical confidence, not a probability, and not a tested accuracy/.test(et) && /4 of 4 variants/.test(et) && !/likely, /.test(et), 'agreement counted across the reading accuracy, told apart from confidence and accuracy');
      ok(/[0-9.]+ % recovered yield/.test(et) && /from your readings/.test(et), 'research comparison names the yield it reads and where it comes from');
    }
    ok(await page.locator('nav.tabs button[aria-current="page"]').textContent().then((t) => /Journal/.test(t)), 'journal tab selected');
    ok(errors.length === 0, 'no console errors at 390 px: ' + errors.join(' | '));
    await ctx.close();

    // ----------------------------------------------------- 320 px layout
    const p2 = await newPage(browser, 320);
    await p2.page.goto(BASE);
    await p2.page.waitForSelector('.walk'); await act(p2.page, 'walkDone');
    await act(p2.page, 'start');
    const overflow = await p2.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    ok(overflow <= 0, `no horizontal overflow at 320 px (${overflow})`);
    await p2.page.screenshot({ path: path.join(SHOTS, '320-01-stage.png') });
    // A/B planner + blind codes
    await act(p2.page, 'pourDone'); await p2.page.clock.runFor(31_000); await act(p2.page, 'valveOpen'); await act(p2.page, 'flowStop');
    await p2.page.fill('#w-E', '23'); await act(p2.page, 'saveFraction');
    for (const [g, h, id] of [[80, 121, 'M'], [40, 31, 'L']]) { await act(p2.page, 'pourDone'); await p2.page.clock.runFor(h * 1000); await act(p2.page, 'valveOpen'); await act(p2.page, 'flowStop'); await p2.page.fill(`#w-${id}`, String(g)); await act(p2.page, 'saveFraction'); }
    await act(p2.page, 'open');
    await p2.page.locator('details.sec summary', { hasText: 'A/B blind test' }).click();
    await act(p2.page, 'planAB');
    await act(p2.page, 'close');
    const segs = await p2.page.locator('.seg [data-act="cup"]').allTextContents();
    ok(segs.length === 2 && /Cup A/.test(segs[0]), 'two cups planned');
    const ov2 = await p2.page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    ok(ov2 <= 0, `no overflow on Mix at 320 px (${ov2})`);
    await p2.page.screenshot({ path: path.join(SHOTS, '320-02-mix-ab.png'), fullPage: true });
    const plan = await p2.page.evaluate(() => window.__aliquot.state.sessions[0].cups.map((c) => ({ e: c.fixedTargets.E, comp: (c.bypassPlan.find((b) => b.id === 'comp') || {}).grams || 0, code: c.code })));
    ok(Math.abs(plan[0].e - 11.5 * 0.65) < 1e-9 && Math.abs(plan[1].e - 11.5) < 1e-9, 'A/B E targets 7.475 / 11.5 g');
    ok(Math.abs(plan[0].comp - 11.5 * 0.35) < 1e-9, 'compensation water replaces withheld E');
    ok(plan[0].code !== plan[1].code, 'distinct blind codes');
    ok(p2.errors.length === 0, 'no console errors at 320 px: ' + p2.errors.join(' | '));
    await p2.ctx.close();

    // ------------------------------------------- DiFluid R2: typed and Bluetooth readings
    const p3 = await newPage(browser, 390);
    await p3.ctx.addInitScript(() => {
      // A stand-in R2 that answers with frames built exactly as DiFluid's protocol document describes.
      const sum = (b) => b.reduce((a, x) => a + x, 0) & 0xff;
      const fr = (func, cmd, data) => { const b = [0xdf, 0xdf, func, cmd, data.length, ...data]; b.push(sum(b)); return new Uint8Array(b); };
      const ascii = (t) => [...t].map((c) => c.charCodeAt(0));
      const listeners = [];
      const emit = (u8) => setTimeout(() => listeners.forEach((fn) => fn({ target: { value: new DataView(u8.buffer) } })), 30);
      window.__r2writes = [];
      const ch = {
        uuid: '0000aa01-0000-1000-8000-00805f9b34fb', properties: { write: true, notify: true },
        addEventListener: (t, fn) => listeners.push(fn), startNotifications: async () => ch,
        writeValueWithResponse: async (v) => {
          const b = Array.from(v); window.__r2writes.push(b.map((x) => x.toString(16).padStart(2, '0')).join(' '));
          const [, , func, cmd] = b;
          if (func === 0 && cmd === 0) [[0, '68B6B'], [1, '32417'], [2, 'B0000']].forEach(([i, t]) => emit(fr(0, 0, [i, ...ascii(t)])));
          if (func === 0 && cmd === 1) emit(fr(0, 1, ascii('DFT-R102')));
          if (func === 0 && cmd === 2) emit(fr(0, 2, ascii('T003')));
          if (func === 3 && cmd === 0) { emit(fr(3, 0, [0, 11, 0])); emit(fr(3, 0, [0, 0, 0])); emit(fr(3, 0, [1, 0, 0xf6, 0, 0xf3, 0])); emit(fr(3, 0, [2, 0, 131, 0, 2, 0x09, 0x46])); }
          if (func === 3 && cmd === 2) { emit(fr(3, 2, [0, 12, 0])); emit(fr(3, 2, [0, 1, 0])); emit(fr(3, 2, [1, 0, 0xf0, 0, 0xf0, 0])); emit(fr(3, 2, [2, 0, 0, 0, 2, 0x08, 0xa6])); }
        }
      };
      const svc = { uuid: '000000ff-0000-1000-8000-00805f9b34fb', getCharacteristics: async () => [{ uuid: '0000ff01-0000-1000-8000-00805f9b34fb', properties: { notify: true } }, ch] };
      Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: { requestDevice: async (opts) => { window.__r2opts = opts; return {
        name: 'R2', addEventListener() {}, gatt: { connect: async () => ({ getPrimaryService: async (id) => { if (id !== 0xff) throw new Error('not found'); return svc; } }), disconnect() {} } }; } } });
    });
    const q = p3.page;
    await q.goto(BASE); await q.waitForSelector('.walk'); await act(q, 'walkDone');
    await q.locator('details.sec summary', { hasText: 'Dose, equipment' }).click();
    await q.selectOption('select[data-field="refr"]', 'DiFluid R2 Extract'); await q.waitForTimeout(150);
    ok(await q.evaluate(() => window.__aliquot.state.settings.refractometer.device === 'DiFluid R2 Extract'), 'R2 chosen in Recipe & equipment');
    await act(q, 'start');
    for (const [g, h, id] of [[23, 31, 'E'], [80, 121, 'M'], [40, 31, 'L']]) {
      await act(q, 'pourDone'); await q.clock.runFor(h * 1000); await act(q, 'valveOpen'); await q.clock.runFor(30_000); await act(q, 'flowStop');
      await q.fill(`#w-${id}`, String(g)); await act(q, 'saveFraction'); await q.clock.runFor(10_000);
    }
    ok(await q.locator('.r2card .r2chip').count() === 3, 'Mix offers an R2 reading for each fraction before mixing');
    // E typed: three readings, temperature and grams taken
    await act(q, 'r2Open', '[data-id="E"]');
    ok(await q.locator('.sheet').textContent().then((t) => /R2 reading/.test(t) && /Early \(E\)/.test(t)), 'reading sheet opens for E');
    await q.fill('#r2-input', '2.84 2.86 2.85'); await act(q, 'r2Add');
    await q.fill('input[data-k="sampleTempC"]', '24.6'); await q.locator('input[data-k="sampleTempC"]').blur();
    await q.fill('input[data-k="sampleGrams"]', '0.8'); await q.locator('input[data-k="sampleGrams"]').blur(); await q.waitForTimeout(150);
    ok(await q.locator('.r2sum').textContent().then((t) => /2\.85 %/.test(t) && /mean of 3/.test(t)), 'mean and spread shown');
    await act(q, 'r2Save');
    const sE = await q.evaluate(() => { const s = window.__aliquot.state.sessions[0]; const f = s.fractions.find((x) => x.id === 'E'); return { c: f.concentration, tx: f.transactions }; });
    ok(Math.abs(sE.c.value - 0.0285) < 1e-12 && sE.c.reading.tdsPercent.length === 3 && sE.c.reading.sampleTempC === 24.6 && sE.c.reading.origin === 'manual', 'E reading stored with its details');
    ok(sE.tx.some((t) => t.id === 'r2-E' && t.grams === 0.8), 'grams taken logged as a sample');
    ok(!JSON.stringify(sE.c).includes('null'), 'no null fields in the stored reading');
    // M by Bluetooth
    await act(q, 'r2Open', '[data-id="M"]');
    await act(q, 'r2Connect'); await q.waitForTimeout(900);
    ok(await q.locator('.sheet').textContent().then((t) => /Connected/.test(t) && /DFT-R102/.test(t) && /T003/.test(t) && /68B6B32417B0000/.test(t)), 'connects and reads model, firmware and serial');
    ok(await q.evaluate(() => JSON.stringify(window.__r2opts.filters) === JSON.stringify([{ services: [0xff] }])), 'scans for the advertised 0x00FF service');
    await act(q, 'r2Zero'); await q.waitForTimeout(400);
    ok(await q.evaluate(() => !!window.__aliquot.state.settings.refractometer.lastZeroAt), 'zeroing with distilled water recorded');
    await act(q, 'r2Read'); await q.waitForTimeout(400);
    ok(await q.evaluate(() => window.__r2writes.includes('df df 03 00 00 c1')), 'single-test command sent as documented');
    ok(await q.locator('.r2vals').textContent().then((t) => /1\.31 %/.test(t)), 'Bluetooth reading appears');
    ok(await q.locator('input[data-k="sampleTempC"]').inputValue().then((v) => v === '24.3'), 'sample-tank temperature filled from the R2');
    await act(q, 'r2Save');
    const cM = await q.evaluate(() => window.__aliquot.state.sessions[0].fractions.find((x) => x.id === 'M').concentration);
    ok(cM.reading.origin === 'bluetooth' && cM.reading.serial === '68B6B32417B0000' && cM.reading.refractiveIndex === 1.33446 && isFinite(cM.reading.zeroedAt), 'M stored as a Bluetooth reading with device details');
    // L typed
    await act(q, 'r2Open', '[data-id="L"]'); await q.fill('#r2-input', '0.62'); await act(q, 'r2Add'); await act(q, 'r2Save');
    ok(await q.locator('.r2card .r2chip.done').count() === 3, 'all three fractions read');
    // mix, then read the cup
    const st = await q.evaluate(() => { const s = window.__aliquot.state.sessions[0]; return s.fractions.find((f) => f.id === 'E').collected.valueGrams; });
    let cum = 0;
    for (const x of [80, 40, (st - 0.8) * 0.65, 15, 30]) { cum += x; await q.fill('#mix-reading', cum.toFixed(1)); await act(q, 'record'); }
    ok(await q.locator('main').textContent().then((t) => /from fraction readings/.test(t)), 'strength from the fraction readings before the cup is read');
    await act(q, 'r2Open', '[data-kind="cup"]');
    await q.fill('#r2-input', '1.25 1.27 1.26'); await act(q, 'r2Add');
    ok(await q.locator('.sheet').textContent().then((t) => /extraction/.test(t) && /±/.test(t)), 'sheet shows the extraction the reading implies');
    await act(q, 'r2Save');
    const mixed = await q.locator('main').textContent();
    ok(/measured\s*1\.26 % TDS/.test(mixed.replace(/\s+/g, ' ')), 'mixed card shows the measured cup');
    ok(/than its fractions predict|agrees with its fractions/.test(mixed), 'cup reading checked against the fractions');
    const res3 = q.locator('.card.result');
    ok(/Your cup on the brewing chart/.test(await res3.locator('h2').textContent()) && /1\.26/.test(await res3.locator('.result-nums').textContent()), 'result card switches to the measured cup');
    ok(await res3.locator('svg.resultchart line.rc-err').count() === 1 && await res3.locator('svg.resultchart circle.rc-pt').count() === 1, 'measured point drawn with its uncertainty along the line');
    ok(await res3.locator('svg.resultchart .rc-model polygon').count() === 1 && /The model predicted [0-9.]+ %/.test(await res3.textContent()), 'model shown for comparison');
    ok(/measured E/.test(await res3.locator('ul.levers').textContent()), 'returning E computed from the measured E');
    ok(await res3.locator('svg.bcc text.bcc-cell').count() === 9 && /CLASSIC\s*CENTRE/.test(await res3.locator('svg.bcc text.bcc-cell.ideal').textContent()), 'classic chart: the nine printed cells');
    ok(await res3.locator('svg.bcc line.bcc-ratio').count() === 7 && (await res3.locator('svg.bcc text.bcc-ratio-l').allTextContents()).join(' ') === '40g 45g 50g 55g 60g 65g 70g', 'classic chart: 40–70 g/L ratio lines, labelled');
    ok(/LOWER\s*YIELD/.test(await res3.locator('svg.bcc text.bcc-cell.here').textContent()) && /Classic chart cell: lower yield/.test(await res3.locator('.verdict').textContent()) && /not a verdict on how your cup tastes/.test(await res3.locator('.verdict').textContent()), 'the cell named on the chart and in words, as a drip reference, not a verdict');
    ok(/18%/.test(await res3.locator('svg.bcc').textContent()) && /26%/.test(await res3.locator('svg.bcc').textContent()) && /1\.60%/.test(await res3.locator('svg.bcc').textContent()), 'printed axes: to 26 % and up to 1.60 % (labels next to the cup give way to its tag)');
    ok(await q.evaluate(() => window.__aliquot.state.settings.refractometer && window.__aliquot.state.settings.refractometer.device === 'DiFluid R2 Extract'), 'the R2 is remembered after the first reading');
    await res3.screenshot({ path: path.join(SHOTS, '390-21-result-measured.png') });
    ok(/From your readings of every fraction/.test(mixed), 'recovered yield measured once every fraction is read');
    {
      const cupEy = parseFloat((await res3.locator('.result-nums > div').nth(1).textContent()).replace(/[^0-9.]/g, ''));
      const rc3 = (await res3.locator('table.yields tbody tr').nth(1).textContent()).replace(/\s+/g, ' ');
      const whole = parseFloat(/Recovered[^0-9]*([0-9.]+) %/.exec(rc3)[1]);
      ok(/measured/.test(rc3) && /± [0-9.]+, R2 accuracy/.test(rc3) && !/model range/.test(rc3), 'E read with the R2: recovered yield measured, with the reading accuracy as its uncertainty');
      const tot3 = parseFloat(/≈ ([0-9.]+) %/.exec(await res3.locator('table.yields tbody tr').nth(2).textContent())[1]);
      ok(tot3 >= whole, `total extraction (${tot3} %) never below recovered (${whole} %)`);
      const agree = await q.evaluate(() => { const st = window.__aliquot.state; const s = st.sessions.find((x) => x.id === st.activeId) || st.sessions.at(-1); const c = s.cups[0].id;
        return [window.AliquotCore.expectedTasteForSession(s, c).pe, window.AliquotCore.yieldLadder(s, c).recovered.percent]; });
      ok(whole > cupEy && Math.abs(agree[0] - agree[1]) < 0.05, `measured: recovered ${whole} % above delivered ${cupEy} %, and the research comparison reads the same recovered yield`);
      const px = await res3.evaluate((el) => { const svg = el.querySelector('svg.bcc'); const k = svg.getBoundingClientRect().width / 360; return Math.min(...[...svg.querySelectorAll('text')].map((t) => parseFloat(getComputedStyle(t).fontSize) * k)); });
      ok(px >= 9.9, `chart labels at least 10 px on a 390 px phone (${px.toFixed(1)} px)`);
      await q.fill('input[data-field="targetTds"]', '1.30'); await q.locator('input[data-field="targetTds"]').blur(); await q.waitForTimeout(150);
      const lv = (await res3.locator('ul.levers').textContent()).replace(/\s+/g, ' ');
      ok(/To reach your 1\.30 %/.test(lv) && /dilution only: same coffee, same extraction/.test(lv) && await q.evaluate(() => window.__aliquot.state.settings.targetTds === 1.3), 'your own target strength: the bypass for it, as dilution only');
      await act(q, 'chartOpen', '.chart-full');
      ok(await q.locator('.sheet.chart-sheet svg.bcc').count() === 1 && await q.locator('.sheet .rc-pt').count() === 1 && await q.locator('.sheet .rc-whole').count() === 0, 'chart opens full screen with your cup');
      const w1 = await q.locator('.chart-zoom svg').evaluate((e) => e.getBoundingClientRect().width);
      await act(q, 'chartZoom', '[data-v="2"]');
      const w2 = await q.locator('.chart-zoom svg').evaluate((e) => e.getBoundingClientRect().width);
      ok(w2 > 1.9 * w1 && await q.evaluate(() => document.querySelector('.chart-zoom').scrollWidth > document.querySelector('.chart-zoom').clientWidth), 'zoom 2× doubles the chart and scrolls');
      await q.screenshot({ path: path.join(SHOTS, '390-21d-chart-zoom.png') });
      await act(q, 'close');
      ok(await q.locator('.sheet').count() === 0, 'Done closes the chart');
    }
    await q.screenshot({ path: path.join(SHOTS, '390-20-r2-mixed.png'), fullPage: true });
    const [csvR2] = await Promise.all([q.waitForEvent('download'), q.evaluate(() => { document.querySelector('[data-act="tab"][data-v="journal"]').click(); })
      .then(() => q.locator('details.sec summary', { hasText: 'Backup and files' }).click()).then(() => act(q, 'exportCSV'))]);
    const csvTxt = fs.readFileSync(await csvR2.path(), 'utf8').split('\r\n');
    ok(/fraction_tds_instrument/.test(csvTxt[0]) && /DiFluid R2 Extract,3,/.test(csvTxt[1]), 'CSV carries the refractometer columns');
    // 320 px sheet
    await q.setViewportSize({ width: 320, height: 700 });
    await act(q, 'tab', '[data-v="mix"]'); await act(q, 'r2Open', '[data-kind="cup"]');
    ok(await q.evaluate(() => document.querySelector('.sheet').scrollWidth - window.innerWidth) <= 0, 'R2 sheet fits 320 px');
    ok(p3.errors.length === 0, 'no console errors in the R2 flow: ' + p3.errors.join(' | '));
    await p3.ctx.close();
    // ------------------------------------------- HyTrac: pure percolation with fractions
    const p4 = await newPage(browser, 390);
    const h = p4.page;
    await h.goto(BASE); await h.waitForSelector('.walk'); await act(h, 'walkDone');
    await h.locator('details.sec summary', { hasText: 'Dose, equipment' }).click();
    await act(h, 'allMethods'); await act(h, 'method', '[data-v="hytrac-p1"]'); await h.waitForTimeout(150);
    ok(await h.locator('[data-act="start"]').textContent().then((t) => /HyTrac/.test(t)), 'HyTrac recipe selectable');
    await act(h, 'start');
    ok(await h.locator('ol.pulses li').count() === 3, 'pour schedule shown before the first water');
    ok(await h.locator('.rack.brew figure.vessel.now').count() === 1, 'only the vessel being filled is marked');
    await h.screenshot({ path: path.join(SHOTS, '390-27-hytrac-ready.png') });
    await act(h, 'pourStart');
    await h.clock.runFor(36_000); await h.waitForTimeout(80);
    ok(await h.locator('ol.pulses li.done').count() === 2 && /Next at/.test(await h.locator('.phase').first().textContent()), 'schedule advances with the clock');
    await h.clock.runFor(20_000); await h.waitForTimeout(80);
    ok(await h.locator('[data-act="vesselSwitch"].due').count() === 1, 'switch to M highlighted at its suggested time');
    await h.screenshot({ path: path.join(SHOTS, '390-28-hytrac-switch-due.png') });
    await act(h, 'vesselSwitch');
    ok(await h.locator('.rack.brew figure.vessel.now figcaption b').textContent() === 'M', 'rack follows the vessel switch');
    await h.clock.runFor(25_000); await act(h, 'pourDone');
    ok(await h.locator('.phase').first().textContent().then((t) => /Draining into/.test(t)), 'drain phase after the last pour');
    await h.clock.runFor(25_000); await act(h, 'vesselSwitch');
    await h.clock.runFor(50_000); await act(h, 'flowStop');
    for (const [id, g] of [['E', '49.6'], ['M', '79.3'], ['L', '49.1']]) { await h.fill(`#w-${id}`, g); await act(h, 'saveFraction', `[data-frac="${id}"]`); }
    ok(await h.locator('h1').first().textContent().then((t) => t === 'Mix'), 'HyTrac moves to Mix after weighing');
    let c4 = 0;
    for (const x of [79.3, 49.1, 49.6 * 0.65, 15]) { c4 += x; await h.fill('#mix-reading', c4.toFixed(1)); await act(h, 'record'); }
    const m4 = await h.locator('main').textContent();
    ok(/is mixed/.test(m4) && /Where your cup should land/.test(m4), 'HyTrac cup mixed and placed on the chart');
    ok(/percolation version of the same model/.test(await h.locator('.position').first().innerHTML()), 'chart explains the percolation model');
    const est4 = await h.evaluate(() => { const s = window.__aliquot.state.sessions[0]; const C = window.AliquotCore; const e = C.modelCupEstimate(s, C.cupInputFromSession(s, s.cups[0].id)); return { ok: e.ok, mode: e.mode, e: e.central.concentrations.E, m: e.central.concentrations.M }; });
    ok(est4.ok && est4.mode === 'percolation' && est4.e > est4.m, 'percolation estimate: early drips strongest');
    await h.screenshot({ path: path.join(SHOTS, '390-30-hytrac-mixed.png'), fullPage: true });
    ok(p4.errors.length === 0, 'no console errors in the HyTrac flow: ' + p4.errors.join(' | '));
    await p4.ctx.close();
    // ------------------------------------------- scale trace recorder (Web Bluetooth browsers)
    const p5 = await newPage(browser, 390);
    await p5.ctx.addInitScript(() => {
      const hex = 'a55a0101000900000924000f002a0063d3';   // a reference TIMEMORE weight frame (modbus-be, raw 2340)
      const bytes = new Uint8Array(hex.match(/../g).map((x) => parseInt(x, 16)));
      const fns = [];
      const notify = { uuid: '0000fff1-0000-1000-8000-00805f9b34fb', properties: { notify: true }, addEventListener: (t, fn) => fns.push(fn),
        startNotifications: async () => { setInterval(() => fns.forEach((fn) => fn({ target: { value: new DataView(bytes.slice().buffer) } })), 100); return notify; } };
      const write = { uuid: '0000fff2-0000-1000-8000-00805f9b34fb', properties: { writeWithoutResponse: true }, writeValueWithoutResponse: async () => { window.__scaleWrites = (window.__scaleWrites || 0) + 1; } };
      Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: { requestDevice: async (o) => { window.__traceOpts = o; return {
        name: 'Black Mirror 2', addEventListener() {}, gatt: { connect: async () => ({ getPrimaryServices: async () => [{ uuid: '0000fff0-0000-1000-8000-00805f9b34fb', getCharacteristics: async () => [notify, write] }] }), disconnect() {} } }; } } });
    });
    const sc = p5.page;
    await sc.goto(BASE); await sc.waitForSelector('.walk'); await act(sc, 'walkDone');
    await act(sc, 'scale');
    ok(await sc.locator('.sheet').textContent().then((t) => /Record a Bluetooth trace/.test(t)), 'trace recorder offered where Web Bluetooth exists');
    await act(sc, 'traceConnect'); await sc.clock.runFor(1500); await sc.waitForTimeout(300);
    await act(sc, 'traceMark', '[data-empty="1"]');
    await sc.fill('#trace-g', '234.0'); await act(sc, 'traceMark', ':not([data-empty])');
    await sc.clock.runFor(1500); await sc.waitForTimeout(300);
    const tt = await sc.locator('.sheet').textContent();
    ok(/recognised/.test(tt) && /2340/.test(tt), 'TIMEMORE framing recognised, raw value shown (not grams)');
    ok(await sc.evaluate(() => window.__traceOpts.acceptAllDevices === true && window.__traceOpts.optionalServices.includes(0xfff0)), 'scan lists the published and legacy scale services');
    const [trDl] = await Promise.all([sc.waitForEvent('download'), act(sc, 'traceSave')]);
    const tr = JSON.parse(fs.readFileSync(await trDl.path(), 'utf8'));
    {
      const v = require('../tools/verify-trace.js').analyseTrace(tr, require('../core.js'));
      ok(v.ok && v.format === 'timemore-open' && v.verified === false && v.lines.some((l) => /Fewer than two marks with weight/.test(l)), 'the verifier reads the recorder\'s own file, finds the framing, and claims nothing from one weight: ' + JSON.stringify({ f: v.format, ver: v.verified, lines: v.lines }).slice(0, 400));
    }
    ok(tr.format === 'aliquot-ble-trace' && tr.packets.length > 5 && tr.marks.length === 2 && tr.marks[1].grams === 234 && tr.timemore.variant === 'modbus-be', 'trace saved with packets, marks and the detected variant');
    ok(await sc.evaluate(() => !window.__scaleWrites), 'nothing written to the scale');
    ok(p5.errors.length === 0, 'no console errors in the trace recorder: ' + p5.errors.join(' | '));
    await p5.ctx.close();
    // ------------------------------------------- live TIMEMORE scale: checks, auto pour start/end, pour graph
    const p6 = await newPage(browser, 390);
    await p6.ctx.addInitScript(() => {
      const crc = (bytes) => { let c = 0xffff; for (const b of bytes) { c ^= b; for (let i = 0; i < 8; i++) c = (c & 1) ? (c >>> 1) ^ 0xa001 : c >>> 1; } return c & 0xffff; };
      const frame = (raw) => { const w = raw | 0; const body = [0xa5, 0x5a, 1, 1, 0, 9, (w >>> 24) & 255, (w >>> 16) & 255, (w >>> 8) & 255, w & 255, 0, 0, 0, 0, 0]; const c = crc(body); return new Uint8Array([...body, c >> 8, c & 255]); };
      const S = window.__tm = { raw: 4123, rate: 0, writes: 0 };       // raw counts (÷10 = grams); rate in g/s
      const fns = [];
      const notify = { uuid: '0000fff1-0000-1000-8000-00805f9b34fb', properties: { notify: true }, addEventListener: (t, fn) => fns.push(fn),
        startNotifications: async () => { setInterval(() => { S.raw += Math.round(S.rate); const b = frame(S.raw); fns.forEach((fn) => fn({ target: { value: new DataView(b.buffer) } })); }, 100); return notify; } };
      const write = { uuid: '0000fff2-0000-1000-8000-00805f9b34fb', properties: { writeWithoutResponse: true }, writeValueWithoutResponse: async () => { S.writes++; } };
      Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: { requestDevice: async () => ({
        id: 'tm-1', name: 'TIMEMORE Black Mirror 2', addEventListener() {}, gatt: { connect: async () => ({ getPrimaryServices: async () => [{ uuid: '0000fff0-0000-1000-8000-00805f9b34fb', getCharacteristics: async () => [notify, write] }] }), disconnect() {} } }) } });
    });
    const k = p6.page;
    const tmSet = (o) => k.evaluate((x) => Object.assign(window.__tm, x), o);
    const run = async (ms) => { await k.clock.runFor(ms); await k.waitForTimeout(40); };
    const sess = () => k.evaluate(() => JSON.parse(JSON.stringify(window.__aliquot.state.sessions[0])));
    await k.goto(BASE); await k.waitForSelector('.walk'); await act(k, 'walkDone');
    await act(k, 'scale');
    await act(k, 'scaleConnect'); await run(1000);
    ok(/4123/.test(await k.locator('.scale-live').textContent()), 'raw counts shown before any check');
    await k.fill('#scale-check', '412.3'); await act(k, 'scaleCheck');
    ok(/1 of 2 checks/.test(await k.locator('.sheet').textContent()), 'first check against the display accepted');
    await tmSet({ raw: 2340 }); await run(1500);
    await k.fill('#scale-check', '234'); await act(k, 'scaleCheck'); await run(300);
    ok(/checked/.test(await k.locator('.sheet').textContent()) && /234\.0 g/.test(await k.locator('header .pill.live').textContent()), 'two checks: scale verified, live grams in the header');
    await k.screenshot({ path: path.join(SHOTS, '390-39-scale-sheet.png') });
    await act(k, 'close');
    await k.locator('details.sec summary', { hasText: 'Dose, equipment' }).click();
    await act(k, 'allMethods'); await act(k, 'method', '[data-v="hytrac-p1"]'); await k.waitForTimeout(150);
    await act(k, 'start');
    await tmSet({ raw: 4123 }); await run(2000);            // dripper + vessel set on the scale (not tared)
    ok(await k.locator('.pourlive').count() === 1, 'live pour panel on the brew screen');
    const pourAt = await k.evaluate(() => Date.now());
    await tmSet({ rate: 5 }); await run(2500);
    let ss = await sess();
    ok(Math.abs(ss.stages[0].events.pourStartAt - pourAt) < 400 && /Pouring/.test(await k.locator('.pl-r').textContent()), 'first water detected: clock started at the pour, not at a tap');
    await run(2500);
    ok(/g in/.test(await k.locator('.pl-inline').textContent()), 'water in shown on the brew card while pouring');
    await k.screenshot({ path: path.join(SHOTS, '390-40-scale-live.png') });
    await k.locator('.pourlive').scrollIntoViewIfNeeded();
    await k.screenshot({ path: path.join(SHOTS, '390-40b-scale-live-chart.png') });
    await run(4000); await tmSet({ rate: 0 });           // 45 g bloom
    const at = async (sec) => { const t = await k.evaluate(() => Date.now()); if (pourAt + sec * 1000 > t) await run(pourAt + sec * 1000 - t); };
    await at(35); await tmSet({ rate: 5 }); await at(52); await tmSet({ rate: 0 });            // to 130 g
    await at(55); await tmSet({ raw: 0 }); await at(56.5); await tmSet({ raw: 4400 }); await act(k, 'vesselSwitch');   // lift, swap to M
    await at(64); await tmSet({ raw: 0 });               // tare
    await at(66); await tmSet({ rate: 5 }); await at(82); await tmSet({ rate: 0 });            // last 80 g
    ok(await k.locator('[data-act="pourDone"]').count() === 1, 'still pouring phase right after the flow stops');
    await run(3000);
    ss = await sess();
    const pst = ss.stages[0];
    ok(isFinite(pst.events.pourEndAt) && Math.abs(pst.events.pourEndAt - (pourAt + 82000)) < 600, 'last pour end detected by the scale and back-dated to when the flow stopped');
    ok(pst.water && pst.water.provenance === 'observed_ble' && Math.abs(pst.water.valueGrams - 210) < 2, `water poured taken from the scale (${pst.water && pst.water.valueGrams} g)`);
    ok(/Draining into/.test(await k.locator('.phase').first().textContent()), 'moved on to the drain without a tap');
    await at(105); await tmSet({ raw: 0 }); await at(106); await tmSet({ raw: 3900 }); await act(k, 'vesselSwitch');
    await at(155); await act(k, 'flowStop');
    for (const [id, g] of [['E', 49.6], ['M', 79.3], ['L', 49.1]]) {
      await tmSet({ raw: Math.round(g * 10) }); await run(1500);
      await act(k, 'useScale', `[data-target="w-${id}"]`);
      ok(await k.inputValue(`#w-${id}`) === g.toFixed(1), `${id}: steady scale reading filled in`);
      await act(k, 'saveFraction', `[data-frac="${id}"]`);
    }
    ss = await sess();
    ok(ss.fractions.every((f) => f.collected.provenance === 'observed_ble' && f.collected.origin === 'ble'), 'fraction weights stored as Bluetooth readings');
    ok(ss.scaleTrace && ss.scaleTrace.samples.length > 1500 && ss.scaleTrace.divisor === 10 && ss.scaleTrace.verified === true, 'the whole brew trace is kept with the session');
    ok(await k.locator('h1').first().textContent().then((t) => t === 'Mix'), 'on to Mix');
    let cum6 = 0;
    for (const x of [79.3, 49.1, Math.round(49.6 * 0.65 * 10) / 10, 15]) {
      cum6 = Math.round((cum6 + x) * 10) / 10; await tmSet({ raw: Math.round(cum6 * 10) }); await run(1500);
      await act(k, 'useScale', '[data-target="mix-reading"]'); await act(k, 'record');
    }
    ss = await sess();
    ok(ss.cups[0].steps.length === 4 && ss.cups[0].steps.every((x) => x.provenance === 'observed_ble'), 'mix readings taken from the scale');
    const card = k.locator('.pourcard');
    ok(await card.count() === 1 && await card.locator('svg.pourchart polyline.pc-water').count() === 1, 'How you poured: chart drawn after the brew');
    const ct = await card.textContent();
    ok(/3 pours/.test(ct) && (await card.locator('.pourlist li').count()) === 3 && /reached 4[4-7]\.\d g/.test(ct) && /reached 2(09|10|11)\.\d g/.test(ct), 'each scheduled pour matched with what reached the bed');
    ok(/jumps in the reading/.test(ct), 'tare and vessel moves recognised and left out');
    const est6 = await k.evaluate(() => { const s = window.__aliquot.state.sessions[0]; const C = window.AliquotCore; return C.modelCupEstimate(s, C.cupInputFromSession(s, s.cups[0].id)).assumptions; });
    ok(est6.some((a) => /Pour timing from the scale: 3 pours/.test(a)), 'percolation estimate uses the measured pours');
    await card.scrollIntoViewIfNeeded();
    await k.screenshot({ path: path.join(SHOTS, '390-41-pour-card.png'), fullPage: true });
    ok(await k.evaluate(() => window.__tm.writes === 0), 'nothing written to the scale');
    await act(k, 'tab', '[data-v="journal"]'); await act(k, 'openEntry');
    ok(await k.locator('.pourcard svg.pourchart').count() === 1, 'pour graph kept in the journal entry');
    ok(p6.errors.length === 0, 'no console errors with the live scale: ' + p6.errors.join(' | '));
    await p6.ctx.close();

    // ------------------------------------------------ Blend Designer: several cups from one extraction
    const p9 = await newPage(browser, 390); const z = p9.page;
    await z.goto(BASE); await z.waitForSelector('.walk'); await act(z, 'walkDone');
    await z.locator('details.sec summary', { hasText: 'Dose, equipment' }).click();
    await z.selectOption('select[data-field="refr"]', 'DiFluid R2 Extract'); await z.waitForTimeout(100);
    await act(z, 'start');
    for (const [g, h, id] of [[33, 30, 'E'], [69.9, 122, 'M'], [40, 31, 'L']]) {
      await act(z, 'pourDone'); await z.clock.runFor(h * 1000); await act(z, 'valveOpen'); await z.clock.runFor(10_000); await act(z, 'flowStop');
      await z.fill(`#w-${id}`, String(g)); await act(z, 'saveFraction'); await z.clock.runFor(5_000);
    }
    const dzOpen = async () => { if (!(await z.locator('details.designer').evaluate((d) => d.open))) await z.locator('details.designer summary').click(); };
    await act(z, 'tab', '[data-v="mix"]');
    ok(await z.locator('details.designer').count() === 1, 'Mix offers the Blend Designer before any cup is mixed');
    await dzOpen();
    ok(await z.locator('[data-act="dzMode"][data-v="equal-tds"]').isDisabled(), 'equal strength waits for R2 readings of every fraction');
    const dzRows = () => z.locator('table.dzprev tbody tr').evaluateAll((trs) => trs.map((tr) => [...tr.children].map((c) => c.textContent.trim())));
    let rows = await dzRows();
    ok(rows.length === 2 && rows.every((r) => /read E\/M\/L/.test(r[4])), 'without readings: strength left unknown, never guessed');
    const cupG = (r) => parseFloat(r[3]); const tds = (r) => parseFloat(r[4]);
    ok(Math.abs(cupG(rows[0]) - cupG(rows[1])) < 0.05, `equal mass: both cups ${cupG(rows[0])} g — ${JSON.stringify(rows)}`);
    ok(/Uses E 28\.[01] of 33\.0 g, M 69\.9 of 69\.9 g, L 40\.0 of 40\.0 g/.test(await z.locator('details.designer').textContent()), 'inventory used vs left, per fraction (B returns 70 % of its E share): ' + (/Uses[^.]*/.exec(await z.locator('details.designer').textContent()) || [''])[0]);
    for (const [id, v] of [['E', '2.85'], ['M', '1.24'], ['L', '0.63']]) {
      await act(z, 'r2Open', `[data-kind="fraction"][data-id="${id}"]`); await z.fill('#r2-input', v); await act(z, 'r2Add'); await act(z, 'r2Save');
    }
    await dzOpen();
    rows = await dzRows();
    ok(rows.every((r) => /[0-9.]+ %/.test(r[4])) && tds(rows[0]) > tds(rows[1]), 'with readings: each cup predicted from them; less E at equal mass is weaker');
    await act(z, 'dzMode', '[data-v="equal-tds"]');
    await z.fill('input[data-field="dz"][data-k="targetTds"]', '1.20'); await z.locator('input[data-field="dz"][data-k="targetTds"]').blur(); await z.waitForTimeout(100);
    rows = await dzRows();
    ok(rows.every((r) => r[4] === '1.20 %') && cupG(rows[0]) > cupG(rows[1]), 'equal strength: both 1.20 %, the stronger blend takes more water');
    await z.fill('input[data-field="dz"][data-k="targetTds"]', '3'); await z.locator('input[data-field="dz"][data-k="targetTds"]').blur(); await z.waitForTimeout(100);
    ok(/never concentrate/.test(await z.locator('details.designer').textContent()) && await z.locator('[data-act="dzApply"]').isDisabled(), 'a strength above the weakest cup is refused: water can only dilute');
    await act(z, 'dzMode', '[data-v="water"]');
    await z.fill('input[data-field="dz"][data-k="pct"][data-i="1"][data-f="E"]', '70');
    await z.fill('input[data-field="dz"][data-k="pct"][data-i="0"][data-f="E"]', '70'); await z.locator('input[data-field="dz"][data-k="pct"][data-i="0"][data-f="E"]').blur();
    await z.fill('input[data-field="dz"][data-k="water"][data-i="0"]', '22.5'); await z.locator('input[data-field="dz"][data-k="water"][data-i="0"]').blur();
    await z.fill('input[data-field="dz"][data-k="water"][data-i="1"]', '10'); await z.locator('input[data-field="dz"][data-k="water"][data-i="1"]').blur(); await z.waitForTimeout(100);
    rows = await dzRows();
    ok(rows[0][5] === rows[1][5] && /%/.test(rows[0][5]) && tds(rows[1]) > tds(rows[0]), 'bypass study: same coffee, same delivered yield, the cup with less water is stronger');
    ok(/45 g against 20 g in a full cup is 22\.5 g against 10\.0 g/.test(await z.locator('details.designer').textContent()), 'full-cup bypass translated to the per-cup water');
    await z.screenshot({ path: path.join(SHOTS, '390-45-blend-designer.png'), fullPage: true });
    await act(z, 'dzApply');
    const made = await z.evaluate(() => { const s = window.__aliquot.state.sessions.at(-1); return { n: s.cups.length, codes: s.cups.map((c) => c.code), exp: s.experiment, conds: s.cups.map((c) => c.condition), fixed: s.cups.map((c) => c.fixedTargets) }; });
    ok(made.n === 2 && made.codes.every((c) => /^\d{3}$/.test(c)) && made.exp.type === 'blend-design' && /water 22\.5 vs 10\.0 g/.test(made.exp.variable), 'two blind-coded cups made; the experiment records what differs: ' + made.exp.variable);
    ok(['E', 'M', 'L'].every((id) => made.fixed[0][id] + made.fixed[1][id] <= { E: 33, M: 69.9, L: 40 }[id] + 1e-9), 'together the cups never take more of a fraction than was collected (34.95 g each of 69.9 g M is planned as 34.9, not 35.0): ' + JSON.stringify(made.fixed));
    ok(await z.locator('details.designer').count() === 1 && await z.locator('.seg [data-act="cup"]').count() === 2, 'Mix now switches between the two coded cups');
    ok(p9.errors.length === 0, 'no console errors in the Blend Designer: ' + p9.errors.join(' | '));
    await p9.ctx.close();

    // ------------------------------------------------ Learn: your own brews, organised; Repeat this brew
    const p10 = await newPage(browser, 390); const lp = p10.page;
    await lp.goto(BASE); await lp.waitForSelector('.walk'); await act(lp, 'walkDone');
    const rfxL = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'result.json'), 'utf8'));
    await lp.evaluate((base) => {
      const st = window.__aliquot.state; let t = Date.parse('2026-12-01T08:00:00+08:00');
      const mk = (grind, liking, extra = {}) => { const s = JSON.parse(JSON.stringify(base)); s.id = 'L' + t; s.createdAt = t; s.cups[0].blendedAt = t + 6e4; s.bean = { name: 'Mt. Apo Adoin Espinosa' };
        s.equipment.grinder.setting = grind; s.equipment.water = '100 % Le Minerale';
        s.tastings = [60, 45].map((r, i) => ({ id: s.id + r, cupId: 'cup1', fractionId: null, at: t, round: r, liking: liking[i], intensity: { sweetness: liking[i] - 3, clarity: liking[i] - 4 }, descriptors: [] }));
        Object.assign(s, extra); t += 864e5; st.sessions.push(s); return s; };
      mk('4.2', [6, 6]); mk('4.0', [8, 7]);
    }, rfxL.sessions.cupRead);
    await act(lp, 'tab', '[data-v="journal"]');
    ok(await lp.locator('.jseg [data-act="jview"]').count() === 2, 'Journal offers Brews and Learn');
    await act(lp, 'jview', '[data-v="learn"]');
    const lt = (await lp.locator('main').textContent()).replace(/\s+/g, ' ');
    ok(/Mt\. Apo Adoin Espinosa \(2 brews\)/.test(lt) && /2 brews, 2 cups: 2 read with the R2, 2 tasted/.test(lt), 'Learn: one coffee, counted, readings and tastings told apart');
    ok(/Next experiment/.test(lt) && /Repeat your best-liked Mt\. Apo Adoin Espinosa brew exactly/.test(lt) && /observation; the same result twice is a finding/.test(lt), 'next experiment: repeat the best brew before trusting it');
    ok(await lp.locator('svg.learnchart .lp').count() === 4 && /Cup strength, % TDS \(R2\)/.test(lt), 'one chart: liking against measured strength, a mark per tasting');
    ok(/What changed since the previous brew/.test(lt) && /Grind1Zpresso ZP6 Special 4\.21Zpresso ZP6 Special 4\.0/.test(lt.replace(/ (?=1Zpresso)/g, '')) && /Unchanged: recipe, dose/.test(lt), 'what changed: only the grind, the rest listed as unchanged');
    ok(/single observation/.test(lt) && /Grind: 1Zpresso ZP6 Special 4\.2 → 1Zpresso ZP6 Special 4\.0/.test(lt), 'evidence: the grind change marked a single observation');
    ok(/Higher strength is not assumed to be better/.test(lt), 'no assumption that stronger or more extracted is better');
    await lp.screenshot({ path: path.join(SHOTS, '390-46-learn.png'), fullPage: true });
    await tap(lp, '.next-exp [data-act="repeatBrew"]'); await lp.waitForTimeout(150);
    const rb = (await lp.locator('main').textContent()).replace(/\s+/g, ' ');
    ok(/Repeating Mt\. Apo Adoin Espinosa/.test(rb) && /same recipe, equipment and blend/.test(rb) && await lp.locator('input[data-key="setting"]').inputValue() === '4.0', 'Repeat this brew: Brew is set up from that brew, grind 4.0, measurements empty');
    await act(lp, 'start');
    const rep = await lp.evaluate(() => { const st = window.__aliquot.state; const s = st.sessions.find((x) => x.id === st.activeId);
      return { bean: s.bean.name, grind: s.equipment.grinder.setting, water: s.equipment.water, e: s.cups[0].plan.E, bypass: s.cups[0].bypassPlan.map((b) => b.grams), collected: s.fractions.map((f) => f.collected), tastings: s.tastings.length, tds: s.cups[0].measuredCupTds, repeatOf: s.repeatOf }; });
    ok(rep.bean === 'Mt. Apo Adoin Espinosa' && rep.grind === '4.0' && rep.water === '100 % Le Minerale' && rep.e.mode === 'percent' && rep.e.value === 65 && rep.bypass.join('+') === '15+30', 'the repeat carries recipe, equipment and blend (E 65 %, 15 + 30 g water)');
    ok(rep.collected.every((c) => c === null) && rep.tastings === 0 && rep.tds === null && /^L/.test(rep.repeatOf), 'and every measurement starts empty');
    ok(p10.errors.length === 0, 'no console errors in Learn and Repeat: ' + p10.errors.join(' | '));
    await p10.ctx.close();

    // ------------------------------------------------ Bluetooth: a stalled list, refusals, drops, the wrong device
    const p8 = await newPage(browser, 390);
    await p8.ctx.addInitScript(() => {
      const B = window.__bt = { mode: 'ok', calls: 0, connects: 0, connectHang: false, failConnects: 0, avail: true, raw: 2340, pick: { name: 'TIMEMORE Black Mirror 2', kind: 'tm' }, dev: null, resolve: null };
      const u = (x) => `0000${x}-0000-1000-8000-00805f9b34fb`;
      const crc = (bytes) => { let c = 0xffff; for (const b of bytes) { c ^= b; for (let i = 0; i < 8; i++) c = (c & 1) ? (c >>> 1) ^ 0xa001 : c >>> 1; } return c & 0xffff; };
      const frame = (raw) => { const w = raw | 0; const body = [0xa5, 0x5a, 1, 1, 0, 9, (w >>> 24) & 255, (w >>> 16) & 255, (w >>> 8) & 255, w & 255, 0, 0, 0, 0, 0]; const c = crc(body); return new Uint8Array([...body, c >> 8, c & 255]); };
      const chan = (dev, id, bytes) => { const fns = []; let timer = null; const ch = { uuid: u(id), properties: { notify: true }, addEventListener: (t, fn) => fns.push(fn),
        startNotifications: async () => { clearInterval(timer); timer = setInterval(() => { if (!dev.gatt.connected) return; const b = bytes(); fns.forEach((fn) => fn({ target: { value: new DataView(b.buffer) } })); }, 100); return ch; } }; return ch; };
      const server = (dev, kind) => {
        const svcs = kind === 'tm' ? [{ uuid: u('fff0'), getCharacteristics: async () => [chan(dev, 'fff1', () => frame(B.raw))] }]
          : kind === 'other' ? [{ uuid: u('180a'), getCharacteristics: async () => [] }, { uuid: u('ffe0'), getCharacteristics: async () => [chan(dev, 'ffe4', () => new Uint8Array([0x10, 0x20, 0x30, 0x40]))] }]
          : [{ uuid: u('00ff'), getCharacteristics: async () => [{ uuid: u('ff01'), properties: { notify: true } }, chan(dev, 'aa01', () => new Uint8Array([]))] }];
        return { getPrimaryServices: async () => svcs,
          getPrimaryService: async (id) => { const want = typeof id === 'number' ? u(id.toString(16).padStart(4, '0')) : id; const f = svcs.find((x) => x.uuid === want); if (!f) throw Object.assign(new Error('No Services matching UUID found in Device.'), { name: 'NotFoundError' }); return f; } };
      };
      const device = (name, kind) => {
        const l = [];
        const dev = { id: 'id-' + name, name, addEventListener: (t, fn) => { if (t === 'gattserverdisconnected') l.push(fn); },
          gatt: { connected: false,
            connect: () => { B.connects++; if (B.connectHang) return new Promise(() => {});
              if (B.failConnects > 0) { B.failConnects--; return Promise.reject(Object.assign(new Error('GATT Server is disconnected. Cannot perform GATT operations.'), { name: 'NetworkError' })); }
              dev.gatt.connected = true; return Promise.resolve(server(dev, kind)); },
            disconnect: () => { if (!dev.gatt.connected) return; dev.gatt.connected = false; setTimeout(() => l.forEach((fn) => fn({})), 0); } },
          drop: () => { dev.gatt.connected = false; l.forEach((fn) => fn({})); } };
        return dev;
      };
      Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: {
        getAvailability: async () => B.avail,
        requestDevice: (opts) => {
          B.calls++; B.lastOpts = opts;
          if (B.mode === 'throw') throw new TypeError("Failed to execute 'requestDevice': Invalid Service name");
          if (B.mode === 'hang') return new Promise(() => {});
          if (B.mode === 'later') return new Promise((res) => { B.resolve = () => res(B.dev = device(B.pick.name, B.pick.kind)); });
          if (B.mode === 'cancel') return Promise.reject(Object.assign(new Error('User cancelled the requestDevice() chooser.'), { name: 'NotFoundError' }));
          if (B.mode === 'denied') return Promise.reject(Object.assign(new Error('Bluetooth permission has been blocked.'), { name: 'NotAllowedError' }));
          return Promise.resolve(B.dev = device(B.pick.name, B.pick.kind));
        } } });
    });
    const b = p8.page;
    const bset = (o) => b.evaluate((x) => Object.assign(window.__bt, x), o);
    const bget = () => b.evaluate(() => ({ calls: window.__bt.calls, connects: window.__bt.connects }));
    const brun = async (ms) => { await b.clock.runFor(ms); await b.waitForTimeout(60); };
    const sheetText = async () => (await b.locator('.sheet').textContent()).replace(/\s+/g, ' ');
    const connectEnabled = () => b.locator('.sheet button[data-act="scaleConnect"]:not([disabled])').count();
    await b.goto(BASE); await b.waitForSelector('.walk'); await act(b, 'walkDone');
    await act(b, 'scale'); await brun(100);
    ok(await b.locator('.btcheck').count() === 1 && /Bluetooth: on/.test(await b.locator('.btcheck').textContent()), 'Bluetooth check under the Connect button, radio reported on');
    ok(/close the TIMEMORE app/i.test(await sheetText()), 'before connecting: close the TIMEMORE app, wake the scale');
    // 1. the list never answers: the screen must still have buttons
    await bset({ mode: 'hang' });
    await act(b, 'scaleConnect');
    ok(/Pick your scale in the list/.test(await sheetText()) && await connectEnabled() === 1 && await b.locator('.sheet [data-act="scaleCancel"]').count() === 1, 'a list that never answers leaves Try again and Cancel on screen');
    ok(/Connecting…/.test(await b.locator('header').textContent()), 'header shows the scale is connecting');
    await act(b, 'scaleCancel');
    ok(await connectEnabled() === 1 && /Connect scale/.test(await sheetText()), 'Cancel brings back a working Connect button');
    // 2. Try again after a stalled list connects
    await act(b, 'scaleConnect');
    await bset({ mode: 'ok' }); await act(b, 'scaleConnect'); await brun(500);
    ok(/2340/.test(await b.locator('.scale-live').textContent()), 'Try again after a stalled list connects and reads the scale');
    ok(/scale: picked "TIMEMORE Black Mirror 2"/.test(await b.locator('pre.btlog').textContent()) && /first weight reading \(raw 2340\)/.test(await b.locator('pre.btlog').textContent()), 'each step written to the Bluetooth log');
    // 3. the scale drops: reconnect by itself
    await b.evaluate(() => window.__bt.dev.drop()); await b.waitForTimeout(60);
    ok(/Reconnecting/.test(await b.locator('header').textContent()) && /Reconnecting \(try 1 of 3\)/.test(await sheetText()), 'a dropped scale is retried at once');
    await brun(1200);
    ok(/2340/.test(await b.locator('.scale-live').textContent()) && /Scale reconnected/.test(await b.locator('body').textContent()), 'reconnected on its own, readings flowing again');
    // 4. it keeps failing: give up after three tries, then Reconnect without the list
    await bset({ failConnects: 3 });
    const before = await bget();
    await b.evaluate(() => window.__bt.dev.drop()); await brun(900); await brun(3100); await brun(8100);
    ok(/Reconnect TIMEMORE Black Mirror 2/.test(await sheetText()) && /stopped answering/.test(await sheetText()), 'after three failed tries: Reconnect offered, with why');
    await act(b, 'scaleReconnect'); await brun(400);
    const after = await bget();
    ok(/2340/.test(await b.locator('.scale-live').textContent()) && after.calls === before.calls, 'Reconnect works without opening the device list again');
    await act(b, 'scaleDisconnect');
    // 5. connecting hangs: a time limit, then a way out
    await bset({ connectHang: true });
    await act(b, 'scaleConnect'); await b.waitForTimeout(60);
    ok(/Connecting to/.test(await sheetText()) && await b.locator('.sheet [data-act="scaleCancel"]').count() === 1, 'while connecting, Cancel is offered');
    await brun(20500);
    ok(/took longer than 20 s/.test(await sheetText()) && /close that app/.test(await sheetText()) && await connectEnabled() === 1, 'a hung connection times out with advice and a Connect button');
    await bset({ connectHang: false });
    // 6. closing the list is not an error; refusals and a broken list are explained
    await bset({ mode: 'cancel' }); await act(b, 'scaleConnect');
    ok(await b.locator('.sheet .bt-error').count() === 0 && await connectEnabled() === 1, 'closing the list just returns to Connect');
    await bset({ mode: 'denied' }); await act(b, 'scaleConnect');
    ok(/Settings › Bluefy › Bluetooth/.test(await b.locator('.sheet .bt-error').textContent()), 'Bluetooth not allowed: says where to switch it on');
    await bset({ mode: 'throw' }); await act(b, 'scaleConnect');
    ok(/Invalid Service name/.test(await b.locator('.sheet .bt-error').textContent()) && await connectEnabled() === 1, 'a list that fails to open is reported, the button stays');
    // 7. a pick that arrives after Cancel is ignored
    await bset({ mode: 'later' }); await act(b, 'scaleConnect'); await act(b, 'scaleCancel');
    await b.evaluate(() => window.__bt.resolve()); await brun(300); await act(b, 'close'); await act(b, 'scale');
    ok(await b.locator('.scale-live').count() === 0 && /picked after Cancel; ignored/.test(await b.locator('pre.btlog').textContent()), 'a device picked after Cancel is let go');
    // 8. the wrong device, and a TIMEMORE that speaks another format
    await bset({ mode: 'ok', pick: { name: 'R2', kind: 'r2' } }); await act(b, 'scaleConnect'); await brun(200);
    ok(/is your DiFluid R2, not the scale/.test(await sheetText()), 'the R2 picked as a scale is recognised');
    await bset({ pick: { name: 'TIMEMORE TES008', kind: 'other' } });
    const c0 = (await bget()).calls;
    await act(b, 'scaleConnect'); await brun(200);
    ok(/a TIMEMORE scale, but it doesn't use the Bluetooth format TIMEMORE published/.test(await sheetText()) && /180a, ffe0/.test(await sheetText()), 'a TIMEMORE scale without the published format is named, with what it offers');
    await act(b, 'scaleRecord'); await brun(1500);
    ok(/packets recorded/.test(await sheetText()) && (await bget()).calls === c0 + 1, 'Record its data reuses the same scale: no second device list');
    ok(/TIMEMORE TES008/.test(await sheetText()), 'trace names the scale');
    await act(b, 'traceStop');
    await b.screenshot({ path: path.join(SHOTS, '390-42-bluetooth-check.png'), fullPage: true });
    const log = await b.locator('pre.btlog').textContent();
    ok(/services 180a, ffe0: TIMEMORE scale/.test(log) && /no FFF1 weight channel/.test(log) && /reconnecting \(try 1 of 3\)/.test(log), 'the log tells the story: services found, what was missing, the reconnects');
    // 9. Bluetooth off
    await act(b, 'close'); await bset({ avail: false }); await brun(6000); await act(b, 'scale'); await brun(100);
    ok(await b.locator('.btcheck[open]').count() === 1 && /off or not allowed/.test(await b.locator('.btcheck').textContent()), 'Bluetooth off: the check opens by itself and says so');
    ok(p8.errors.length === 0, 'no console errors in the Bluetooth flows: ' + p8.errors.join(' | '));
    await p8.ctx.close();

    // ------------------------------------------------ faults and updates
    const p7 = await newPage(browser, 390); const f = p7.page;
    await f.goto(BASE); await f.waitForSelector('.walk'); await act(f, 'walkDone');
    await f.evaluate(() => { const e = new Error('boom from a test'); window.dispatchEvent(new ErrorEvent('error', { error: e, message: e.message })); }); await f.waitForTimeout(150);
    const fb = f.locator('.banner.fault');
    ok(await fb.count() === 1 && /boom from a test/.test(await fb.textContent()) && /Your brews are saved/.test(await fb.textContent()), 'an uncaught error shows a banner instead of failing silently');
    ok(await fb.locator('[data-act="reload"]').count() === 1 && await fb.locator('[data-act="faultCopy"]').count() === 1, 'banner offers Reload and Copy details');
    await f.evaluate(() => { Promise.reject(new Error('boom from a test')); });
    await f.waitForTimeout(100);
    ok(await f.evaluate(() => window.__aliquot.state.fault.count) === 2 && await f.locator('.banner.fault').count() === 1, 'a repeated error is counted, not stacked');
    await f.evaluate(() => { Promise.reject(Object.assign(new Error('User cancelled the requestDevice() chooser.'), { name: 'NotFoundError' })); });
    await f.waitForTimeout(100);
    ok(!/cancelled/.test(await f.locator('main').textContent()), 'a cancelled Bluetooth chooser is not reported as a fault');
    await act(f, 'faultDismiss');
    ok(await f.locator('.banner.fault').count() === 0, 'Dismiss clears the banner');
    // a sheet that fails to draw closes instead of blanking the screen
    await f.evaluate(() => { const st = window.__aliquot.state; st.chart = { cid: 'y', zoom: 1 }; Object.defineProperty(st.chart, 'sid', { get() { throw new Error('sheet boom'); } }); st.sheet = 'chart'; });
    await act(f, 'tab', '[data-v="brew"]');
    ok(await f.locator('.sheet').count() === 0 && await f.locator('[data-act="start"]').count() === 1 && /sheet boom/.test(await f.locator('.banner.fault').textContent()), 'a broken sheet closes; the screen stays usable');
    await act(f, 'faultDismiss');
    // update: only after a version was already in control, and never mid-brew
    await f.evaluate(() => navigator.serviceWorker.ready); await f.reload(); await f.waitForSelector('[data-act="start"]');
    ok(await f.evaluate(() => !!navigator.serviceWorker.controller), 'service worker in control after a reload');
    await f.context().setOffline(true);
    const offline = await f.evaluate(async () => {
      const asset = await fetch('not-cached-module.js').then((r) => r.headers.get('content-type') || `status ${r.status}`, () => 'failed');
      const core = await fetch('core.js').then((r) => r.headers.get('content-type'), () => 'failed');
      const lab = await fetch('lab.js').then((r) => r.headers.get('content-type'), () => 'failed');
      return { asset, core: /javascript/.test(core) && /javascript/.test(lab) ? core : `core ${core}, lab ${lab}` };
    });
    ok(offline.asset === 'failed' && /javascript/.test(offline.core), `offline: a missing script fails as itself (${offline.asset}); cached scripts still load (${offline.core})`);
    await f.goto(BASE + 'not-a-cached-page'); await f.waitForSelector('nav.tabs');
    ok(await f.locator('nav.tabs').count() === 1, 'offline: navigating to an uncached page still opens the app');
    await f.context().setOffline(false); await f.goto(BASE); await f.waitForSelector('[data-act="start"]');
    await f.evaluate(() => navigator.serviceWorker.dispatchEvent(new Event('controllerchange'))); await f.waitForTimeout(100);
    ok(await f.locator('.banner.update').count() === 1 && await f.locator('.banner.update [data-act="reload"]').count() === 1, 'a new version offers Reload');
    await act(f, 'start');
    ok(await f.locator('.banner.update').count() === 0, 'no update banner mid-brew');
    ok(p7.errors.every((e) => /boom from a test|sheet boom|requestDevice\(\) chooser|ERR_FAILED|ERR_INTERNET_DISCONNECTED/.test(e)), 'only the deliberate errors logged: ' + p7.errors.join(' | '));
    await p7.ctx.close();
    // ------------------------------------------------ 1.10 lab notebook: the 15 g brew of December 2026
    {
      const C0 = require('../core.js');
      const sample = require('../fixtures/web-export-sample.json');
      const src = JSON.parse(JSON.stringify((typeof sample.payload === 'string' ? JSON.parse(sample.payload) : sample.payload).sessions[0]));
      src.bean = { name: 'Mt. Apo Adoin Espinosa' }; src.dose.valueGrams = 15; src.status = 'complete';
      const col = { E: 34.2, M: 67.6, L: 39.0 };
      for (const fr of src.fractions) { fr.collected.valueGrams = col[fr.id]; fr.concentration = { value: null, provenance: 'missing' }; fr.transactions = []; }
      const c0 = src.cups[0];
      c0.allocations = [['E', 22.2], ['M', 67.6], ['L', 39.0]].map(([fractionId, grams]) => ({ fractionId, grams, at: 1 }));
      c0.steps = c0.steps.map((st) => (st.kind === 'fraction' ? { ...st, actualGrams: col[st.ref] === 34.2 ? 22.2 : col[st.ref] } : st));
      c0.bypass = [{ id: 'room', label: 'Room-temperature water', grams: 8, tempC: null }, { id: 'hot', label: 'Hot water', grams: 13, tempC: null, nominalTempC: 90 }];
      c0.measuredFinalMass = { valueGrams: 149.8, provenance: 'observed_manual' }; c0.reconciliation = null;
      c0.measuredCupTds = C0.refractometerRecord({ values: [1.79, 1.81], mode: 'single', origin: 'manual', sampleTempC: 27.2 }, c0.blendedAt + 1);
      src.tastings = [{ id: 't-real', cupId: 'cup1', fractionId: null, at: c0.blendedAt + 60000, round: 60, nominalTempC: 60, measuredTempC: null, minutesSinceBlend: 1, blindCode: null,
        intensity: { sweetness: 4 }, liking: 6, descriptors: ['bitter orange', 'intense'], note: 'sweet, bitter-orange aftertaste' }];
      const realFile = path.join(SHOTS, 'brew-15g.json');
      fs.writeFileSync(realFile, JSON.stringify(await C0.buildExport({ sessions: [src], legacy: [], waters: [] }, 'web', 'e2e')));
      const p11 = await newPage(browser, 390); const q = p11.page;
      const S = () => q.evaluate(() => JSON.parse(JSON.stringify(window.__aliquot.state.sessions[0])));
      const blurFill = async (sel, v) => { const el = q.locator(sel).first(); await el.fill(String(v)); await el.press('Tab'); await q.waitForTimeout(150); };
      await q.goto(BASE); await q.waitForSelector('.walk'); await act(q, 'walkDone'); await act(q, 'tab', '[data-v="journal"]');
      await q.setInputFiles('#import-file', realFile); await q.waitForSelector('text=Import — dry run'); await act(q, 'importApply');
      ok((await S()).id === src.id, '1.10: the 15 g brew imports unchanged');
      await act(q, 'openEntry');
      ok(/1\.80/.test(await q.locator('main').textContent()) && /18\.0/.test(await q.locator('main').textContent()), 'criteria 1–3: the entry shows 1.80 % and 18.0 % delivered');
      // 6: dose edited after completion → every yield recalculates; undo restores it
      await act(q, 'editOpen'); await q.locator('summary', { hasText: 'Setup' }).click();
      await blurFill('input[data-path*="\\"dose\\""][data-t="num"]', '15.2');
      let s = await S();
      ok(s.dose.valueGrams === 15.2 && s.revisions.length === 1 && s.revisions[0].from === 15, 'criterion 6: dose edited after completion, with the old value kept');
      ok(/was 15/.test(await q.locator('.ef.changed').first().textContent()), 'the edited field shows the original value');
      await act(q, 'edClose');
      ok(/17\.7/.test(await q.locator('main').textContent()), 'criterion 26: the result card recalculated from the new dose (17.7 %)');
      await act(q, 'editOpen'); await act(q, 'revUndo');
      s = await S(); ok(s.dose.valueGrams === 15 && s.revisions.length === 2 && s.revisions[1].restores, 'undo puts the dose back and records that it did');
      // 7–8: final mass and a fraction mass
      await q.locator('summary', { hasText: 'Cups' }).click();
      await blurFill('input[data-path*="measuredFinalMass"]', '150.0');
      await q.locator('summary', { hasText: 'Fractions' }).click();
      await blurFill('input[data-path*="\\"E\\"},\\"collected"]', '34.0');
      s = await S(); ok(s.cups[0].measuredFinalMass.valueGrams === 150 && s.fractions[0].collected.valueGrams === 34, 'criteria 7–8: weighed cup and a fraction mass edited after completion');
      ok(C0.inventory(s).E.remaining.toFixed(1) === '11.8', 'the reserve follows the corrected E mass');
      // 9–10: a fraction reading added after tasting, then replaced
      await tap(q, '[data-act="r2Open"][data-kind="fraction"][data-id="M"]'); await q.waitForSelector('#r2-input');
      await q.fill('#r2-input', '1.50'); await act(q, 'r2Add'); await act(q, 'r2Save');
      await tap(q, '[data-act="r2Open"][data-kind="fraction"][data-id="M"]'); await q.waitForSelector('#r2-input');
      await act(q, 'r2Remove', '[data-i="0"]'); await q.fill('#r2-input', '1.52 1.53'); await act(q, 'r2Add'); await act(q, 'r2Save');
      s = await S(); const mRevs = s.revisions.filter((r) => /TDS reading: M/.test(r.label));
      ok(s.fractions[1].concentration.reading.tdsPercent.join(',') === '1.52,1.53' && mRevs.length === 2 && mRevs[1].from.reading.tdsPercent[0] === 1.5, 'criteria 9–10: reading added after tasting, then replaced; the wrong one stays in the history');
      // 15–16: unplanned pour added, then deleted
      await q.locator('summary', { hasText: 'Stages and pours' }).click();
      await q.fill('#ep-M', '12'); await act(q, 'edPourAdd', '[data-stage="M"]');
      s = await S(); ok(s.stages[1].water.valueGrams === 92 && s.stages[1].extraPours.length === 1, 'criterion 16: unplanned 12 g pour makes M 92 g');
      await act(q, 'edPourDel', '[data-stage="M"]');
      s = await S(); ok(s.stages[1].water.valueGrams === 80 && s.stages[1].extraPours.length === 0, 'criterion 15: the accidental pour is deleted and M is 80 g again');
      // 19: a refractometer sample logged against E
      await q.fill('#et-g-E', '1.0'); await q.selectOption('#et-r-E', 'refractometer'); await act(q, 'edAddTxn', '[data-frac="E"]');
      s = await S(); ok(C0.inventory(s).E.sampled === 1, 'criterion 19: sample loss recorded and taken from E');
      await q.locator('summary', { hasText: 'Tags, conclusion and notes' }).click();
      await blurFill('input[data-path="[&quot;tags&quot;]"], input[data-t="tags"]', 'dilution, E study');
      await q.screenshot({ path: path.join(SHOTS, '390-40-edit-brew.png'), fullPage: true });
      // 11–12: reopen the completed brew, add water to the finished cup
      await act(q, 'reopen'); s = await S();
      ok(s.status === 'tasting' && await q.locator('nav.tabs [aria-current="page"], nav.tabs .on, nav.tabs [aria-selected="true"]').count() >= 0, 'criterion 11: completed brew reopened');
      await act(q, 'tab', '[data-v="mix"]');
      await act(q, 'ccOpen', '[data-kind="water"]'); await blurFill('input[data-field="cc"][data-k="hot"]', '36.2'); await act(q, 'ccSave');
      const rowsTxt = await q.locator('.cstate').allTextContents();
      ok(rowsTxt.length === 2 && /186\.2/.test(rowsTxt[1]) && /1\.45/.test(rowsTxt[1]) && /from your readings/.test(rowsTxt[1]), `criteria 4, 12: 36.2 g added → 1.45 % derived (${rowsTxt[1].replace(/\s+/g, ' ')})`);
      ok(/yield 18\.0/.test(rowsTxt[0]) && /yield 18\.0/.test(rowsTxt[1].replace(/\s+/g, ' ')), 'criterion 5: delivered yield unchanged by dilution');
      ok(await q.locator('.dillab, details.sec summary:has-text("Dilution lab")').count() >= 1, 'the dilution lab is offered once the cup has a strength');
      await q.screenshot({ path: path.join(SHOTS, '390-41-cup-changes.png'), fullPage: true });
      // the reading belongs to the state: a second reading after the change
      await tap(q, '[data-act="r2Open"][data-kind="state"]'); await q.waitForSelector('#r2-input');
      await q.fill('#r2-input', '1.46'); await act(q, 'r2Add'); await act(q, 'r2Save');
      ok(/1\.46/.test((await q.locator('.cstate').nth(1).textContent())) && /expected 1\.45/.test(await q.locator('.cstate').nth(1).textContent()), 'a reading after the change is measured, with the derived value beside it');
      // re-taste after the change, at room temperature, with the advanced attributes
      await act(q, 'tab', '[data-v="taste"]');
      ok(await q.locator('.card.taste h3', { hasText: 'after' }).count() >= 1, 'Taste offers the changed cup again');
      await act(q, 'addRound', '[data-v="room"]'); await act(q, 'smode');
      const room = q.locator('.card.taste', { hasText: 'room temperature' }).first();
      await room.locator('[data-act="int"][data-attr="bitterness"][data-v="2"]').click(); await room.locator('[data-act="qual"][data-attr="bitterness"][data-v="4"]').click();
      await room.locator('[data-act="like"][data-v="7"]').click(); await room.locator('[data-act="saveTaste"]').click(); await q.waitForTimeout(150);
      s = await S(); const tr = s.tastings[s.tastings.length - 1];
      ok(tr.roundLabel === 'room' && tr.intensity.bitterness === 2 && tr.quality.bitterness === 4 && tr.liking === 7 && tr.stateId === s.cups[0].mods[0].id, 'room-temperature tasting: intensity, quality and liking kept apart, tied to the diluted state');
      // 17: several cups from one extraction (blind strength test)
      await act(q, 'tab', '[data-v="mix"]');
      if (await q.locator('details.sec summary', { hasText: 'Dilution lab' }).count()) await q.locator('details.sec summary', { hasText: 'Dilution lab' }).first().click();
      await q.locator('.dillab summary', { hasText: 'Blind strength test' }).click();
      await blurFill('.dillab input[data-k="alT"]', '1.46, 1.40, 1.30');
      await act(q, 'aliquots');
      s = await S();
      ok(s.cups.length === 4 && s.cups.slice(1).every((c) => c.code && c.other[0].grams === 30) && s.experiment.template === 'concentration', 'criterion 17: three coded aliquot cups made from one cup');
      ok(await q.locator('h1', { hasText: 'Taste' }).count() === 1 && /Blind trial/.test(await q.locator('main').textContent()), 'aliquots are tasted blind');
      // 1.11 fix: an aliquot is shown as a portion of another cup, not scored as a whole brew
      await act(q, 'tab', '[data-v="mix"]'); await tap(q, `[data-act="cup"][data-cup="${s.cups[1].id}"]`); await q.waitForTimeout(150);
      ok(/A portion for a side-by-side test/.test(await q.locator('main').textContent()) && await q.locator('main .card.result').count() === 0, '1.11: an aliquot cup is not given a whole-brew position or yield');
      await tap(q, '[data-act="cup"][data-cup="cup1"]'); await q.waitForTimeout(100);
      // 22–23: export with history and changes, restore into an empty app
      await act(q, 'tab', '[data-v="journal"]'); if (await q.locator('[data-act="back"]').count()) await act(q, 'back');
      await q.locator('details.sec summary', { hasText: 'Backup and files' }).click();
      const [dl] = await Promise.all([q.waitForEvent('download'), act(q, 'exportJSON')]);
      const f110 = path.join(SHOTS, 'export-110.json'); await dl.saveAs(f110);
      const exp110 = JSON.parse(fs.readFileSync(f110, 'utf8'));
      ok(exp110.schemaVersion === 1 && exp110.payload.sessions[0].revisions.length >= 8 && exp110.payload.labSettings, 'the backup carries the edit history and lab settings, schema unchanged');
      const fresh = await newPage(browser, 390); const fp = fresh.page;
      await fp.goto(BASE); await fp.waitForSelector('.walk'); await act(fp, 'walkDone'); await act(fp, 'tab', '[data-v="journal"]');
      await fp.setInputFiles('#import-file', f110); await fp.waitForSelector('text=Import — dry run'); await act(fp, 'importApply'); await fp.waitForTimeout(200);
      const back = await fp.evaluate(() => JSON.parse(JSON.stringify(window.__aliquot.state.sessions)));
      ok(C0.canonicalJSON(back) === C0.canonicalJSON(exp110.payload.sessions), 'criterion 23: restored field for field, history and cup changes included');
      await fresh.ctx.close();
      // journal search and tag filter
      await q.fill('.jsearch input[type="search"]', 'bitter orange'); await q.locator('.jsearch input[type="search"]').press('Enter'); await q.waitForTimeout(150);
      ok(await q.locator('button.entry').count() === 1, 'search finds the brew by a tasting descriptor');
      await q.fill('.jsearch input[type="search"]', 'kenya'); await q.locator('.jsearch input[type="search"]').press('Enter'); await q.waitForTimeout(150);
      ok(await q.locator('button.entry').count() === 0 && /No brews match/.test(await q.locator('main').textContent()), 'and nothing for a word it does not contain');
      await act(q, 'jqClear');
      // report and Learn
      await act(q, 'openEntry');
      const [rep] = await Promise.all([q.waitForEvent('download'), act(q, 'report')]);
      const repPath = path.join(SHOTS, 'report.md'); await rep.saveAs(repPath);
      const md = fs.readFileSync(repPath, 'utf8');
      ok(/\| As mixed \| 150\.0 \| 1\.80/.test(md) && /Diluted|water/.test(md) && /Experiment/.test(md), 'readable report with cup states and the experiment');
      await act(q, 'back'); await act(q, 'jview', '[data-v="learn"]');
      ok(/How well the model predicts your cups/.test(await q.locator('main').textContent()), 'Learn tracks the model against readings');
      const titles = await q.locator('svg.learnchart .lp title').allTextContents();
      ok(titles.some((t) => /^1\.46 % TDS, liking 7/.test(t)), `1.11 fix: Learn places the room tasting at the diluted cup's 1.46 %, not the 1.80 % as mixed (${titles.join(' / ')})`);
      // the new screens fit a 320 px phone
      await q.setViewportSize({ width: 320, height: 700 });
      const wide = [];
      for (const [label, go] of [['journal entry', async () => { await act(q, 'jview', '[data-v="brews"]'); await act(q, 'openEntry'); }], ['edit brew', async () => { await act(q, 'editOpen'); for (const sm of await q.locator('details.edsec > summary').all()) await sm.click(); }],
        ['mix', async () => { await act(q, 'edClose'); await act(q, 'tab', '[data-v="mix"]'); }], ['taste', async () => { await act(q, 'tab', '[data-v="taste"]'); }]]) {
        await go(); await q.waitForTimeout(150);
        const w = await q.evaluate(() => document.documentElement.scrollWidth); if (w > 320) wide.push(`${label} ${w}px`);
      }
      ok(wide.length === 0, `1.10 screens have no horizontal overflow at 320 px ${wide.join(', ')}`);
      await q.screenshot({ path: path.join(SHOTS, '320-42-taste-110.png'), fullPage: true });
      ok(p11.errors.length === 0, 'no console errors in the lab notebook: ' + p11.errors.join(' | '));
      await p11.ctx.close();
    }
    // ------------------------------------------------ 13–14: brew differently, save unfinished, resume
    {
      const p12 = await newPage(browser, 390); const r = p12.page;
      await r.goto(BASE); await r.waitForSelector('.walk'); await act(r, 'walkDone');
      await act(r, 'start');
      await r.locator('details.sec summary', { hasText: 'Brewing differently?' }).click();
      await r.fill('#xp-g', '5'); await act(r, 'stagePour');
      await act(r, 'stageSkip');
      let s = await r.evaluate(() => JSON.parse(JSON.stringify(window.__aliquot.state.sessions[0])));
      ok(s.stages[0].water.valueGrams === 65 && s.stages[0].skipped && s.stageIndex === 1, 'an unplanned pour and a skipped stage during the brew');
      await act(r, 'pause');
      ok(await r.evaluate(() => window.__aliquot.state.activeId) === null, 'criterion 13: unfinished brew saved as a draft');
      await act(r, 'tab', '[data-v="journal"]');
      ok(/brewing/.test(await r.locator('button.entry').first().textContent()), 'the draft is listed in the journal as unfinished');
      await r.reload(); await r.waitForSelector('nav.tabs');
      // on reopening the app, a brew left mid-way comes back by itself; from the journal it resumes too
      const again = await r.evaluate(() => window.__aliquot.state.activeId);
      if (!again) { await act(r, 'tab', '[data-v="journal"]'); await act(r, 'openEntry'); await act(r, 'resume'); }
      const after = await r.evaluate(() => { const st = window.__aliquot.state; const x = st.sessions.find((y) => y.id === st.activeId); return x ? { id: x.id, i: x.stageIndex } : null; });
      ok(after && after.id === s.id && after.i === 1, 'criterion 14: the draft resumes at the stage it was left on');
      ok(p12.errors.length === 0, 'no console errors while brewing differently: ' + p12.errors.join(' | '));
      await p12.ctx.close();
    }

    // ------------------------------------------------ 1.11: Triple Immersion Bloom Titration, Compete
    {
      const p13 = await newPage(browser, 390); const t = p13.page;
      const S = () => t.evaluate(() => JSON.parse(JSON.stringify(window.__aliquot.state.sessions.find((x) => x.recipe.id === 'tibt'))));
      const status = () => t.evaluate(() => { const st = window.__aliquot.state; const x = st.sessions.find((y) => y.recipe.id === 'tibt'); return window.AliquotLab.outputStatus(x, 'cup1'); });
      await t.goto(BASE); await t.waitForSelector('.walk'); await act(t, 'walkDone');
      // 1.11.1: the method is chosen at the top of Brew; after an update, Brew says what is new
      await t.evaluate(() => { window.__aliquot.state.settings.seenVersion = '1.10.0'; });
      await act(t, 'tab', '[data-v="journal"]');
      ok(/This is ALIQUOT 1\.\d+\.\d/.test(await t.locator('main').textContent()), 'Journal shows the app version');
      await act(t, 'tab', '[data-v="brew"]');
      ok(await t.locator('.whatsnew').count() === 1 && await t.locator('.chip[data-v="tibt"] .newtag').count() === 1, 'after an update, Brew says what is new and marks the new method');
      const yChip = await t.locator('.chip[data-act="method"][data-v="tibt"]').evaluate((e) => e.getBoundingClientRect().top);
      const yStart = await t.locator('[data-act="start"]').evaluate((e) => e.getBoundingClientRect().top);
      ok(yChip < yStart && yChip < 844, `the method chooser is on the first screen, above Start (${Math.round(yChip)} px)`);
      await t.locator('.whatsnew [data-act="method"]').click(); await t.waitForTimeout(150);
      ok(await t.locator('.whatsnew').count() === 0 && await t.evaluate(() => window.__aliquot.state.brewSetup.recipeId === 'tibt' && /^1\.1[2-9]\./.test(window.__aliquot.state.settings.seenVersion))
        && await t.locator('.chip[data-v="tibt"][aria-checked="true"]').count() === 1, '"Try bloom titration" picks the method and the news is not shown again');
      await t.fill('input[data-key="bean"]', 'Kept bean'); await t.locator('input[data-key="bean"]').blur(); await t.waitForTimeout(100);
      await act(t, 'method', '[data-v="v4.2"]');
      ok(await t.inputValue('input[data-key="bean"]') === 'Kept bean' && /Start V4\.2/.test(await t.locator('[data-act="start"]').textContent()), 'switching method keeps the bean you typed');
      await act(t, 'method', '[data-v="tibt"]'); await t.waitForTimeout(150);
      ok(await t.inputValue('input[data-key="targetYield"]') === '185' && /Start bloom titration/.test(await t.locator('[data-act="start"]').textContent()), 'TIBT selectable; target beverage defaults to 185 g');
      await t.fill('input[data-key="bean"]', 'Titration bean'); await t.locator('input[data-key="bean"]').blur(); await t.waitForTimeout(100);
      await act(t, 'start');
      const dash = (await t.locator('.dash').innerText()).replace(/\s+/g, ' ');
      ok(/Switch closed/.test(dash) && /Pour 45\.0 g/.test(dash) && /In the server 0\.0 g/.test(dash) && await t.locator('.dash > div').count() === 3, `brew status: three numbers, pour, Switch and server (${dash})`);
      const phase = async (id, hold, g) => {
        await act(t, 'pourDone'); await t.clock.runFor((hold + 1) * 1000); await t.waitForTimeout(60);
        await act(t, 'valveOpen'); await t.clock.runFor(20000); await act(t, 'flowStop');
        await t.fill(`#w-${id}`, String(g)); await act(t, 'saveFraction');
      };
      await phase('B', 45, 20);
      await phase('S', 90, 70);
      await act(t, 'pourDone'); await t.clock.runFor(31000); await act(t, 'valveOpen'); await t.clock.runFor(20000); await act(t, 'flowStop');
      ok(await t.inputValue('#w-S') === '' && /Server on the scale now/.test(await t.locator('.weigh').textContent()), 'late wash: the server is weighed cumulatively, starting blank');
      await t.fill('#w-S', '115'); await act(t, 'saveFraction');
      let s = await S();
      ok(s.status === 'mixing' && s.fractions.find((f) => f.id === 'B').collected.valueGrams === 20 && s.fractions.find((f) => f.id === 'S').collected.valueGrams === 115
        && s.stages[2].vesselReading.phaseGrams === 45 && s.stages.every((x) => x.kind === 'closed' && x.events.valveOpenAt && x.events.flowStopAt), 'closed-Switch immersion and drainage for all three phases; main + late wash in one server (70 + 45 = 115 g)');
      ok(s.cups[0].allocations.some((a) => a.fractionId === 'S' && a.grams === 115 && a.direct) && !s.cups[0].allocations.some((a) => a.fractionId === 'B'), 'the bloom is reserved whole; the server is the cup');
      await act(t, 'tab', '[data-v="mix"]');
      ok(/130\.0/.test(await t.locator('.target .val').first().textContent()) && /Keep the server on the scale/.test(await t.locator('main').textContent()), 'initial bypass: 15 g room water first, onto the server');
      await t.fill('#mix-reading', '130'); await act(t, 'record');
      await t.fill('#mix-reading', '160'); await act(t, 'record');
      let o = await status();
      ok(o.currentGrams === 160 && o.additionalBypassGrams === 25, 'after the initial 45 g bypass: 160 g, 25 g still to add');
      const rows = (await t.locator('h4:has-text("Water needed for each bloom return") + table tbody tr').allTextContents()).map((r) => r.replace(/\s+/g, ' '));
      ok(['70.0', '65.0', '60.0', '55.0', '50.0'].every((g, i) => rows[i] && rows[i].includes(`${g} g`)), `validation 1: bloom 0/5/10/15/20 g → total bypass 70/65/60/55/50 g (${rows.join(' | ')})`);
      await act(t, 'bloomAdd', '[data-g="5"]'); await act(t, 'bloomAdd', '[data-g="5"]');
      o = await status();
      ok(o.currentGrams === 170 && o.additionalBypassGrams === 15 && o.bloomReturnedGrams === 10 && o.bloomLeftGrams === 10, 'validation 2: 45 g bypass + 10 g bloom → 170 g, 15 g remaining');
      s = await S();
      ok(s.cups[0].mods.length === 2 && s.cups[0].mods.every((m) => m.kind === 'bloom' && m.fractions[0].grams === 5), 'each bloom addition is recorded on its own');
      // quick tasting at this step
      const qt = t.locator('.titr .card.taste');
      await qt.locator('[data-act="int"][data-attr="sweetness"][data-v="3"]').click(); await qt.locator('[data-act="int"][data-attr="bitterness"][data-v="1"]').click();
      await qt.locator('[data-act="like"][data-v="7"]').click(); await qt.locator('[data-act="saveTaste"]').click(); await t.waitForTimeout(150);
      s = await S(); const tq = s.tastings[s.tastings.length - 1];
      ok(tq.intensity.sweetness === 3 && tq.liking === 7 && tq.stateId === s.cups[0].mods[1].id && tq.round === 58, 'quick tasting: intensity apart from liking, tied to the 10 g step');
      ok(await t.locator('svg.learnchart circle.lp').count() >= 1, 'titration lab plots the tasting (points only)');
      // final water with a temperature split
      await t.locator('.titr summary', { hasText: 'Hot and room water' }).click();
      await t.fill('input[data-field="titr"][data-k="cupT"]', '72'); await t.locator('input[data-field="titr"][data-k="cupT"]').blur(); await t.waitForTimeout(120);
      await t.fill('input[data-field="titr"][data-k="roomT"]', '28'); await t.locator('input[data-field="titr"][data-k="roomT"]').blur(); await t.waitForTimeout(120);
      ok(/Add 15\.0 g water: [\d.]+ hot \+ [\d.]+ room/.test(await t.locator('.finalw').textContent()) && /Mixing estimate/.test(await t.locator('.finalw').textContent()), 'final water split into hot and room for the serving temperature, assumptions stated');
      await act(t, 'finalWater');
      o = await status();
      ok(Math.abs(o.currentGrams - 185) < 0.11 && Math.abs(o.additionalBypassGrams) < 0.11, `final yield ${o.currentGrams} g at the 185 g target`);
      await t.fill('#ow-g', '184.6'); await act(t, 'outWeigh');
      o = await status();
      ok(o.currentGrams === 184.6 && o.currentBasis === 'weighed', 'the weighed final mass is kept as weighed, even 0.4 g short');
      ok(await t.locator('svg.flow').count() === 1 && /B kept apart/.test(await t.locator('svg.flow').textContent()), 'flow diagram: bloom kept apart, server, water, cup');
      await t.screenshot({ path: path.join(SHOTS, '390-50-titration.png'), fullPage: true });
      ok(!/UNDER-DEVELOPED|IDEAL/.test(await t.locator('main').textContent()), 'no judgmental chart words on the cup');
      // edit after brewing: correct the first bloom addition, retarget, add and undo a phase
      await act(t, 'tab', '[data-v="journal"]'); await act(t, 'openEntry'); await act(t, 'editOpen');
      await t.locator('details.edsec > summary', { hasText: 'Cups' }).click();
      const mf = t.locator('input[data-field="ed"][data-path*="mods"][data-path*="fractions"]').first();
      await mf.fill('4'); await mf.blur(); await t.waitForTimeout(150);
      s = await S(); o = await status();
      ok(s.cups[0].mods[0].fractions[0].grams === 4 && o.bloomReturnedGrams === 9, 'a bloom addition corrected after brewing (5 → 4 g)');
      const tg = t.locator('input[data-field="ed"][data-path*="targetGrams"]');
      await tg.fill('195'); await tg.blur(); await t.waitForTimeout(150);
      o = await status();
      ok(o.targetGrams === 195 && Math.abs(o.additionalBypassGrams - 10.4) < 1e-9, 'target changed after brewing: 195 g, 10.4 g short of it');
      await t.locator('details.edsec > summary', { hasText: 'Stages and pours' }).click();
      await act(t, 'phaseOp', '[data-op="add"][data-stage="LW"]');
      s = await S(); ok(s.stages.length === 4, 'a phase added after brewing');
      await act(t, 'savePreset');
      ok(await t.evaluate(() => { const p = window.__aliquot.state.settings.presets[0].setup; return p.stages.length === 4 && p.output.targetGrams === 195 && p.recipeId === 'tibt'; }), 'the experiment saved as a recipe, with its phases and target');
      await act(t, 'revUndo'); await act(t, 'revUndo');
      s = await S(); ok(s.stages.length === 3 && s.stages.map((x) => x.id).join() === 'BL,MN,LW', 'and undone from the history');
      ok(s.revisions.length >= 6, 'every change kept in the history');
      await act(t, 'edClose');
      ok(/Days off roast|Target/.test(await t.locator('main').textContent()) && /As served/.test(await t.locator('main').textContent()), 'journal entry shows the cup as served and its target');
      // controlled comparison: read the server and the bloom, then equal portions diluted to one strength
      await act(t, 'tab', '[data-v="mix"]');
      const r2 = async (sel, v) => { await t.locator(sel).first().click(); await t.waitForSelector('#r2-input'); await t.fill('#r2-input', v); await act(t, 'r2Add'); await act(t, 'r2Save'); };
      await r2('.titr-r2 [data-act="r2Open"][data-id="S"]', '2.30'); await r2('.titr-r2 [data-act="r2Open"][data-id="B"]', '3.00');
      ok(/Strength\s*1\.5\d %/.test(await t.locator('.card.std').innerText()) && /From your readings and weights/.test(await t.locator('.card.std').innerText()), 'with the server and bloom read, the standards card shows the strength worked out from the grams');
      await t.locator('summary', { hasText: 'Plan a controlled comparison' }).click();
      await t.fill('input[data-field="titr"][data-k="matchT"]', '1.40'); await t.locator('input[data-field="titr"][data-k="matchT"]').blur(); await t.waitForTimeout(150);
      await act(t, 'bloomCompare');
      s = await S();
      ok(s.cups.length === 4 && s.cups.slice(1).every((c) => c.code && c.other[0].grams === 40 && c.design.mode === 'bloom-compare') && s.experiment.type === 'bloom-compare', 'controlled comparison: three coded 40 g portions with 0, 2 and 4 g of bloom');
      ok(/40\.0 g portion on the scale/.test(await t.locator('main').textContent()), 'each portion is poured on Mix from its own tared cup');
      // Compete
      await act(t, 'open'); await t.locator('.sheet details.sec summary', { hasText: 'Diagnostics' }).click(); await act(t, 'competeToggle'); await act(t, 'close');
      ok(await t.locator('nav.tabs [data-v="compete"]').count() === 1, 'Compete tab appears when turned on');
      await act(t, 'tab', '[data-v="compete"]');
      ok(/not published online/i.test(await t.locator('main').textContent()), 'PCBL preset says its numbers must come from the rulebook');
      await t.selectOption('select[data-field="cmpPreset"]', 'wbrc-open'); await t.waitForTimeout(120);
      await act(t, 'cmpGo', '[data-v="run"]');
      await t.clock.runFor(305_000); await t.waitForTimeout(300);
      ok(/04:5\d/.test(await t.locator('[data-tick="compete"]').textContent()), 'service clock counts down from 10:00');
      await act(t, 'cmpServe'); await act(t, 'cmpServe'); await t.clock.runFor(330_000); await t.waitForTimeout(300);
      ok((await t.locator('[data-tick="compete"]').textContent()).startsWith('+'), 'overrun shown after time');
      await act(t, 'cmpServe');
      ok(/Time penalty/.test(await t.locator('main').textContent()) && /3[0-9] s over/.test(await t.locator('main').textContent()), 'three cups served: rehearsal stops, overrun and penalty computed');
      await act(t, 'cmpSave');
      ok(await t.evaluate(() => window.__aliquot.state.settings.rehearsals.length) === 1, 'rehearsal saved');
      await t.locator('details.sec summary', { hasText: 'Can I tell them apart?' }).click();
      await t.fill('input[data-field="tri"][data-k="correct"]', '8'); await t.locator('input[data-field="tri"][data-k="correct"]').blur(); await t.waitForTimeout(100);
      await t.fill('input[data-field="tri"][data-k="trials"]', '12'); await t.locator('input[data-field="tri"][data-k="trials"]').blur(); await t.waitForTimeout(100);
      ok(/You can tell these cups apart/.test(await t.locator('main').textContent()), 'triangle test: 8 of 12 is a real difference');
      // 320 px
      await t.setViewportSize({ width: 320, height: 700 });
      const wide = [];
      for (const [label, go] of [['compete', async () => {}], ['mix', async () => { await act(t, 'tab', '[data-v="mix"]'); }],
        ['entry', async () => { await act(t, 'tab', '[data-v="journal"]'); }]]) {
        await go(); await t.waitForTimeout(150);
        const w = await t.evaluate(() => document.documentElement.scrollWidth); if (w > 320) wide.push(`${label} ${w}px`);
      }
      ok(wide.length === 0, `1.11 screens have no horizontal overflow at 320 px ${wide.join(', ')}`);
      ok(await t.evaluate(() => { const b = [...document.querySelectorAll('nav.tabs button')].map((x) => x.getBoundingClientRect().top); return b.length === 5 && b.every((y) => Math.abs(y - b[0]) < 1); }), 'five tabs fit one row at 320 px');
      await t.screenshot({ path: path.join(SHOTS, '320-51-titration-entry.png'), fullPage: true });
      ok(p13.errors.length === 0, 'no console errors in the bloom titration or Compete: ' + p13.errors.join(' | '));
      await p13.ctx.close();
    }

    // ------------------------------------------------ 1.12: one answer per brew, the rest folded away
    {
      const p14 = await newPage(browser, 390, { openMore: false }); const v = p14.page;
      await v.goto(BASE); await v.waitForSelector('.walk'); await act(v, 'walkDone'); await act(v, 'tab', '[data-v="journal"]');
      await v.setInputFiles('#import-file', path.join(__dirname, '..', 'fixtures', 'web-export-sample.json')); await v.waitForSelector('text=Import — dry run'); await act(v, 'importApply'); await v.waitForTimeout(200);
      await act(v, 'tab', '[data-v="brew"]');
      ok(await v.locator('.methods .chip.method').count() === 2 && /Other methods/.test(await v.locator('.methods').textContent()), 'Brew offers the two main methods; the others are one tap away');
      ok(/within standard|outside standard|not checked/.test(await v.locator('.entry.lastbrew').textContent()), 'last brew says whether it was within standard');
      await act(v, 'openEntry');
      const card = v.locator('.card.std').first();
      const txt = (await card.innerText()).replace(/\s+/g, ' ');
      ok(await card.isVisible() && /Within standard|Outside standard|Not checked yet/.test(txt) && /Strength/.test(txt) && /SCA Golden Cup/.test(txt), `journal entry opens with the verdict (${txt.slice(0, 120)})`);
      ok(await v.locator('details.more').count() === 1 && !(await v.locator('details.more').evaluate((d) => d.open)) && !(await v.locator('.card.result').first().isVisible()), 'everything else is in a closed Full record');
      await v.selectOption('select[data-field="standard"]', 'mine'); await v.waitForTimeout(150);
      ok(/Your targets/.test(await v.locator('.card.std').first().innerText()), 'the standard can be switched to your own targets');
      await v.selectOption('select[data-field="standard"]', 'auto'); await v.waitForTimeout(150);
      await v.screenshot({ path: path.join(SHOTS, '390-60-simple-entry.png'), fullPage: true });
      await act(v, 'tab', '[data-v="mix"]');
      ok(await v.locator('main .card.std').count() === 1 && !(await v.locator('main .card.result').first().isVisible()) && await v.locator('main details.more').count() === 1, 'Mix after mixing: the verdict, a Taste button, and More detail');
      await v.screenshot({ path: path.join(SHOTS, '390-61-simple-mix.png'), fullPage: true });
      ok(p14.errors.length === 0, 'no console errors in the simple view: ' + p14.errors.join(' | '));
      await p14.ctx.close();
    }
    console.log(`E2E OK — ${checks} checks passed. Screenshots in test-results/`);
  } catch (e) {
    console.error('E2E FAILED after', checks, 'checks:', e.message);
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
})();
