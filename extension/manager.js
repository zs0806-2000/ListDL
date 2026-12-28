import { collectListItems, clickDownload } from './page-scripts.js';
import { showIntegrityBadge } from './verify.js';

// This page is a normal extension tab, so it stays alive for as long as it is
// open. The queue runs here rather than in a service worker, which Chrome may
// stop at any time. Everything that must survive a reload lives in storage.

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PAGE_LOAD_TIMEOUT_MS = 45000;
const DIRECT_WAIT_MS = 1500; // a Download button that starts the file directly does so quickly
const DIALOG_FIND_MS = 6000; // how long to look for the PDF / confirm dialog after the first click
const DIALOG_WAIT_MS = 30000; // how long to wait for the file after choosing PDF / confirming
const MAX_PARALLEL = 5; // hard cap, whatever the settings say
const MIN_GAP_S = 2; // hard floor between Download clicks
const RETRY_WAITS_MS = [30000, 120000]; // automatic retries of failed items
const DEFAULT_SETTINGS = { parallel: 2, gap: 3 };

let job = null; // { listTitle, pageUrl, items: [...], skippedNonDocuments: [...] }
let running = false;
let pauseReason = '';
// Several documents load in parallel, but only one at a time may be between
// "click Download" and "download started": that is how each new download is
// matched to its document. `current` is the document holding that slot.
let current = null; // { item, downloadId, resolve }
let clickLock = Promise.resolve();
let lastClickAt = 0;
const downloadToItem = new Map(); // downloadId -> item id

// ---------- storage ----------

async function loadJob() {
  ({ job = null } = await chrome.storage.local.get('job'));
}

async function saveJob() {
  await chrome.storage.local.set({ job });
}

async function getDoneIds() {
  const { doneIds = [] } = await chrome.storage.local.get('doneIds');
  return new Set(doneIds);
}

async function markDoneId(id) {
  const ids = await getDoneIds();
  ids.add(id);
  await chrome.storage.local.set({ doneIds: [...ids] });
}

function readSettings() {
  return {
    parallel: Math.min(MAX_PARALLEL, Math.max(1, Math.round(Number($('parallel').value) || DEFAULT_SETTINGS.parallel))),
    gap: Math.max(MIN_GAP_S, Number($('delay').value) || DEFAULT_SETTINGS.gap),
  };
}

async function loadSettings() {
  const { settings = {} } = await chrome.storage.local.get('settings');
  const s = { ...DEFAULT_SETTINGS, ...settings };
  $('parallel').value = String(s.parallel);
  $('delay').value = String(s.gap);
}

async function saveSettings() {
  await chrome.storage.local.set({ settings: readSettings() });
}

// ---------- terms notice ----------

async function termsAccepted() {
  const { ackTerms = false } = await chrome.storage.local.get('ackTerms');
  return ackTerms === true;
}

// Shows the one-time notice; resolves true once the user accepts.
function askTerms() {
  const box = $('terms');
  box.hidden = false;
  box.scrollIntoView({ block: 'center' });
  return new Promise((resolve) => {
    $('terms-accept').addEventListener(
      'click',
      async () => {
        await chrome.storage.local.set({ ackTerms: true });
        box.hidden = true;
        resolve(true);
      },
      { once: true }
    );
  });
}

// ---------- rendering ----------

const STATUS_LABELS = {
  pending: 'Waiting',
  working: 'Working',
  saving: 'Saving',
  done: 'Saved',
  'no-download': 'Not downloadable',
  failed: 'Needs attention',
};

function setStatus(text) {
  $('status').textContent = text;
}

async function updateBadge() {
  if (!chrome.action) return;
  // Outside a run, the badge shows the file-check warning, if any.
  if (!running) {
    await showIntegrityBadge().catch(() => {});
    return;
  }
  const left = job && running ? job.items.filter((i) => ['pending', 'working', 'failed'].includes(i.status)).length : 0;
  await chrome.action.setBadgeBackgroundColor({ color: '#2563eb' }).catch(() => {});
  await chrome.action.setBadgeText({ text: left ? String(left) : '' }).catch(() => {});
}

