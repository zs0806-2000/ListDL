# ListDL — bulk-download a Scribd list

ListDL is a Chrome extension that goes through a Scribd lists (or your **Saved** page) and
downloads each document by clicking **Scribd's own Download button**, one at a
time, in your normal logged-in browser. This allows users to compile a list of texts and then download them from Scribd in one simple step. 

Please note that this extension does NOT rebuild documents from the page viewer, and it does not get around
paywalls or download restrictions. If Scribd shows no Download button for a document
on your account, ListDL marks it and moves on to the next.

---

## Install (one time)

ListDL is not in the Chrome Web Store, so Chrome loads it from a folder on your computer
in **Developer mode**. See [Developer mode safety](#developer-mode-safety) below.

1. Get the code. Either:
   - **Recommended:** `git clone https://github.com/zs0806-2000/ListDL.git`, which lets you
     check exactly which version you have, or
   - **Code → Download ZIP** on GitHub, then unzip it.
2. Move the folder somewhere only you use, such as your Documents folder. Not Downloads, a
   shared folder, or a cloud-synced folder.
3. In Chrome, go to `chrome://extensions`.
4. Turn on **Developer mode** (toggle, top right).
5. Click **Load unpacked**, then select the `extension` folder inside the ListDL folder.
6. Optional: click the puzzle-piece icon in the toolbar and pin **ListDL**.

## Set up Chrome for hands-off runs (one time)

Without these two settings, Chrome stops to ask a question for every file.

1. Go to `chrome://settings/downloads` and turn off **Ask where to save each file before downloading**.
2. Go to `chrome://settings/content/automaticDownloads`. Under **Allowed to automatically
   download multiple files**, click **Add** and enter `[*.]scribd.com`.

Both settings stay on after a run. The trade-off: every download is saved without asking
you, and any `scribd.com` page can start several downloads at once without asking. If you
prefer Chrome to ask, undo both settings after a run.

## Download a list

1. Log in to Scribd in Chrome.
2. Open the list you want, for example your **Saved** page or a list in your library.
3. Click **Download this list with ListDL**, the blue button in the bottom-right corner
   of the page. (Or click the ListDL toolbar icon, then **Download this list**.)
   - If you've downloaded from this list before, the button reads **Download N new with ListDL**.
   - Click **×** to hide the button on that page.
4. A ListDL manager tab opens. It scrolls the list (and clicks “Load more”) until every
   item has loaded. Large lists can take a minute; leave the list tab open meanwhile.
5. Check the list of found documents, then click **Start downloading** in the manager.
   (Downloads only start from this button, which a web page can't press for you.)
6. The first time only, ListDL shows a notice about Scribd's terms. Read it and click
   **I understand — continue**.
7. Keep the manager tab open while it runs; you can use other tabs. Only one manager tab
   runs at a time.
   - For each document, ListDL opens the page in a background tab, clicks **Download**,
     picks **PDF** in the dialog if one appears, waits for the file to start, then closes the tab.
   - Pages load in parallel, but the Download clicks happen one at a time, at least a few
     seconds apart. That's how ListDL knows which file belongs to which document.
   - The toolbar icon shows how many are left. A notification appears when the run ends.
8. Files are saved to `Downloads/ListDL/<list name>/<document title>.pdf`.

### Settings

Open **Speed and other settings** in the manager. They are remembered.

- **Pages loading at once** (default 2, max 5).
- **Minimum gap between downloads** (default 3 seconds, min 2). A little random time is
  added to each gap.
- **Re-download items already saved**.
- **Clear list** removes the list from ListDL. **Forget download history** makes every
  document count as new again. Neither deletes your files.

### Tips

- **Pause** stops after the documents already in progress. **Start downloading** resumes.
- Failed items are retried automatically, twice, after 30 seconds and 2 minutes.
- **Retry failed and not downloadable** runs those items again by hand.
- If Scribd asks you to verify you're human, or you're signed out, ListDL **pauses the whole
  run** and tells you. It never tries to solve the check. Complete it yourself on scribd.com,
  then press **Start downloading**. Consider fewer pages at once and a longer gap.
- **Export report (CSV)** saves the status of every item.
- Avoid starting other downloads from Scribd during a run. ListDL ignores downloads from
  other sites.

## Status meanings

| Status | Meaning |
|---|---|
| Waiting | Not processed yet |
| Working | Being processed now |
| Saving | Download started, file still being written |
| Saved | File saved (path shown in Details) |
| Not downloadable | No Download button found. Usually Scribd doesn't offer a download for this document on your account. |
| Needs attention | Something went wrong (slow page, a click that started no download, download interrupted). See Details. Retried automatically. |

## Known limitations — please read


- Scribd's page design can change at any time and may break the button detection.
- Only `scribd.com/document/…`, `/doc/…` and `/presentation/…` links are collected.

## Terms of use and copyright

ListDL is an independent project. It is **not affiliated with, endorsed by, or sponsored by
Scribd, Inc.** “Scribd” is used only to say which site ListDL works with.

Scribd's [Global Terms of Use](https://support.scribd.com/hc/articles/210129326):

- Section 9.1(a): users agree not to use “robots, spiders, scrapers, bots… or other automated
  means to… download… content”. Using ListDL may breach this, even though it only clicks
  Scribd's own Download button.
- Section 7.2: downloads are for your personal, non-commercial use.
- Section 10.1: Scribd may suspend or end accounts that breach the terms.


ListDL only automates clicks you could make yourself, on documents Scribd already lets
your account download. Scribd decides what is downloadable: it depends on your
subscription and on whether the uploader enabled downloads
([UPDF guide](https://updf.com/knowledge/scribd-to-pdf/), a third-party source).

Scribd has taken action against tools that bypass its restrictions. In 2019 it had a
“Scribd-Downloader” project removed from GitHub under the DMCA
([TorrentFreak](https://torrentfreak.com/scribd-files-complaint-against-drm-circumvention-tool-190224/),
[WIPR](https://www.worldipreview.com/copyright/scribd-targets-student-creator-of-unauthorised-download-tool-17566)).
Scribd's [Global Terms of Use](https://support.scribd.com/hc/articles/210129326) apply
to automated use too. Read them yourself; this README is not legal advice. Downloaded
files are still under their owners' copyright.

## Privacy

ListDL has no server. It sends nothing anywhere. It stores the scanned list and download
status in Chrome's local extension storage, on your computer only.

Permissions it uses:

| Permission | Why |
|---|---|
| `scribd.com` site access | Show the “Download this list” button, read list pages, and click Download on document pages |
| `scripting` | Run the scan and click steps in those pages |
| `downloads` | Notice when each file starts, and name it `ListDL/<list>/<title>` |
| `storage` | Remember the list, progress, settings and which documents are already saved |
| `notifications` | Tell you when a run finishes or pauses |

ListDL does not ask for the `tabs` permission. It can open and close its own tabs without
it, and it only needs to see the address of Scribd tabs, which the site access covers.

## Developer mode safety

Loading an unpacked extension is safe if the folder can't be changed by anyone else.
Chrome runs whatever code is in that folder.

1. **Check the code is the published version.** With a git clone, run `git status` (it
   should list no changes) and `git log -1`, and compare the commit with the one on GitHub.
2. **Keep the folder private.** Store it in your own user folder. On macOS or Linux, run
   `chmod -R go-w` on the folder. On Windows, make sure other users don't have write access
   (folder **Properties → Security**).
3. **Review updates before loading them.** After `git pull`, read what changed, then click
   the reload icon on ListDL's card in `chrome://extensions`. Check the card still lists only
   the permissions above.
4. **Check `chrome://extensions` now and then** for any unpacked extension you didn't add.
5. **Optional:** use a separate Chrome profile just for Scribd and ListDL.

Since Chrome 133, turning Developer mode off disables unpacked extensions, so ListDL needs
Developer mode on while you use it
([Chromium extensions announcement](https://groups.google.com/a/chromium.org/g/chromium-extensions/c/cTdMVtxxooY)).

The in-page button is visible to Scribd's own page scripts, so Scribd can tell that ListDL
is installed. Click **×** to hide it on a page, or use the toolbar icon instead.


## Tests

Tests were conducted to determine functionality. With Scribd being paywalled, a mock site was used. `test/mock-server.js` is a fake Scribd-like site. It has a list with “Load more”, a
document with a direct Download link, documents with a *Download → PDF → Download*
dialog, a document without a download option, and a book link. `test/e2e.js` loads the
extension into headless Chromium and checks scanning, downloading, skipping, file naming
and tab cleanup.

```bash
npm install playwright-core   # once
node test/e2e.js              # set CHROME=/path/to/chrome if needed
```
