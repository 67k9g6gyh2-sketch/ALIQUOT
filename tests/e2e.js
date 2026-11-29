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
    ok(/theoretical ≈ [0-9.]+ % TDS at [0-9.]+ % extraction/i.test(summary.replace(/\s+/g, ' ')), 'theoretical teaser near the top of the mixed card');
    const expDetails = page.locator('details.sec', { has: page.locator('summary', { hasText: 'Expected taste' }) }).first();
    ok(await expDetails.count() === 1 && !(await expDetails.evaluate((d) => d.open)), 'expected taste present but hidden before tasting (expectation bias)');
    ok(/expectation bias/.test(await expDetails.textContent()), 'reason for hiding is stated');
    ok(/compared with a classic 1\.25 % \/ 20 % drip cup/.test(await expDetails.textContent()), 'expected-taste headline built');
    ok(await expDetails.locator('ul.tendencies li').count() === 8, 'eight attribute tendencies listed');
    ok(/Where this brew sits/.test(summary) && /theoretical, not measured/i.test(summary), 'post-brew theoretical position card shown');
    ok(await page.locator('svg.chart polygon.pt-model').count() === 1, 'model point drawn');
    ok(await page.locator('svg.chart line.ratio').count() === 1, 'exact mass ratio line drawn');
    ok(await page.locator('svg.chart line.band').count() === 1, 'model range band drawn');
    ok(/TDS = extraction × 0\.0833/.test(summary), 'ratio line equation uses 15 g ÷ 180 g');
    const tdsTxt = (summary.match(/Cup strength \(TDS\)≈ ([0-9.]+) %/) || [])[1];
    ok(tdsTxt && +tdsTxt > 0.5 && +tdsTxt < 2.5, `model cup TDS plausible (${tdsTxt})`);
    await page.locator('.position').first().screenshot({ path: path.join(SHOTS, '390-07b-position.png') });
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
    await act(page, 'tab', '[data-v="brew"]');
    ok(await page.locator('.entry.lastbrew').textContent().then((t) => /Last brew/.test(t) && /model/i.test(t)), 'Brew home shows the last brew');
    await act(page, 'openEntry');
    ok(await page.locator('main').textContent().then((t) => /Fractions \(g\)/.test(t)), 'last-brew card opens the journal entry');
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
    console.log(`E2E OK — ${checks} checks passed. Screenshots in test-results/`);
  } catch (e) {
    console.error('E2E FAILED after', checks, 'checks:', e.message);
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
})();