function render() {
  const rows = $('rows');
  rows.replaceChildren();
  if (!job) {
    $('title').textContent = 'ListDL';
    $('source').textContent = 'No list yet. Open a Scribd list and click “Download this list with ListDL”.';
    $('summary').textContent = '';
    $('progress').hidden = true;
    $('skipped-wrap').hidden = true;
    updateBadge();
    return;
  }
  $('title').textContent = job.listTitle;
  $('source').textContent = job.pageUrl;

  const counts = {};
  job.items.forEach((item, i) => {
    counts[item.status] = (counts[item.status] || 0) + 1;
    const tr = document.createElement('tr');
    const num = document.createElement('td');
    num.textContent = String(i + 1);
    const titleCell = document.createElement('td');
    const a = document.createElement('a');
    a.href = item.url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.textContent = item.title || `Document ${item.id}`;
    titleCell.append(a);
    const status = document.createElement('td');
    status.textContent = STATUS_LABELS[item.status] || item.status;
    status.className = `s-${item.status}`;
    const detail = document.createElement('td');
    detail.textContent = item.detail || '';
    tr.append(num, titleCell, status, detail);
    rows.append(tr);
  });
  $('summary').textContent =
    `${job.items.length} documents · ` +
    Object.entries(counts).map(([k, v]) => `${v} ${(STATUS_LABELS[k] || k).toLowerCase()}`).join(' · ');
  const finished = job.items.filter((i) => ['done', 'no-download'].includes(i.status)).length;
  $('progress').hidden = job.items.length === 0;
  $('progress').max = job.items.length || 1;
  $('progress').value = finished;

  const skipped = job.skippedNonDocuments || [];
  $('skipped-wrap').hidden = skipped.length === 0;
  $('skipped').replaceChildren(
    ...skipped.map((url) => {
      const li = document.createElement('li');
      li.textContent = url;
      return li;
    })
  );
  updateBadge();
}

function setRunning(value) {
  running = value;
  for (const id of ['start', 'retry', 'clear', 'forget', 'parallel', 'delay', 'redownload']) $(id).disabled = value;
  $('pause').disabled = !value;
  updateBadge();
}

// ---------- tab helpers ----------

function isScribdUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && /(^|\.)scribd\.com$/.test(u.hostname);
  } catch {
    return false;
  }
}

function waitForTabComplete(tabId, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      reject(new Error('Scribd was slow to load the page'));
    }, timeoutMs);
    function listener(id, info) {
      if (id === tabId && info.status === 'complete') {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    }
    chrome.tabs.onUpdated.addListener(listener);
    // It may already be complete.
    chrome.tabs.get(tabId).then((t) => t.status === 'complete' && listener(tabId, { status: 'complete' }), () => {});
  });
}

async function runInTab(tabId, func, arg) {
  const [result] = await chrome.scripting.executeScript({ target: { tabId }, func, args: [arg] });
  return result?.result;
}

// ---------- downloads ----------

function sanitize(name, fallback) {
  const clean = (name || '')
    // Invisible and direction-changing characters could disguise a file's real extension.
    .replace(/[\p{Cf}\u034f\u115f\u1160\u2800\u3164\uffa0]/gu, '')
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 120)
    .trim();
  // Windows reserves these names whatever the extension.
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(clean)) return `_${clean}`;
  return clean || fallback;
}

// Resolves with the download id once a download starts, or null on timeout.
function waitForDownload(timeoutMs) {
  return new Promise((resolve) => {
    if (current.downloadId) return resolve(current.downloadId);
    const timer = setTimeout(() => {
      current.resolve = null;
      resolve(null);
    }, timeoutMs);
    current.resolve = (id) => {
      clearTimeout(timer);
      current.resolve = null;
      resolve(id);
    };
  });
}

// File types a Scribd document can come as. Anything else is saved as .bin so
// it can't be opened by accident as a program.
const SAFE_EXTENSIONS = new Set([
  '.pdf', '.txt', '.doc', '.docx', '.ppt', '.pptx', '.pps', '.ppsx', '.epub', '.rtf',
  '.odt', '.odp', '.ods', '.odg', '.xls', '.xlsx', '.csv',
]);

function fromScribd(url) {
  try {
    const u = new URL(url);
    // scribd.com and Scribd's file host scribdassets.com, exactly; look-alike domains don't match.
    return u.protocol === 'https:' && /(^|\.)(scribd\.com|scribdassets\.com)$/.test(u.hostname);
  } catch {
    return false;
  }
}

// A download is only matched to the document holding the click slot, only if
// it started after the click, and only if Chrome reports it as coming from a
// Scribd page or a Scribd host. Downloads from other sites are left alone.
function claimDownload(dl) {
  if (!current || current.downloadId || dl.byExtensionId === chrome.runtime.id) return false;
  if (dl.startTime && Date.parse(dl.startTime) < current.clickedAt - 1000) return false;
  if (!fromScribd(dl.referrer) && !fromScribd(dl.finalUrl) && !fromScribd(dl.url)) {
    try {
      current.rejectedHost = new URL(dl.finalUrl || dl.url).hostname;
    } catch {
      current.rejectedHost = 'an unknown address';
    }
    return false;
  }
  current.downloadId = dl.id;
  current.item.downloadId = dl.id;
  downloadToItem.set(dl.id, current.item.id);
  current.resolve?.(dl.id);
  return true;
}

