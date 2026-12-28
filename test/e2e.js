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

// git's blob hash, as GitHub's file list reports it.
function gitBlobSha(bytes) {
  return require('crypto').createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

// A GitHub-style file list ("tree") for the extension as it is in the repository.
function writeTree(file) {
  const tree = [];
  const walk = (dir, rel) => {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      const r = rel ? `${rel}/${name}` : name;
      if (fs.statSync(full).isDirectory()) walk(full, r);
      else tree.push({ path: `extension/${r}`, type: 'blob', sha: gitBlobSha(fs.readFileSync(full)) });
    }
  };
  walk(path.join(ROOT, 'extension'), '');
  fs.writeFileSync(file, JSON.stringify({ tree, truncated: false }));
}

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
  writeTree(`${tls}/tree.json`);
  const server = spawn(process.execPath, [path.join(__dirname, 'mock-server.js')], {
    env: { ...process.env, PORT, PAGE_DELAY_MS: 2000, TLS_KEY: `${tls}/key.pem`, TLS_CERT: `${tls}/cert.pem`, TREE_FILE: `${tls}/tree.json` },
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

    // File check: compare the installed copy with a GitHub-style file list.
    const verify = (treeUrl) => mgr.evaluate(async (u) => {
      const { verifyInstall } = await import('./verify.js');
      return verifyInstall({ treeUrl: u });
    }, treeUrl);
    const treeUrl = `https://www.scribd.com:${PORT}/tree.json`;
    let v = await verify(treeUrl);
    check(v.status === 'match' && v.checked > 10, `file check: unchanged copy matches (${v.status}, ${v.checked} files${v.error ? `, ${v.error}` : ''})`);
    // Windows-style line endings alone must not raise an alarm.
    const css = path.join(ext, 'manager.css');
    fs.writeFileSync(css, fs.readFileSync(css, 'utf8').replace(/\n/g, '\r\n'));
    v = await verify(treeUrl);
    check(v.status === 'match', `file check: CRLF line endings still match (${v.status})`);
    // An edited file and a deleted file are reported, with a red "!" badge.
    fs.appendFileSync(path.join(ext, 'content.js'), '\n// tampered\n');
    fs.rmSync(path.join(ext, 'popup.html'));
    v = await verify(treeUrl);
    const badge = await mgr.evaluate(() => chrome.action.getBadgeText({}));
    check(v.status === 'different' && v.changed.join() === 'content.js' && v.missing.join() === 'popup.html',
      `file check: reports changed ${JSON.stringify(v.changed)} and missing ${JSON.stringify(v.missing)}`);
    check(badge === '!', `toolbar badge shows "!" (got "${badge}")`);
    const page = await ctx.newPage();
    await page.goto(`chrome-extension://${extId}/verify.html`);
    const headline = await page.textContent('#headline');
    check(/differ/.test(headline), `details page says "${headline}"`);
    await page.screenshot({ path: process.env.VERIFY_SHOT || path.join(os.tmpdir(), 'listdl-verify.png') });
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
