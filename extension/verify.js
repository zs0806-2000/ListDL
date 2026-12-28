// Compares the extension's own files with the published copy on GitHub.
//
// It asks GitHub's public API for the file list of a branch, which includes
// each file's git hash, then hashes the installed files the same way git does.
// No login and no extra permission are needed: the repository is public and
// GitHub's API allows requests from any origin.
//
// Limits: this detects changes, it can't prevent them. Code that has been
// tampered with could also have this check removed, so a clean result is only
// as trustworthy as the folder's write protection (see the README).

export const DEFAULT_VERIFY = { onLaunch: true, repo: 'zs0806-2000/ListDL', ref: 'main' };
const FOLDER = 'extension/';
const BINARY = /\.(png|jpe?g|gif|ico|webp|woff2?)$/i;

async function getVerifySettings() {
  const { verifySettings = {} } = await chrome.storage.local.get('verifySettings');
  return { ...DEFAULT_VERIFY, ...verifySettings };
}

// git's blob hash: SHA-1 of "blob <size>\0" followed by the file's bytes.
async function gitBlobSha(bytes) {
  const header = new TextEncoder().encode(`blob ${bytes.length}\0`);
  const all = new Uint8Array(header.length + bytes.length);
  all.set(header);
  all.set(bytes, header.length);
  const digest = await crypto.subtle.digest('SHA-1', all);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Git on Windows may check text files out with CRLF line endings, while
// GitHub stores LF. Compare those files with CRLF turned back into LF too.
function withoutCR(bytes) {
  const out = new Uint8Array(bytes.length);
  let n = 0;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] === 13 && bytes[i + 1] === 10) continue;
    out[n++] = bytes[i];
  }
  return out.subarray(0, n);
}

async function matches(path, bytes, expectedSha) {
  if ((await gitBlobSha(bytes)) === expectedSha) return true;
  return !BINARY.test(path) && (await gitBlobSha(withoutCR(bytes))) === expectedSha;
}

/**
 * Returns { status: 'match' | 'different' | 'error', changed, missing, checked,
 *           repo, ref, at, error? } and saves it as `integrity` in storage.
 * `treeUrl` is only for tests.
 */
export async function verifyInstall({ treeUrl } = {}) {
  const { repo, ref } = await getVerifySettings();
  const result = { status: 'error', changed: [], missing: [], checked: 0, repo, ref, at: Date.now() };
  try {
    const url =
      treeUrl || `https://api.github.com/repos/${repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`;
    const res = await fetch(url, { cache: 'no-store', credentials: 'omit' });
    if (!res.ok) throw new Error(`GitHub answered ${res.status}${res.status === 404 ? ' (check the repository and branch names)' : ''}`);
    const data = await res.json();
    if (!Array.isArray(data.tree) || data.truncated) throw new Error('GitHub returned an incomplete file list');
    const files = data.tree.filter((e) => e.type === 'blob' && e.path.startsWith(FOLDER));
    if (files.length === 0) throw new Error(`no ${FOLDER} folder on that branch`);
    for (const f of files) {
      const local = f.path.slice(FOLDER.length);
      let bytes;
      try {
        const r = await fetch(chrome.runtime.getURL(local), { cache: 'no-store' });
        if (!r.ok) throw new Error();
        bytes = new Uint8Array(await r.arrayBuffer());
      } catch {
        result.missing.push(local);
        continue;
      }
      if (!(await matches(local, bytes, f.sha))) result.changed.push(local);
    }
    result.checked = files.length;
    result.status = result.changed.length || result.missing.length ? 'different' : 'match';
  } catch (err) {
    result.error = String(err?.message || err);
  }
  await chrome.storage.local.set({ integrity: result });
  await showIntegrityBadge();
  return result;
}

// A red "!" on the toolbar icon while the installed files differ from GitHub.
// The manager also uses the badge for its progress count; it calls this to
// put the warning back when a run ends.
export async function showIntegrityBadge() {
  const { integrity } = await chrome.storage.local.get('integrity');
  const bad = integrity?.status === 'different';
  await chrome.action.setBadgeBackgroundColor({ color: bad ? '#b42318' : '#2563eb' });
  await chrome.action.setBadgeText({ text: bad ? '!' : '' });
  await chrome.action.setTitle({
    title: bad ? 'ListDL — installed files differ from GitHub. Click for details.' : 'ListDL',
  });
  return bad;
}

export { getVerifySettings };
