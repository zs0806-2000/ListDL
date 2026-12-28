// Helpers used by the background worker and the popup.

export function isScribdPage(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && /(^|\.)scribd\.com$/.test(u.hostname);
  } catch {
    return false;
  }
}

export async function openManagerFor(tabId) {
  // Open the manager in the background so the list page stays in front while
  // it is scanned (Chrome slows down timers in hidden tabs).
  await chrome.tabs.create({
    url: chrome.runtime.getURL(`manager.html?scanTab=${tabId}&autostart=1`),
    active: false,
  });
}
