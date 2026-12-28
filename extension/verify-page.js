import { verifyInstall, getVerifySettings } from './verify.js';

const $ = (id) => document.getElementById(id);

function list(title, files) {
  const wrap = document.createElement('div');
  const h = document.createElement('h3');
  h.textContent = `${title} (${files.length})`;
  const ul = document.createElement('ul');
  ul.className = 'files';
  for (const f of files) {
    const li = document.createElement('li');
    li.textContent = f;
    ul.append(li);
  }
  wrap.append(h, ul);
  return wrap;
}

function show(r) {
  const box = $('result');
  $('lists').replaceChildren();
  if (!r) {
    box.className = 'result none';
    $('headline').textContent = 'Not checked yet';
    $('explain').textContent = 'Click “Check now”.';
    return;
  }
  const when = new Date(r.at).toLocaleString();
  const source = `${r.repo} (${r.ref})`;
  box.className = `result ${r.status}`;
  if (r.status === 'match') {
    $('headline').textContent = '✓ Installed files match GitHub';
    $('explain').textContent = `All ${r.checked} files match ${source}. Checked ${when}.`;
  } else if (r.status === 'different') {
    $('headline').textContent = '⚠ Installed files differ from GitHub';
    $('explain').textContent =
      `Checked ${when} against ${source}. Don't run ListDL until you know why. ` +
      'If you didn\u2019t just update, get a fresh copy from GitHub, check it, and load it again.';
    if (r.changed.length) $('lists').append(list('Changed', r.changed));
    if (r.missing.length) $('lists').append(list('Missing', r.missing));
  } else {
    $('headline').textContent = 'Couldn’t check';
    $('explain').textContent = `${r.error || 'Unknown error'}. Tried ${when}. Check your connection and the settings below.`;
  }
}

async function saveSettings() {
  const verifySettings = {
    onLaunch: $('onLaunch').checked,
    repo: $('repo').value.trim() || 'zs0806-2000/ListDL',
    ref: $('ref').value.trim() || 'main',
  };
  await chrome.storage.local.set({ verifySettings });
}

$('check').addEventListener('click', async () => {
  $('check').disabled = true;
  $('headline').textContent = 'Checking…';
  try {
    await saveSettings();
    show(await verifyInstall());
  } finally {
    $('check').disabled = false;
  }
});
for (const id of ['onLaunch', 'repo', 'ref']) $(id).addEventListener('change', saveSettings);

(async () => {
  const s = await getVerifySettings();
  $('onLaunch').checked = s.onLaunch;
  $('repo').value = s.repo;
  $('ref').value = s.ref;
  const { integrity } = await chrome.storage.local.get('integrity');
  show(integrity);
})();
