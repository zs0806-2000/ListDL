// Adds a "Download this list" button to Scribd pages that list documents.
// It only offers the button; nothing happens until the user clicks it.
(() => {
  const DOC_PATH = /^\/(document|doc|presentation)\/(\d+)/;
  // Single-item pages (a document, book, ...) link to "related" documents;
  // those are not lists, so no button there.
  const ITEM_PAGE = /^\/(document|doc|presentation|book|audiobook|podcast|article|sheet-music|magazine)\//;

  let host = null;
  let dismissedOn = null;

  function docIdsOnPage() {
    const ids = new Set();
    for (const a of document.querySelectorAll('a[href]')) {
      let u;
      try {
        u = new URL(a.href);
      } catch {
        continue;
      }
      if (u.protocol !== 'https:' || !/(^|\.)scribd\.com$/.test(u.hostname)) continue;
      const m = u.pathname.match(DOC_PATH);
      if (m) ids.add(m[2]);
    }
    return ids;
  }

  async function newCount(ids) {
    try {
      const { doneIds = [] } = await chrome.storage.local.get('doneIds');
      const done = new Set(doneIds);
      return [...ids].filter((id) => !done.has(id)).length;
    } catch {
      return ids.size;
    }
  }

  function build() {
    host = document.createElement('div');
    host.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:2147483647;';
    // A closed shadow root keeps the page's styles and scripts away from the button.
    const root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `
      <style>
        .box { display:flex; gap:6px; align-items:center; font:14px system-ui,sans-serif; }
        button { font:inherit; border:0; border-radius:8px; cursor:pointer; }
        .go { background:#2563eb; color:#fff; padding:10px 14px; box-shadow:0 2px 8px #0004; }
        .go:hover { background:#1d4ed8; }
        .x { background:#fff; color:#333; width:28px; height:28px; box-shadow:0 1px 4px #0003; }
        button:focus-visible { outline:3px solid #f59e0b; outline-offset:2px; }
      </style>
      <div class="box">
        <button class="go" type="button"></button>
        <button class="x" type="button" aria-label="Hide ListDL button">×</button>
      </div>`;
    const go = root.querySelector('.go');
    go.addEventListener('click', async (e) => {
      // Ignore clicks a page script fakes; only a real user click starts a run.
      if (!e.isTrusted) return;
      go.disabled = true;
      go.textContent = 'Opening ListDL…';
      try {
        const res = await chrome.runtime.sendMessage({ type: 'startList' });
        go.textContent = res?.ok ? 'ListDL started — see its tab' : 'ListDL could not start';
      } catch {
        go.textContent = 'ListDL could not start — reload this page';
      }
    });
    root.querySelector('.x').addEventListener('click', (e) => {
      if (!e.isTrusted) return;
      dismissedOn = location.href;
      host.remove();
    });
    host._go = go;
  }

  async function update() {
    const onItemPage = ITEM_PAGE.test(location.pathname);
    const ids = onItemPage ? new Set() : docIdsOnPage();
    if (ids.size < 2 || dismissedOn === location.href) {
      host?.remove();
      return;
    }
    if (!host) build();
    const go = host._go;
    if (!go.disabled) {
      const fresh = await newCount(ids);
      go.textContent =
        fresh === ids.size
          ? 'Download this list with ListDL'
          : fresh === 0
            ? 'Already saved — check again with ListDL'
            : `Download ${fresh} new with ListDL`;
    }
    if (!host.isConnected) document.documentElement.append(host);
  }

  // Scribd is a single-page app: lists load and pages change without a reload.
  let pending = false;
  new MutationObserver(() => {
    if (pending) return;
    pending = true;
    setTimeout(() => {
      pending = false;
      update();
    }, 1000);
  }).observe(document.documentElement, { childList: true, subtree: true });
  update();
})();
