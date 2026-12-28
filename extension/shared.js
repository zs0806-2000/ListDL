// Helpers used by the background worker and the popup.

export function isScribdPage(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && /(^|\.)scribd\.com$/.test(u.hostname) && u.hostname !== 'support.scribd.com';
  } catch {
    return false;
  }
}

export async function openManagerFor(tabId) {
  const url = chrome.runtime.getURL(`manager.html?scanTab=${tabId}`);
  // Reuse an open manager tab, so only one run happens at a time.
  const [existing] = chrome.runtime.getContexts
    ? await chrome.runtime.getContexts({
        contextTypes: ['TAB'],
        documentUrls: [chrome.runtime.getURL('manager.html')],
      })
    : [];
  if (existing?.tabId > 0) {
    await chrome.tabs.update(existing.tabId, { url, active: false });
    return;
  }
  // Open it in the background so the list page stays in front while it is
  // scanned (Chrome slows down timers in hidden tabs).
  await chrome.tabs.create({ url, active: false });
}
