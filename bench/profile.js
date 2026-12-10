import { chromium } from 'playwright-core';
import { covered, locations, resources, shiftScore } from './timing.js';

function observeDocument() {
  performance.setResourceTimingBufferSize(600);
  window.shifts = [];
  new PerformanceObserver(list => {
    for (const entry of list.getEntries()) {
      window.shifts.push({ time: entry.startTime, value: entry.value, recent: entry.hadRecentInput });
    }
  }).observe({ type: 'layout-shift', buffered: true });
}

export function browser() {
  return chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_PATH ?? chromium.executablePath(),
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-background-networking'],
  });
}

async function shape(context, page, narrow) {
  const session = await context.newCDPSession(page);
  await session.send('Network.enable');
  await session.send('Network.setCacheDisabled', { cacheDisabled: true });
  await session.send('Performance.enable');
  if (narrow) {
    await session.send('Network.emulateNetworkConditions', {
      offline: false, latency: 52, downloadThroughput: 610000, uploadThroughput: 230000,
    });
    await session.send('Emulation.setCPUThrottlingRate', { rate: 3 });
  }
  return session;
}

function runtime(metrics) {
  const keep = ['TaskDuration', 'ScriptDuration', 'LayoutDuration', 'JSHeapUsedSize'];
  return Object.fromEntries(metrics.filter(item => keep.includes(item.name)).map(item => [item.name, item.value]));
}

export async function profile(chrome, origin, scenario, narrow = false) {
  const context = await chrome.newContext(narrow ?
    { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, acceptDownloads: true } :
    { viewport: { width: 1360, height: 900 }, acceptDownloads: true });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(observeDocument);
    const cdp = await shape(context, page, narrow);
    await page.coverage.startJSCoverage();
    const marks = [];
    const phase = async (area, name = area) => {
      await page.locator('[data-work="' + area + '"]').waitFor();
      marks.push({ name, time: await page.evaluate(() => performance.now()) });
    };
    let actual;
    try {
      actual = await scenario(page, origin, phase);
    } catch (error) {
      throw new Error(page.url() + '\n' + await page.locator('main').innerText().catch(() => '') + '\n' +
        errors.join('\n'), { cause: error });
    }
    const inspected = await page.evaluate(() => ({
      entries: performance.getEntriesByType('resource').map(entry => entry.toJSON()),
      marks: performance.getEntriesByType('mark').map(row => [row.name, row.startTime]),
      shifts: window.shifts,
      overflow: document.documentElement.scrollWidth > window.innerWidth,
    }));
    const js = await page.coverage.stopJSCoverage();
    const phases = marks.map(({ name, time }, index) => {
      const previous = marks[index - 1]?.time ?? 0;
      return { name, elapsed: Math.round(time - previous), ...resources(inspected.entries, previous, time) };
    });
    const summary = await cdp.send('Performance.getMetrics');
    return { chromium: chrome.version(), narrow, actual, errors, phases, scripts: locations(phases),
      marks: inspected.marks, overflow: inspected.overflow, cls: shiftScore(inspected.shifts),
      coverage: covered(js, origin), runtime: runtime(summary.metrics) };
  } finally {
    await context.close();
  }
}
