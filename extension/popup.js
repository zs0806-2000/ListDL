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

const openVerify = async (e) => {
  e.preventDefault();
  await chrome.tabs.create({ url: chrome.runtime.getURL('verify.html') });
  window.close();
};
document.getElementById('verify').addEventListener('click', openVerify);
document.getElementById('integrity-link').addEventListener('click', openVerify);
chrome.storage.local.get('integrity').then(({ integrity }) => {
  document.getElementById('integrity').hidden = integrity?.status !== 'different';
});
