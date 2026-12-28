// Opens the download manager for a list page. The run itself happens in the
// manager tab (see manager.js); this worker only routes the start request.

import { isScribdPage, openManagerFor } from './shared.js';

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