chrome.downloads.onCreated.addListener((dl) => {
  claimDownload(dl);
});

chrome.downloads.onDeterminingFilename.addListener((dl, suggest) => {
  // In case this event arrives before onCreated for the same download.
  if (!downloadToItem.has(dl.id)) claimDownload(dl);
  const itemId = downloadToItem.get(dl.id);
  const item = itemId && job?.items.find((i) => i.id === itemId);
  if (!item) {
    suggest();
    return;
  }
  const found = (dl.filename.match(/\.[a-z0-9]{2,5}$/i) || ['.bin'])[0].toLowerCase();
  const ext = SAFE_EXTENSIONS.has(found) ? found : '.bin';
  const folder = sanitize(job.listTitle, 'Scribd list');
  const file = sanitize(item.title, `scribd-${item.id}`);
  suggest({ filename: `ListDL/${folder}/${file}${ext}`, conflictAction: 'uniquify' });
});

async function finishDownload(item, dl) {
  if (dl.state === 'complete') {
    item.status = 'done';
    item.detail = dl.filename || 'saved';
    await markDoneId(item.id);
  } else if (dl.state === 'interrupted') {
    item.status = 'failed';
    item.detail = dl.error === 'NETWORK_FAILED' ? 'Connection dropped while saving' : `Download interrupted (${dl.error || 'unknown reason'})`;
  } else {
    return false;
  }
  downloadToItem.delete(dl.id);
  return true;
}

chrome.downloads.onChanged.addListener(async (delta) => {
  const itemId = downloadToItem.get(delta.id);
  const item = itemId && job?.items.find((i) => i.id === itemId);
  if (!item || !delta.state) return;
  const [dl] = await chrome.downloads.search({ id: delta.id });
  if (dl && (await finishDownload(item, dl))) {
    await saveJob();
    render();
  }
});

// ---------- queue ----------

// Runs fn while holding the click slot (see `current` above). The gap setting
// applies here, across all parallel pages, with a little random variation.
function withClickSlot(gapMs, fn) {
  const result = clickLock.then(async () => {
    const wait = lastClickAt + gapMs + Math.random() * 2000 - Date.now();
    if (wait > 0) await sleep(wait);
    if (!running) return 'stopped';
    lastClickAt = Date.now();
    return fn();
  });
  clickLock = result.catch(() => {});
  return result;
}

function pauseRun(reason) {
  if (!running) return;
  running = false;
  pauseReason = reason;
  $('pause').disabled = true;
}

