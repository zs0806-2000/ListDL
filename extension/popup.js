import { isScribdPage, openManagerFor } from './shared.js';

const msg = document.getElementById('msg');

document.getElementById('scan').addEventListener('click', async () => {
  // Without the "tabs" permission, tab.url is only visible for scribd.com tabs,
  // which is exactly the check needed here.
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !isScribdPage(tab.url)) {
    msg.textContent = 'The current tab is not a scribd.com page.';
    return;
  }
  await openManagerFor(tab.id);
  window.close();
});

document.getElementById('open').addEventListener('click', async () => {
  await chrome.tabs.create({ url: chrome.runtime.getURL('manager.html') });
  window.close();
});
