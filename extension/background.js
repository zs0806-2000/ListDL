// Opens the download manager for a list page. The run itself happens in the
// manager tab (see manager.js); this worker only routes the start request.

import { isScribdPage, openManagerFor } from './shared.js';
import { verifyInstall, getVerifySettings, showIntegrityBadge } from './verify.js';

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // Only our own content script may start a run, and only from a Scribd tab.
  // The tab comes from Chrome's sender info, never from the message itself.
  if (sender.id !== chrome.runtime.id || msg?.type !== 'startList') return;
  if (!sender.tab?.id || !isScribdPage(sender.tab.url)) return;
  (async () => {
    try {
      await openManagerFor(sender.tab.id);
      sendResponse({ ok: true });
    } catch (err) {
      sendResponse({ ok: false, error: String(err?.message || err) });
    }
  })();
  return true;
});

// ---------- integrity check on launch ----------

const VERIFY_PAGE = 'verify.html';

async function checkOnLaunch() {
  const { onLaunch } = await getVerifySettings();
  if (!onLaunch) {
    await showIntegrityBadge();
    return;
  }
  const result = await verifyInstall();
  if (result.status === 'different') {
    const count = result.changed.length + result.missing.length;
    await chrome.notifications.create('listdl-integrity', {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/icon-128.png'),
      title: 'ListDL: files differ from GitHub',
      message: `${count} file${count === 1 ? '' : 's'} in your ListDL folder don't match ${result.repo} (${result.ref}). Click to see which.`,
      requireInteraction: true,
    });
  }
}

// Runs when Chrome starts with this profile, and when ListDL is loaded or reloaded.
chrome.runtime.onStartup.addListener(checkOnLaunch);
chrome.runtime.onInstalled.addListener(checkOnLaunch);

chrome.notifications.onClicked.addListener((id) => {
  if (id === 'listdl-integrity') chrome.tabs.create({ url: chrome.runtime.getURL(VERIFY_PAGE) });
});
