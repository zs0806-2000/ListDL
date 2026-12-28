// End-to-end check of the extension against test/mock-server.js.
// Usage: node test/e2e.js   (needs playwright-core and a Chromium build)
const { chromium } = require(process.env.PW_CORE || 'playwright-core');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 8080;
const ROOT = path.resolve(__dirname, '..');
const CHROME = process.env.CHROME || '/opt/pw-browsers/chromium/chrome-linux64/chrome';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function prepareExtension() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'listdl-ext-'));
  fs.cpSync(path.join(ROOT, 'extension'), dir, { recursive: true });
  return dir;
}

(async () => {
  // Self-signed certificate for the mock https server.
  const tls = fs.mkdtempSync(path.join(os.tmpdir(), 'listdl-tls-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${tls}/key.pem`,
    '-out', `${tls}/cert.pem`, '-days', '2', '-subj', '/CN=www.scribd.com'], { stdio: 'ignore' });
  const server = spawn(process.execPath, [path.join(__dirname, 'mock-server.js')], {
    env: { ...process.env, PORT, PAGE_DELAY_MS: 2000, TLS_KEY: `${tls}/key.pem`, TLS_CERT: `${tls}/cert.pem` },
  });
  await sleep(500);
  const ext = prepareExtension();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'listdl-profile-'));
  const downloadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'listdl-downloads-'));
  fs.mkdirSync(path.join(profile, 'Default'));
  fs.writeFileSync(path.join(profile, 'Default', 'Preferences'), JSON.stringify({
    download: { default_directory: downloadDir, prompt_for_download: false },
  }));
  // Launch Chrome ourselves and attach over CDP: Playwright's own launcher
  // takes over downloads, which would hide the extension's file naming.
  const chrome = spawn(CHROME, [
    '--headless=new', `--user-data-dir=${profile}`, '--remote-debugging-port=9333',
    `--disable-extensions-except=${ext}`, `--load-extension=${ext}`,
    '--host-resolver-rules=MAP www.scribd.com 127.0.0.1', '--no-proxy-server',
    '--no-first-run', '--no-sandbox',
    '--disable-features=DisableLoadExtensionCommandLineSwitch', // newer Chromium ignores --load-extension otherwise
    '--ignore-certificate-errors', // the mock server's certificate is self-signed
    'about:blank',
  ], { stdio: 'ignore' });
  await sleep(2500);
  let browser = null;
  let failures = 0;
  const check = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'} ${msg}`); if (!cond) failures++; };
  try {
    browser = await chromium.connectOverCDP('http://127.0.0.1:9333');
    const ctx = browser.contexts()[0];
    // Hand download handling back to Chrome (and so to the extension).
    const cdp = await browser.newBrowserCDPSession();
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'default' });
    // Find ListDL's own background worker (Chrome runs built-in ones too).
    let extId = null;
    for (let tries = 0; !extId && tries < 20; tries++) {
      for (const w of ctx.serviceWorkers()) {
        const name = await w.evaluate(() => chrome.runtime.getManifest().name).catch(() => null);
        if (name === 'ListDL') extId = new URL(w.url()).host;
      }
      if (!extId) await sleep(500);
    }
    if (!extId) throw new Error('ListDL did not load');

    // Speed settings for the test, saved where the manager reads them.
    const setup = await ctx.newPage();
    await setup.goto(`chrome-extension://${extId}/manager.html`);
    await setup.evaluate((parallel) => chrome.storage.local.set({ settings: { parallel, gap: 2 } }), Number(process.env.PARALLEL || 3));
    await setup.close();

    // The user's flow: open the list, click the button ListDL adds to the page.
    const list = await ctx.newPage();
    await list.goto(`https://www.scribd.com:${PORT}/list`);
    await list.waitForFunction(() => [...document.documentElement.children].some((el) => el.style.zIndex === '2147483647'));
    const box = await list.evaluate(() => {
      const host = [...document.documentElement.children].find((el) => el.style.zIndex === '2147483647');
      const r = host.getBoundingClientRect();
      return { x: r.left + 20, y: r.top + r.height / 2 };
    });
    const fakeClick = await list.evaluate(() => {
      // A page script faking a click must not start anything.
      const host = [...document.documentElement.children].find((el) => el.style.zIndex === '2147483647');
      host.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      return true;
    });
    await sleep(1500);
    check(fakeClick && ctx.pages().filter((p) => p.url().includes('manager.html')).length === 0, 'a click faked by page script starts nothing');
    await list.mouse.click(box.x, box.y);
    const errs = [];
    let mgr = null;
    for (let tries = 0; !mgr && tries < 30; tries++) {
      mgr = ctx.pages().find((p) => p.url().includes('manager.html'));
      if (!mgr) await sleep(500);
    }
    if (!mgr) throw new Error('the manager did not open');
    mgr.on('pageerror', (e) => errs.push(String(e)));
    mgr.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
    check(true, 'clicking the in-page button opens the manager');

    await mgr.waitForFunction(() => /Found|No document|failed|not a scribd/.test(document.getElementById('status').textContent), null, { timeout: 120000 })
      .catch(async (e) => { console.log('errors:', errs); console.log('status:', await mgr.evaluate(() => document.getElementById('status').textContent), mgr.url()); throw e; });
    await sleep(1000);
    const autoStarted = await mgr.evaluate(() => document.getElementById('pause').disabled === false);
    check(!autoStarted, 'nothing downloads until Start is pressed in the manager');
    const job = await mgr.evaluate(async () => (await chrome.storage.local.get('job')).job);
    check(job.items.length === 12, `scan found ${job.items.length}/12 documents (load-more + scrolling)`);
    check(job.listTitle === 'My Test List', `list title "${job.listTitle}"`);
    check(job.items[0].title === 'Mock Document 1001', `kept the descriptive title "${job.items[0].title}"`);
    check(job.skippedNonDocuments.length === 1, 'book link reported as skipped');
    const started = Date.now();
    await mgr.click('#start');
    // First run: the terms notice appears once and must be accepted.
    await mgr.waitForSelector('#terms:not([hidden])', { timeout: 10000 });
    await mgr.click('#terms-accept');
    check(true, 'terms notice shown before the first run');
    await mgr.waitForFunction(() => /Finished|Paused/.test(document.getElementById('status').textContent), null, { timeout: 300000 });
    console.log(`  run took ${((Date.now() - started) / 1000).toFixed(1)} s`);
    await sleep(2000);
    const after = await mgr.evaluate(async () => (await chrome.storage.local.get('job')).job.items);
    const byId = Object.fromEntries(after.map((i) => [i.id, i]));
    for (const i of after) console.log(`  ${i.id} ${i.status.padEnd(12)} ${i.detail}`);
    check(byId['1003'].status === 'no-download', 'document without a Download button is skipped, not scraped');
    check(byId['1002'].status === 'done', 'direct Download link works');
    check(byId['1001'].status === 'done', 'dialog flow (choose PDF, then Download) works');
    check(after.filter((i) => i.status === 'done').length === 11, '11 of 12 downloaded');
    const saved = fs.readdirSync(path.join(downloadDir, 'ListDL', 'My Test List')).sort();
    console.log('  saved files:', saved);
    check(saved.length === 11 && saved.includes('Mock Document 1001.pdf'), 'files saved as Downloads/ListDL/<list>/<title>.pdf');
    // With several documents in flight, each file must still carry its own document's name.
    const mismatched = saved.filter((f) => {
      const id = f.match(/(\d+)\.pdf$/)[1];
      return !fs.readFileSync(path.join(downloadDir, 'ListDL', 'My Test List', f), 'utf8').includes(`mock ${id}`);
    });
    check(mismatched.length === 0, `every file matches its document (${mismatched.length} mismatched)`);
    const openTabs = await mgr.evaluate(async () => (await chrome.tabs.query({})).filter((t) => /\/document\//.test(t.url)).length);
    check(openTabs === 0, 'document tabs closed afterwards');
    const ack = await mgr.evaluate(async () => (await chrome.storage.local.get('ackTerms')).ackTerms);
    check(ack === true, 'terms acceptance remembered');

    // Blocked pages: ListDL must report why instead of "not downloadable".
    for (const [id, expected] of [['2001', 'signed-out'], ['2002', 'challenge'], ['1003', null]]) {
      const p = await ctx.newPage();
      await p.goto(`https://www.scribd.com:${PORT}/document/${id}/x`);
      const result = await mgr.evaluate(async (docId) => {
        const { clickDownload } = await import('./page-scripts.js');
        const tabs = await chrome.tabs.query({});
        const tab = tabs.find((t) => t.url && t.url.includes(`/document/${docId}/`));
        const [r] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: clickDownload, args: [{ timeoutMs: 1000, dryRun: true }] });
        return r.result;
      }, id);
      check(result.clicked === false && (result.blocker || null) === expected, `document ${id}: blocker ${JSON.stringify(result.blocker)} (expected ${JSON.stringify(expected)})`);
      await p.close();
    }

    // The in-page button now offers only what is new.
    await list.reload();
    const label = await list.waitForFunction(() => {
      const host = [...document.documentElement.children].find((el) => el.style.zIndex === '2147483647');
      return host ? true : false;
    }).then(() => true, () => false);
    check(label, 'in-page button shown again on the list page');
  } finally {
    await browser?.close().catch(() => {});
    chrome.kill();
    server.kill();
    await sleep(500);
    // Remove the throwaway profile, downloads, extension copy and TLS key.
    for (const dir of [profile, downloadDir, ext, tls]) fs.rmSync(dir, { recursive: true, force: true });
  }
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