async function processItem(item, gapMs) {
  item.status = 'working';
  item.detail = 'opening page';
  item.attempts = (item.attempts || 0) + 1;
  render();

  if (!isScribdUrl(item.url)) {
    item.status = 'failed';
    item.detail = 'not a scribd.com link';
    return;
  }

  const tab = await chrome.tabs.create({ url: item.url, active: false });
  try {
    // Slow part, done in parallel: load the page and wait for its Download button.
    await waitForTabComplete(tab.id, PAGE_LOAD_TIMEOUT_MS);
    const found = await runInTab(tab.id, clickDownload, { phase: 'primary', timeoutMs: 20000, dryRun: true });
    if (!found?.clicked) {
      if (found?.blocker === 'challenge') {
        item.status = 'pending';
        item.detail = 'paused: Scribd asked to verify you are human';
        pauseRun('Scribd showed a “verify you’re human” check. Open scribd.com, complete it yourself, then press Start downloading. Consider fewer pages at a time and a longer gap.');
      } else if (found?.blocker === 'signed-out') {
        item.status = 'pending';
        item.detail = 'paused: signed out of Scribd';
        pauseRun('You seem to be signed out of Scribd. Sign in at scribd.com, then press Start downloading.');
      } else {
        item.status = 'no-download';
        item.detail = 'Scribd offers no Download button for this document on your account';
      }
      return;
    }
    item.detail = 'waiting for its turn to click';
    render();

    // Short part, one document at a time: click and wait for the file to start.
    const outcome = await withClickSlot(gapMs, async () => {
      current = { item, downloadId: null, resolve: null, clickedAt: Date.now() };
      try {
        const first = await runInTab(tab.id, clickDownload, { phase: 'primary', timeoutMs: 5000 });
        if (!first?.clicked) throw new Error('The Download button disappeared');
        const clicked = [first.label];

        let downloadId = await waitForDownload(DIRECT_WAIT_MS);
        if (!downloadId) {
          const second = await runInTab(tab.id, clickDownload, { phase: 'secondary', timeoutMs: DIALOG_FIND_MS });
          if (second?.clicked) clicked.push(second.label);
          downloadId = await waitForDownload(second?.clicked ? DIALOG_WAIT_MS : 0);
        }

        if (downloadId) {
          // onChanged moves it to "done" (or "failed") when the file finishes.
          if (item.status === 'working') {
            item.status = 'saving';
            item.detail = `clicked: ${clicked.join(' → ')}`;
          }
        } else {
          item.status = 'failed';
          item.detail = current.rejectedHost
            ? `A download started from ${current.rejectedHost}, which isn't a Scribd address, so ListDL ignored it`
            : `Clicked “${clicked.join(' → ')}” but no download started`;
        }
      } finally {
        // Close the page before giving up the slot, so a late download from
        // it can't be credited to the next document.
        await chrome.tabs.remove(tab.id).catch(() => {});
        current = null;
      }
    });
    if (outcome === 'stopped') {
      item.status = 'pending';
      item.detail = '';
    }
  } catch (err) {
    item.status = 'failed';
    item.detail = err?.message || String(err);
  } finally {
    // Closing the tab does not cancel a download that has already started.
    await chrome.tabs.remove(tab.id).catch(() => {});
    await saveJob();
    render();
  }
}

async function runPass(todo, settings) {
  let next = 0;
  let finished = 0;
  const progress = () => setStatus(`Processed ${finished} of ${todo.length} (${settings.parallel} at a time)…`);
  progress();
  async function worker(n) {
    // Stagger start-up so the first pages don't all load at the same instant.
    await sleep(n * 1000);
    while (running && next < todo.length) {
      await processItem(todo[next++], settings.gap * 1000);
      finished++;
      progress();
    }
  }
  await Promise.all(Array.from({ length: Math.min(settings.parallel, todo.length) }, (_, n) => worker(n)));
}

async function notify(message) {
  try {
    await chrome.notifications.create({
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon-128.png'),
      title: 'ListDL',
      message,
    });
  } catch {
    // A missing notification is not worth failing the run over.
  }
}

// Two manager tabs running at once could claim each other's downloads.
async function otherManagerOpen() {
  if (!chrome.runtime.getContexts) return false;
  const me = await chrome.tabs.getCurrent();
  const tabs = await chrome.runtime.getContexts({
    contextTypes: ['TAB'],
    documentUrls: [chrome.runtime.getURL('manager.html')],
  });
  return tabs.some((c) => c.tabId !== me?.id);
}

async function run(statuses) {
  if (!job || running) return;
  if (await otherManagerOpen()) {
    setStatus('Another ListDL manager tab is open. Close it first, so the two runs don’t mix up their files.');
    return;
  }
  if (!(await termsAccepted()) && !(await askTerms())) return;
  await saveSettings();
  const settings = readSettings();
  pauseReason = '';
  setRunning(true);
  try {
    await runPass(job.items.filter((i) => statuses.includes(i.status)), settings);
    // Retry what failed, a couple of times, spaced out.
    for (const waitMs of RETRY_WAITS_MS) {
      const again = job.items.filter((i) => i.status === 'failed' && (i.attempts || 0) <= RETRY_WAITS_MS.length);
      if (!running || again.length === 0) break;
      setStatus(`${again.length} need attention — retrying in ${waitMs / 1000} s…`);
      const until = Date.now() + waitMs;
      while (running && Date.now() < until) await sleep(500);
      if (running) await runPass(again, settings);
    }
    const saved = job.items.filter((i) => i.status === 'done' || i.status === 'saving').length;
    const failed = job.items.filter((i) => i.status === 'failed').length;
    if (running) {
      const msg = `Finished: ${saved} saved${failed ? `, ${failed} need attention` : ''}.`;
      setStatus(`${msg} Files still saving will update below.`);
      await notify(msg);
    } else if (pauseReason) {
      setStatus(`Paused. ${pauseReason}`);
      await notify(`Paused. ${pauseReason}`);
    } else {
      setStatus('Paused.');
    }
  } finally {
    setRunning(false);
  }
}

// ---------- scanning ----------

