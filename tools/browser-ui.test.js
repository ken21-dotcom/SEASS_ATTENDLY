#!/usr/bin/env node
/**
 * Reusable browser checks for the administrator and student flows.
 *
 * Run with: npm run test:browser
 *
 * The suite is self-contained: it seeds temporary fixtures in the configured
 * test database, starts the PHP API and a small static server on free ports,
 * drives Chrome/Chromium through Playwright, then removes the fixtures and
 * stops both servers.
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const net = require('net');
const { spawn, spawnSync } = require('child_process');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..');
const APP_DIR = path.join(ROOT, 'student-attendance-system');
const API_DIR = path.join(ROOT, 'attendly-backend');
const PHP = process.env.PHP_BINARY || 'php';
const FIXTURES = path.join(__dirname, 'browser-fixtures.php');
const PASSWORD = 'BrowserTest!23';
const MATCHING_KEY = '0123456789abcdef0123456789abcdef01234567';
const QR_HMAC_SECRET = 'abcdef0123456789abcdef0123456789abcdef0123';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function runFixtures(action) {
  const result = spawnSync(PHP, [FIXTURES, action], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    throw new Error(
      `browser fixtures ${action} failed: ${(result.stderr || result.stdout || '').trim()}`
    );
  }
  return result.stdout.trim();
}

function startStaticServer(port) {
  const server = http.createServer((request, response) => {
    const requestUrl = new URL(request.url || '/', 'http://127.0.0.1');
    let pathname;
    try {
      pathname = decodeURIComponent(requestUrl.pathname);
    } catch {
      response.writeHead(400);
      response.end('Bad request');
      return;
    }

    if (pathname === '/favicon.ico') {
      response.writeHead(204);
      response.end();
      return;
    }

    let file = path.resolve(APP_DIR, '.' + pathname);
    const relative = path.relative(APP_DIR, file);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      response.writeHead(403);
      response.end('Forbidden');
      return;
    }

    try {
      if (fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    } catch {
      // Fall through to the 404 below.
    }

    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
      response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('Not found');
      return;
    }

    response.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    fs.createReadStream(file).pipe(response);
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

function startApiServer(port) {
  const child = spawn(PHP, ['-S', `127.0.0.1:${port}`, '-t', 'public', 'router.php'], {
    cwd: API_DIR,
    env: {
      ...process.env,
      MATCHING_KEY,
      QR_HMAC_SECRET,
      // ConfigGuard refuses to boot without a SOAP token.
      ATTENDLY_SOAP_TOKEN: 'attendly-synthetic-soap-token-0123456789abcdef',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let log = '';
  const capture = chunk => {
    log += chunk.toString();
    if (log.length > 12000) log = log.slice(-12000);
  };
  child.stdout.on('data', capture);
  child.stderr.on('data', capture);

  return { child, log: () => log };
}

async function waitForHttp(url, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = '';
  while (Date.now() < deadline) {
    try {
      const status = await new Promise((resolve, reject) => {
        const request = http.get(url, response => {
          response.resume();
          resolve(response.statusCode || 0);
        });
        request.once('error', reject);
        request.setTimeout(2000, () => request.destroy(new Error('request timed out')));
      });
      if (status >= 200 && status < 500) return;
      lastError = `HTTP ${status}`;
    } catch (error) {
      lastError = error.message;
    }
    await delay(200);
  }
  throw new Error(`Server did not become ready at ${url}: ${lastError}`);
}

function stopChild(child) {
  return new Promise(resolve => {
    if (!child || child.exitCode !== null) {
      resolve();
      return;
    }

    let settled = false;
    let forceTimer = null;
    let giveUpTimer = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (forceTimer) clearTimeout(forceTimer);
      if (giveUpTimer) clearTimeout(giveUpTimer);
      resolve();
    };

    child.once('exit', finish);
    child.kill();

    forceTimer = setTimeout(() => {
      if (child.exitCode === null && process.platform === 'win32') {
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      }
    }, 1000);
    giveUpTimer = setTimeout(finish, 4000);
  });
}

async function launchBrowser() {
  try {
    return await chromium.launch({ headless: true });
  } catch (bundledError) {
    try {
      return await chromium.launch({ channel: 'chrome', headless: true });
    } catch (chromeError) {
      throw new Error(
        'No Chromium browser available. Run `npx playwright install chromium` or install Chrome.\n' +
        `Bundled: ${bundledError.message}\nChrome: ${chromeError.message}`
      );
    }
  }
}

function makeReporter() {
  const results = [];
  return {
    check(name, passed, detail = '') {
      results.push({ name, passed, detail });
      const suffix = passed ? '' : detail ? ` -> ${detail}` : '';
      console.log(`  ${passed ? 'ok  ' : 'FAIL'}  ${name}${suffix}`);
    },
    failures() {
      return results.filter(result => !result.passed);
    },
    count() {
      return results.length;
    },
  };
}

async function main() {
  const reporter = makeReporter();
  const pageErrors = [];
  const failedResponses = [];
  // Requests the kiosk section fails on purpose, so the global "no failed
  // requests" check still means something.
  const expectedResponses = new Set();
  let staticServer = null;
  let api = null;
  let browser = null;
  let base = '';
  let apiBase = '';

  async function login(page, email) {
    await page.goto(`${base}/pages/login.html`, { waitUntil: 'domcontentloaded' });
    await page.fill('#login-email-field', email);
    await page.fill('#login-password-field', PASSWORD);
    await page.click('#loginForm button[type="submit"]');
    await page.waitForURL(/dashboard\.html/, { timeout: 30000 });
  }

  async function newPage(context) {
    const page = await context.newPage();
    page.on('pageerror', error => pageErrors.push(error.message));
    page.on('response', response => {
      const url = response.url();
      if (response.status() >= 400 && (url.startsWith(base) || url.startsWith(apiBase))) {
        failedResponses.push(`${response.status()} ${url}`);
      }
    });
    page.on('requestfailed', request => {
      const url = request.url();
      const errorText = request.failure()?.errorText || 'request failed';
      // A request cancelled because the page navigated away is not a failure.
      // The pages refresh collections in the background (announcements,
      // sanctions) and this suite moves on before those answers arrive, which
      // made this check fail at random depending on machine load.
      if (errorText === 'net::ERR_ABORTED') return;
      if (url.startsWith(base) || url.startsWith(apiBase)) {
        failedResponses.push(`${errorText} ${url}`);
      }
    });
    await context.addInitScript(url => {
      window.ATTENDLY_API_BASE_URL = url;
    }, apiBase);
    return page;
  }

  try {
    runFixtures('cleanup');
    runFixtures('seed');

    const [staticPort, apiPort] = await Promise.all([freePort(), freePort()]);
    base = `http://127.0.0.1:${staticPort}`;
    apiBase = `http://127.0.0.1:${apiPort}/api`;

    staticServer = await startStaticServer(staticPort);
    api = startApiServer(apiPort);
    try {
      await waitForHttp(`${apiBase}/health`);
    } catch (error) {
      throw new Error(`${error.message}\nPHP server output:\n${api.log()}`);
    }

    browser = await launchBrowser();

    // ── Administrator ────────────────────────────────────────────────
    const adminContext = await browser.newContext();
    const admin = await newPage(adminContext);
    await login(admin, 'browser.admin@example.test');
    reporter.check('admin login lands on dashboard', /admin-dashboard\.html/.test(admin.url()), admin.url());

    const sanctionSummary = await admin.evaluate(async () => {
      const rows = await api.listSanctions();
      return {
        flagged: rows.filter(row => row.forSanction === true).length,
        fixtureFlagged: rows.some(row => row.studentName === 'Browser Student' && row.forSanction === true),
      };
    });
    await admin.waitForFunction(
      count => document.getElementById('statFlaggedStudents')?.textContent.trim() === String(count),
      sanctionSummary.flagged,
      { timeout: 20000 }
    );
    reporter.check(
      'admin Flagged Students uses the server sanction result',
      (await admin.locator('#statFlaggedStudents').innerText()).trim() === String(sanctionSummary.flagged)
    );
    reporter.check('seeded student is flagged for sanction', sanctionSummary.fixtureFlagged);

    await admin.goto(`${base}/pages/administrator/admin-manage-events.html`, { waitUntil: 'domcontentloaded' });
    await admin.waitForFunction(
      () => document.querySelectorAll('#eventTableBody tr').length > 0,
      null,
      { timeout: 20000 }
    );
    const fourPointRow = admin.locator('#eventTableBody tr', { hasText: 'Browser Four Point Event' });
    reporter.check('admin event row is visible', (await fourPointRow.count()) === 1);
    await fourPointRow.locator('button', { hasText: 'Delete' }).first().click();
    await admin.waitForSelector('.ds-modal', { timeout: 5000 });
    const deleteText = await admin.locator('.ds-modal').innerText();
    reporter.check(
      'delete dialog names attendance and correction records',
      deleteText.includes('attendance or correction records'),
      deleteText.replace(/\n/g, ' | ')
    );
    await admin.locator('.ds-modal .ds-btn--secondary').click();
    await adminContext.close();

    // ── Student ──────────────────────────────────────────────────────
    const studentContext = await browser.newContext();
    const student = await newPage(studentContext);
    await login(student, 'browser.student@example.test');
    reporter.check('student login lands on dashboard', /student-dashboard\.html/.test(student.url()), student.url());

    await student.waitForFunction(
      () => document.body.innerText.includes('Browser Optional Event'),
      null,
      { timeout: 20000 }
    );
    const optionalItem = student.locator('.dashboard-event-item', { hasText: 'Browser Optional Event' }).first();
    const optionalText = await optionalItem.innerText();
    reporter.check(
      'dashboard labels an optional no-show Unrecorded',
      optionalText.includes('Unrecorded'),
      optionalText.replace(/\n/g, ' | ')
    );
    reporter.check('dashboard does not label an optional no-show Absent', !optionalText.includes('Absent'));

    await student.goto(`${base}/pages/student/student-attendance.html`, { waitUntil: 'domcontentloaded' });
    await student.waitForFunction(
      () => {
        const table = document.getElementById('attendanceTableBody');
        return table && table.querySelectorAll('tr').length === 5 && !table.innerText.includes('Loading attendance');
      },
      null,
      { timeout: 20000 }
    );
    const historyText = await student.locator('#attendanceTableBody').innerText();
    reporter.check('history has five rows', (await student.locator('#attendanceTableBody tr').count()) === 5);
    reporter.check(
      'four_point event appears once after merging scans',
      (historyText.match(/Browser Four Point Event/g) || []).length === 1,
      historyText.replace(/\n/g, ' | ')
    );
    reporter.check(
      'history includes all four mandatory absences',
      ['Browser Absence One', 'Browser Absence Two', 'Browser Absence Three', 'Browser Absence Four']
        .every(name => historyText.includes(name))
    );
    reporter.check('history omits the optional no-show', !historyText.includes('Browser Optional Event'));
    reporter.check('history omits the other-department event', !historyText.includes('Browser Other Department Event'));

    await student.waitForFunction(
      () => document.querySelectorAll('#attendanceCorrectionBody [data-withdraw-id]').length === 1,
      null,
      { timeout: 10000 }
    );
    reporter.check('correction list has one row', (await student.locator('#attendanceCorrectionBody tr').count()) === 1);
    await student.locator('#attendanceCorrectionBody [data-withdraw-id]').click();
    await student.waitForSelector('.ds-modal', { timeout: 5000 });
    const withdrawText = await student.locator('.ds-modal').innerText();
    reporter.check(
      'withdraw opens a confirmation dialog',
      withdrawText.includes('Withdraw this correction request?'),
      withdrawText.replace(/\n/g, ' | ')
    );
    await student.locator('.ds-modal .ds-btn--secondary').click();
    reporter.check(
      'cancel leaves the correction request pending',
      (await student.locator('#attendanceCorrectionBody').innerText()).includes('Pending')
    );

    await student.goto(`${base}/pages/student/student-sanctions.html`, { waitUntil: 'domcontentloaded' });
    await student.waitForFunction(
      () => document.getElementById('sanctionStatusBody')?.innerText.includes('total absences'),
      null,
      { timeout: 20000 }
    );
    const sanctionText = await student.locator('#sanctionStatusBody').innerText();
    reporter.check(
      'sanctions count only mandatory absences (optional no-show excluded)',
      sanctionText.includes('4 total absences') && !sanctionText.includes('5 total absences'),
      sanctionText.replace(/\n/g, ' | ')
    );
    reporter.check('student is flagged from the four mandatory absences', sanctionText.includes('Flagged for Sanction'));
    await studentContext.close();

    // ── Kiosk ────────────────────────────────────────────────────
    const kioskContext = await browser.newContext();
    // Stand-in for the DigitalPersona Web SDK. The kiosk page loads the real
    // vendor bundles and cannot scan without them, and no sensor exists in CI,
    // so the three bundles are served as a fake that records the handlers the
    // kiosk registers and lets the test deliver one sample.
    await kioskContext.route('**/vendor/@digitalpersona/**', async route => {
      const url = route.request().url();
      if (!url.endsWith('.js')) {
        await route.continue();
        return;
      }
      const body = url.includes('websdk')
        ? 'window.WebSdk = { WebChannelOptions: function WebChannelOptions() {} };'
        : url.includes('/devices/')
          ? `
            window.__kioskAcquisitionStarted = false;
            window.__kioskHandlers = {};
            window.__kioskDeliverSample = function () {
              var sample = { samples: [{ Data: 'RklOR0VSUFJJTlQ=' }] };
              (window.__kioskHandlers.SamplesAcquired || []).forEach(function (fn) { fn(sample); });
            };
            window.dp = { devices: {
              SampleFormat: { Intermediate: 1, PngImage: 2 },
              FingerprintReader: function FingerprintReader() {
                this.on = function (name, fn) {
                  window.__kioskHandlers[name] = window.__kioskHandlers[name] || [];
                  window.__kioskHandlers[name].push(fn);
                };
                this.enumerateDevices = function () { return Promise.resolve([{ id: 'browser-test-reader' }]); };
                this.startAcquisition = function () {
                  window.__kioskAcquisitionStarted = true;
                  setTimeout(function () {
                    (window.__kioskHandlers.AcquisitionStarted || []).forEach(function (fn) { fn({}); });
                  }, 0);
                  return Promise.resolve();
                };
                this.stopAcquisition = function () { return Promise.resolve(); };
              }
            } };
          `
          : '/* no-op stub */';
      await route.fulfill({ status: 200, contentType: 'application/javascript', body });
    });

    const checkInUrl = `${apiBase}/attendance/fingerprint`;
    let checkInPayload = null;
    await kioskContext.route('**/api/attendance/fingerprint', async route => {
      checkInPayload = route.request().postDataJSON();
      expectedResponses.add(checkInUrl);
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({
          error: {
            code: 'matching_service_unavailable',
            message: 'Connection refused by the fingerprint matching service.',
          },
        }),
      });
    });

    const kiosk = await newPage(kioskContext);
    await kiosk.goto(`${base}/pages/kiosk.html`, { waitUntil: 'domcontentloaded' });
    await kiosk.waitForFunction(
      () => document.getElementById('kioskLock') !== null,
      null,
      { timeout: 20000 }
    );
    reporter.check(
      'kiosk starts locked',
      (await kiosk.textContent('#kioskStationState')) === 'Station locked',
      await kiosk.textContent('#kioskStationState')
    );

    await kiosk.fill('#kioskLockEmail', 'browser.admin@example.test');
    await kiosk.fill('#kioskLockPassword', PASSWORD);
    await kiosk.click('#kioskLockSubmit');
    await kiosk.waitForFunction(
      () => (document.getElementById('kioskOperatorName') || {}).textContent === 'Browser Admin',
      null,
      { timeout: 20000 }
    );
    reporter.check(
      'kiosk unlocks for an officer',
      (await kiosk.textContent('#kioskStationState')) === 'Scanner ready'
    );

    // Only the live fixture event is inside its check-in window. The list is
    // filled from the API after the station unlocks, so wait for it.
    await kiosk.waitForFunction(
      () => Array.from(document.querySelectorAll('#kioskEvent option'))
        .some(item => /Browser Live Event/.test(item.textContent)),
      null,
      { timeout: 20000 }
    ).catch(() => {});
    const liveEventValue = await kiosk.evaluate(() => {
      const option = Array.from(document.querySelectorAll('#kioskEvent option'))
        .find(item => /Browser Live Event/.test(item.textContent));
      return option ? option.value : null;
    });
    reporter.check('live fixture event is offered', liveEventValue !== null);

    await kiosk.selectOption('#kioskEvent', liveEventValue);
    await kiosk.fill('#kioskStudentId', '90077');
    const scanEnabled = await kiosk.evaluate(() => {
      const button = document.getElementById('kioskScanBtn');
      return Boolean(button) && button.disabled === false;
    });
    reporter.check('scanning is enabled for a live event', scanEnabled);

    // A live event plus a valid ID opens the reader on its own; the Scan
    // button is only the manual retry, and once the session runs it sits under
    // the scanner panel. Fall back to it when auto-start does not happen.
    let sessionStarted = await kiosk
      .waitForFunction(() => window.__kioskAcquisitionStarted === true, null, { timeout: 8000 })
      .then(() => true)
      .catch(() => false);
    if (!sessionStarted) {
      await kiosk.click('#kioskScanBtn');
      sessionStarted = await kiosk
        .waitForFunction(() => window.__kioskAcquisitionStarted === true, null, { timeout: 20000 })
        .then(() => true)
        .catch(() => false);
    }
    reporter.check('scanner session starts for a live event', sessionStarted);

    // One finger placement: the kiosk posts the sample and renders the result.
    await kiosk.evaluate(() => window.__kioskDeliverSample());
    await kiosk.waitForSelector('#resultOverlay:not([hidden])', { timeout: 20000 });

    const overlayTitle = (await kiosk.textContent('#resultTitle')).trim();
    const overlayMessage = (await kiosk.textContent('#resultMessage')).trim();
    reporter.check('kiosk check-in reports the matching service offline', overlayTitle === 'Matching service offline', overlayTitle);
    reporter.check(
      'offline overlay explains what to do',
      /matching service is not running/i.test(overlayMessage),
      overlayMessage
    );
    reporter.check(
      'scan posted the selected event and student',
      Boolean(checkInPayload) && checkInPayload.eventId != null && checkInPayload.studentIdNumber === '90077',
      JSON.stringify(checkInPayload)
    );
    reporter.check(
      'scan posted the captured fingerprint image',
      Boolean(checkInPayload) && typeof checkInPayload.image === 'string' && checkInPayload.image.length > 0
    );
    await kioskContext.close();

    reporter.check('no JavaScript page errors', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
    const unexpectedResponses = failedResponses.filter(entry => !expectedResponses.has(entry.split(' ').pop()));
    reporter.check('no unexpected app or API request failures', unexpectedResponses.length === 0, unexpectedResponses.slice(0, 3).join(' | '));
  } finally {
    if (browser) await browser.close().catch(() => {});
    await stopChild(api?.child);
    if (staticServer) {
      await new Promise(resolve => staticServer.close(resolve));
    }
    try {
      runFixtures('cleanup');
    } catch (error) {
      console.error(`Fixture cleanup failed: ${error.message}`);
      process.exitCode = 1;
    }
  }

  const failures = reporter.failures();
  console.log(`\n${reporter.count() - failures.length} browser assertions passed, ${failures.length} FAILED.`);
  if (failures.length) {
    process.exitCode = 1;
    return;
  }
  console.log('All browser UI assertions passed.');
}

main().catch(error => {
  console.error(`\nBrowser test error: ${error.message}`);
  process.exitCode = 1;
});
