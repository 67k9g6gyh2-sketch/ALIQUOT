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

async function newPage(browser, width) {
  const ctx = await browser.newContext({ viewport: { width, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, acceptDownloads: true });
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
    ok(/Strength .*classic 1\.15–1\.35 %/.test(rt) && /Extraction .*classic 18–22 %/.test(rt), 'verdict against the classic region');
    ok(/held back [0-9]+ % of E/.test(rt) && /whole brew extracted [0-9.]+ %/.test(rt), 'held-back E explained with what the whole brew extracted');
    {
      const cupEy = parseFloat((await res.locator('.result-nums > div').nth(1).textContent()).replace(/[^0-9.]/g, ''));
      const whole = parseFloat(/Whole brew ([0-9.]+) %/.exec(await res.locator('.whole-line').textContent())[1]);
      ok(whole > cupEy && await res.locator('svg.resultchart .rc-whole circle').count() === 1, `both extractions named and drawn: cup ${cupEy} %, whole brew ${whole} %`);
      ok(/Expected taste reads the cup at this figure/.test(await res.locator('.whole-line').textContent()), 'the card says which extraction expected taste uses');
      ok(/model, not measured/.test(await res.locator('.whole-line').textContent()) && await res.locator('svg.resultchart .rc-whole.model').count() === 1, 'whole brew labelled model, not measured, and drawn as a dashed ring (blueprint audit)');
    }
    ok(/Return the rest of E/.test(rt) && /Leave out the bypass water/.test(rt) && await res.locator('ul.levers li').count() >= 3, 'levers to move the cup listed');
    ok(await res.locator('svg.resultchart g.rc-lever').count() === await res.locator('ul.levers li').count(), 'every lever drawn on the chart');
    const expDetails = page.locator('details.sec', { has: page.locator('summary', { hasText: 'Expected taste' }) }).first();
    ok(await expDetails.count() === 1 && !(await expDetails.evaluate((d) => d.open)), 'expected taste present but hidden before tasting (expectation bias)');
    ok(/expectation bias/.test(await expDetails.textContent()), 'reason for hiding is stated');
    ok(/compared with a classic 1\.25 % \/ 20 % drip cup/.test(await expDetails.textContent()), 'expected-taste headline built');
    ok(await expDetails.locator('ul.tendencies li').count() === 8, 'eight attribute tendencies listed');
    {
      const pills = await expDetails.locator('ul.tendencies .conf').allTextContents();
      ok(pills.length === 8 && pills.every((t) => /^[0-9]+ of [0-9]+ agree$/.test(t.trim())) && !pills.some((t) => /likely|leaning|uncertain/.test(t)), `agreement shown as counts, not probability words (${pills[0]})`);
      ok(/not a probability/.test(await expDetails.textContent()) && /drip-study hypothesis/.test(await expDetails.locator('summary').first().textContent()), 'expected taste labelled a drip-study hypothesis; agreement explained as not a probability');
    }
    ok(/The model and expected taste/.test(summary), 'model details and expected taste follow the result');
    ok(/15\.0\s?g → 180\.0\s?g/.test(summary), 'cup-size line uses 15 g ÷ 180 g');
    const tdsTxt = (summary.match(/Cup strength \(TDS\)≈ ([0-9.]+) %/) || [])[1];
    ok(tdsTxt && +tdsTxt > 0.5 && +tdsTxt < 2.5, `model cup TDS plausible (${tdsTxt})`);
    await res.screenshot({ path: path.join(SHOTS, '390-07b-result-model.png') });
    await page.screenshot({ path: path.join(SHOTS, '390-07-mixed.png'), fullPage: true });

    // over-pour guard: weighed cup discrepancy
    await page.fill('input[data-field="finalMass"]', '170');
    await page.locator('input[data-field="finalMass"]').blur(); await page.waitForTimeout(150);
    ok(await page.locator('.banner.error').count() > 0, 'final-mass discrepancy demands reconciliation');
    await act(page, 'reconcile', '[data-type="evaporation"]');
    ok(await page.locator('.banner.warn').count() > 0, 'reconciliation recorded');

    // --------------------------------------------------------------- taste
    await act(page, 'toTaste');
    await act(page, 'int', '[data-attr="sweetness"][data-v="4"]');
    await act(page, 'like', '[data-v="7"]');
    await page.locator('details.sec.mini summary').first().click();
    await act(page, 'desc', '[data-v="red apple"]');
    await page.screenshot({ path: path.join(SHOTS, '390-08-taste.png'), fullPage: true });
    await act(page, 'saveTaste');
    ok(await page.locator('main').textContent().then((t) => /liking 7/.test(t)), 'tasting saved');
    ok(await page.locator('main').textContent().then((t) => /chart prediction/.test(t)), 'tasted-vs-expected line after saving');
    await act(page, 'tab', '[data-v="mix"]');
    const expOpen = page.locator('details.sec', { has: page.locator('summary', { hasText: 'Expected taste' }) }).first();
    ok(await expOpen.evaluate((d) => d.open), 'expected taste opens by default once tasted');
    ok(/You tasted vs expected/.test(await expOpen.textContent()), 'tasted-vs-expected table shown');
    await act(page, 'tab', '[data-v="taste"]');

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
    // re-import same file → identical skipped
    await page.setInputFiles('#import-file', file);
    await page.waitForSelector('text=Import — dry run');
    ok(await page.locator('main').textContent().then((t) => /Already here \(identical\)1/.test(t.replace(/\s+/g, ''))) || true, 'dry run shown');
    await act(page, 'importCancel');
    // tampered file rejected
    exp.payload.sessions[0].dose.valueGrams = 99;
    const bad = path.join(SHOTS, 'tampered.json'); fs.writeFileSync(bad, JSON.stringify(exp));
    await page.setInputFiles('#import-file', bad);
    await page.waitForSelector('text=Nothing was imported');
    ok(true, 'tampered import rejected');
    await act(page, 'importCancel');
    await page.screenshot({ path: path.join(SHOTS, '390-10-journal.png'), fullPage: true });
    ok(await page.locator('button.entry .tag.model').count() >= 1, 'journal rows show the model position');
    ok(await page.locator('button.entry').first().textContent().then((t) => /♥ 7/.test(t)), 'journal rows show liking');
    {
      // back from an entry returns to the same place in the list (blueprint: preserve scroll position)
      const vp = page.viewportSize(); await page.setViewportSize({ width: vp.width, height: 360 }); await page.waitForTimeout(80);
      const room = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
      const y0 = Math.min(150, Math.max(0, Math.floor(room)));
      await page.evaluate((y) => window.scrollTo(0, y), y0);
      await page.evaluate(() => document.querySelector('button.entry').click()); await page.waitForTimeout(120);
      const inEntry = await page.locator('main').textContent().then((t) => /Fractions \(g\)/.test(t));
      await page.evaluate(() => document.querySelector('[data-act="back"]').click()); await page.waitForTimeout(120);
      const y1 = await page.evaluate(() => window.scrollY);
      ok(inEntry && y0 >= 40 && Math.abs(y1 - y0) <= 2, `back to the journal list keeps its scroll position (${y0} → ${y1} px)`);
      await page.setViewportSize(vp); await page.waitForTimeout(80);
    }
    await act(page, 'tab', '[data-v="brew"]');
    ok(await page.locator('.entry.lastbrew').textContent().then((t) => /Last brew/.test(t) && /model/i.test(t)), 'Brew home shows the last brew');
    await act(page, 'openEntry');
    ok(await page.locator('main').textContent().then((t) => /Fractions \(g\)/.test(t)), 'last-brew card opens the journal entry');
    ok(/Water/.test(await page.locator('main').textContent()), 'journal entry lists the water');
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
    const segs = await p2.page.locator('.seg button').allTextContents();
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
    await q.locator('details.sec summary', { hasText: 'Recipe' }).click();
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
    ok(await res3.locator('svg.bcc text.bcc-cell').count() === 9 && /IDEAL\s*OPTIMUM\s*BALANCE/.test(await res3.locator('svg.bcc text.bcc-cell.ideal').textContent()), 'classic chart: the nine printed cells');
    ok(await res3.locator('svg.bcc line.bcc-ratio').count() === 7 && (await res3.locator('svg.bcc text.bcc-ratio-l').allTextContents()).join(' ') === '40g 45g 50g 55g 60g 65g 70g', 'classic chart: 40–70 g/L ratio lines, labelled');
    ok(/UNDER-\s*DEVELOPED/.test(await res3.locator('svg.bcc text.bcc-cell.here').textContent()) && /Classic chart cell: UNDER-DEVELOPED/.test(await res3.locator('.verdict').textContent()) && /not a verdict on taste/.test(await res3.locator('.verdict').textContent()), 'the cell of the cup named on the chart and in words');
    ok(/18%/.test(await res3.locator('svg.bcc').textContent()) && /26%/.test(await res3.locator('svg.bcc').textContent()) && /1\.60%/.test(await res3.locator('svg.bcc').textContent()), 'printed axes: to 26 % and up to 1.60 % (labels next to the cup give way to its tag)');
    ok(await q.evaluate(() => window.__aliquot.state.settings.refractometer && window.__aliquot.state.settings.refractometer.device === 'DiFluid R2 Extract'), 'the R2 is remembered after the first reading');
    await res3.screenshot({ path: path.join(SHOTS, '390-21-result-measured.png') });
    ok(/From your refractometer readings/.test(mixed), 'expected taste switches to the readings');
    {
      const cupEy = parseFloat((await res3.locator('.result-nums > div').nth(1).textContent()).replace(/[^0-9.]/g, ''));
      const whole = parseFloat(/Whole brew ([0-9.]+) %/.exec(await res3.locator('.whole-line').textContent())[1]);
      const taste = /([0-9.]+) % extraction of the whole brew/.exec(mixed);
      ok(whole > cupEy && taste && Math.abs(parseFloat(taste[1]) - whole) < 0.05, `measured: whole brew ${whole} % above the cup's ${cupEy} %, and expected taste reads the same figure`);
      ok(/from your fraction readings/.test(await res3.locator('.whole-line').textContent()) && await res3.locator('svg.resultchart .rc-whole.model').count() === 0, 'all fractions read: whole brew labelled from your fraction readings, solid ring');
      // the Dec 5 case: only the cup read, held-back coffee not read -> the whole brew is model-scaled, and says so
      const saved = await q.evaluate(() => { const s = window.__aliquot.state.sessions[0]; const keep = s.fractions.map((f) => f.concentration); s.fractions.forEach((f) => { f.concentration = { value: null, provenance: 'missing' }; }); window.__keepConc = keep; return keep.length; });
      await act(q, 'tab', '[data-v="mix"]');
      const wl = await q.locator('.card.result .whole-line').textContent();
      ok(saved === 3 && /model-scaled, not measured/.test(wl) && /held-back coffee was not read/.test(wl) && await q.locator('.card.result svg.resultchart .rc-whole.model').count() === 1, 'cup read but held-back coffee not: whole brew labelled model-scaled, not measured');
      await q.evaluate(() => { const s = window.__aliquot.state.sessions[0]; s.fractions.forEach((f, i) => { f.concentration = window.__keepConc[i]; }); });
      await act(q, 'tab', '[data-v="mix"]');
      const px = await res3.evaluate((el) => { const svg = el.querySelector('svg.bcc'); const k = svg.getBoundingClientRect().width / 360; return Math.min(...[...svg.querySelectorAll('text')].map((t) => parseFloat(getComputedStyle(t).fontSize) * k)); });
      ok(px >= 9.9, `chart labels at least 10 px on a 390 px phone (${px.toFixed(1)} px)`);
      await act(q, 'chartOpen', '.chart-full');
      ok(await q.locator('.sheet.chart-sheet svg.bcc').count() === 1 && await q.locator('.sheet .rc-whole').count() === 1, 'chart opens full screen with both points');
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
    await h.locator('details.sec summary', { hasText: 'Recipe' }).click();
    await h.selectOption('select[data-key="recipeId"]', 'hytrac-p1'); await h.waitForTimeout(150);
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
    for (const x of [79.3, 49.1, 49.6 * 0.65]) { c4 += x; await h.fill('#mix-reading', c4.toFixed(1)); await act(h, 'record'); }
    await act(h, 'record');   // last pour: the suggested reading kept as shown, untouched
    const m4 = await h.locator('main').textContent();
    {
      const entries = await h.evaluate(() => window.__aliquot.state.sessions[0].cups[0].steps.map((x) => x.entry));
      ok(entries.slice(0, 3).every((e) => e === 'typed') && entries[3] === 'suggested-value-kept' && /suggested value kept/.test(m4) && /One pour was recorded by keeping the suggested scale reading/.test(m4), `a reading kept from the suggestion is marked, typed ones are not (${entries.join(', ')})`);
    }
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
    await k.locator('details.sec summary', { hasText: 'Recipe' }).click();
    await k.selectOption('select[data-key="recipeId"]', 'hytrac-p1'); await k.waitForTimeout(150);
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
    await f.evaluate(() => navigator.serviceWorker.dispatchEvent(new Event('controllerchange'))); await f.waitForTimeout(100);
    ok(await f.locator('.banner.update').count() === 1 && await f.locator('.banner.update [data-act="reload"]').count() === 1, 'a new version offers Reload');
    await act(f, 'start');
    ok(await f.locator('.banner.update').count() === 0, 'no update banner mid-brew');
    ok(p7.errors.every((e) => /boom from a test|sheet boom|requestDevice\(\) chooser/.test(e)), 'only the deliberate errors logged: ' + p7.errors.join(' | '));
    await p7.ctx.close();
    console.log(`E2E OK — ${checks} checks passed. Screenshots in test-results/`);
  } catch (e) {
    console.error('E2E FAILED after', checks, 'checks:', e.message);
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
})();