async function scan(tabId) {
  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    tab = null;
  }
  // Only ever inject into a Scribd page, whatever the address bar says.
  if (!tab || !isScribdUrl(tab.url)) {
    setStatus('That tab is not a scribd.com page any more. Open the list again and click the ListDL button.');
    return false;
  }
  setStatus('Scanning the list — scrolling until every item has loaded. Leave the list tab open…');
  try {
    const result = await runInTab(tabId, collectListItems, {});
    if (!result) throw new Error('the page returned nothing');
    const doneIds = await getDoneIds();
    const items = result.items
      .filter((it) => isScribdUrl(it.url))
      .map((it) => ({
        ...it,
        status: doneIds.has(it.id) ? 'done' : 'pending',
        detail: doneIds.has(it.id) ? 'downloaded in an earlier run' : '',
      }));
    job = {
      listTitle: result.listTitle,
      pageUrl: result.pageUrl,
      skippedNonDocuments: result.skippedNonDocuments,
      items,
    };
    await saveJob();
    const fresh = items.filter((i) => i.status === 'pending').length;
    setStatus(
      items.length
        ? `Found ${items.length} documents (${fresh} not saved yet).`
        : 'No document links were found on that page. Is it a Scribd list or Saved page?'
    );
    render();
    return fresh > 0;
  } catch (err) {
    setStatus(`Scan failed: ${err?.message || err}`);
    render();
    return false;
  }
}

// ---------- CSV ----------

function exportCsv() {
  if (!job) return;
  // Prefix cells that a spreadsheet would treat as a formula.
  const esc = (v) => {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
  };
  const lines = [['id', 'title', 'url', 'status', 'detail'].join(',')];
  for (const i of job.items) lines.push([i.id, i.title, i.url, i.status, i.detail].map(esc).join(','));
  const blob = new Blob([lines.join('\r\n')], { type: 'text/csv' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${sanitize(job.listTitle, 'scribd-list')}-report.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

// ---------- wiring ----------

$('start').addEventListener('click', () => {
  const statuses = ['pending', 'failed'];
  if ($('redownload').checked) statuses.push('done', 'no-download');
  run(statuses);
});
$('retry').addEventListener('click', () => run(['failed', 'no-download']));
$('pause').addEventListener('click', () => {
  running = false;
  $('pause').disabled = true;
  setStatus('Pausing after the documents in progress…');
});
$('export').addEventListener('click', exportCsv);
$('forget').addEventListener('click', async () => {
  if (!confirm('Forget which documents ListDL has already downloaded? Next time, everything in a list counts as new. Files are not deleted.')) return;
  await chrome.storage.local.remove('doneIds');
  setStatus('Download history cleared.');
});
$('clear').addEventListener('click', async () => {
  if (!confirm('Clear this list from ListDL? Files already downloaded are not deleted.')) return;
  job = null;
  await chrome.storage.local.remove('job');
  setStatus('');
  render();
});
for (const id of ['parallel', 'delay']) $(id).addEventListener('change', saveSettings);

window.addEventListener('beforeunload', (e) => {
  if (running) {
    e.preventDefault();
    e.returnValue = true;
  }
});

(async () => {
  await loadSettings();
  await loadJob();
  if (job) {
    // Pick up where a closed manager tab left off.
    for (const i of job.items) {
      if (i.status === 'working') {
        i.status = 'pending';
        i.detail = 'interrupted; will retry';
      } else if (i.status === 'saving') {
        const [dl] = i.downloadId ? await chrome.downloads.search({ id: i.downloadId }) : [];
        if (dl?.state === 'in_progress') {
          downloadToItem.set(dl.id, i.id);
        } else if (!dl || !(await finishDownload(i, dl))) {
          i.status = 'failed';
          i.detail = 'Manager tab closed while saving — check your Downloads folder, then retry if missing';
        }
      }
    }
    await saveJob();
  }
  render();

  const params = new URLSearchParams(location.search);
  const scanTab = Number(params.get('scanTab'));
  if (scanTab) {
    history.replaceState(null, '', location.pathname); // don't rescan on reload
    const hasWork = await scan(scanTab);
    // Bring the manager forward once the list has been read.
    const me = await chrome.tabs.getCurrent();
    if (me) await chrome.tabs.update(me.id, { active: true }).catch(() => {});
    // The run starts from this page's own Start button, which a web page
    // can't click or cover.
    if (hasWork) {
      setStatus(`${$('status').textContent} Press “Start downloading” to begin.`);
      $('start').focus();
    }
  }
})();
