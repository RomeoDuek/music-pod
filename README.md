# Pod

An iPod-style browser for your YouTube Music library. Browse by **Artists, Albums, Songs, Playlists, Years and Recently Added**, filter and sort everything. Tapping play opens the song, album or playlist in the **YouTube Music app**.

Pod is a web app (PWA). Install it to your Android home screen and it works like a regular app. Your library lives on the phone, so browsing works offline.

## How it works

```
Your PC                                    Your phone
export_library.py  ──►  library.json  ──►  Pod (Settings → Import)
(reads your YT Music library)                 │
                                               └─ tap ▶ ─► YouTube Music app plays it
```

You can also add songs and albums by hand inside the app (needs a free YouTube API key, see step 4).

---

## 1. Install the app on your phone

1. On your Android phone, open **https://romeoduek.github.io/music-pod/** in Chrome.
2. Open the ⋮ menu and choose **Add to Home screen → Install**.
3. Open **Pod** from the home screen.

## 2. Export your library on your PC (one-time setup)

You need Python 3.10 or newer.

```bash
pip install ytmusicapi
```

### Create `browser.json` (your login for the script)

1. In Chrome on your PC, open https://music.youtube.com and make sure you're signed in.
2. Press **F12** and open the **Network** tab.
3. Click **Library** in YT Music. In the Network filter box, type `browse`.
4. Click a `browse?...` request whose method is **POST**.
5. In **Headers → Request Headers**, turn off "Raw" if it's on, then select everything from `accept: */*` down to the end and copy it. (Firefox: right-click the request → Copy → Copy Request Headers.)
6. In a terminal, in the `export` folder, run:
   ```bash
   ytmusicapi browser
   ```
   Paste the headers, then press **Enter**, then **Ctrl+Z, Enter** on Windows (**Ctrl+D** on Mac/Linux). This creates `browser.json`.

> ⚠️ `browser.json` holds your Google session. Keep it on your PC and never commit or share it. It's already in `.gitignore`. It stays valid for about 2 years unless you sign out of that browser.

### Run the export

```bash
cd export
python export_library.py
```

- The first run looks up every album to get its year, track list and play link, so it can take several minutes for a big library. Later runs reuse `.album_cache.json` and only look up new albums.
- Faster options: `--albums saved` (only albums you saved) or `--albums none` (skip album lookups; fewer years, and albums open as a page instead of playing right away).
- Quick test: `python export_library.py --limit 30`

This creates **`library.json`**.

## 3. Import into Pod

1. Send `library.json` to your phone: Google Drive, Telegram "Saved Messages", WhatsApp to yourself, or a USB cable.
2. In Pod: **Settings → Import library.json / backup** → pick the file.

To refresh later, run the script again and re-import. Re-importing replaces only the synced part. Songs you added by hand, your edits and hidden items are kept.

## 4. (Optional) Add music by hand: YouTube API key

Searching from inside the app uses the official YouTube Data API. It's free: about 100 searches per day.

1. Go to https://console.cloud.google.com/ and create a project (any name).
2. **APIs & Services → Library**, search for **YouTube Data API v3** and click **Enable**.
3. **APIs & Services → Credentials → Create credentials → API key**.
4. Recommended: click the key and under **Application restrictions** choose **Websites**, then add `https://romeoduek.github.io/*`. Under **API restrictions**, choose **YouTube Data API v3**.
5. In Pod: **Settings → YouTube API key** and paste the key.

Then use **Add Music**:
- Search **Songs** or **Albums**, then tap **+** to add a result. Tap a result to preview it in YT Music.
- Or paste a link. In YT Music, use **Share → Copy link** on a song (`watch?v=…`), album or playlist (`playlist?list=…`). Private playlists can't be read with an API key; use the export script for those.

---

## Using Pod

| Action | What it does |
|---|---|
| Tap a song | Plays it in YT Music |
| Tap a song inside an album or playlist | Plays it, then continues with the rest of that album or playlist |
| ▶ Play on an album or playlist | Plays the whole thing |
| Long-press anything | Play, go to album or artist, edit info, hide or remove |
| Filter box, sort menu, chips | On every list |
| A–Z strip on the right | Jump through long lists |
| Shuffle Songs | Opens a random liked song inside your **Likes** list. Tap shuffle in YT Music to shuffle all your likes |
| Settings → Theme | Silver or Black |
| Settings → After a song from Songs | Continue with YT Music radio, or the rest of that song's album |

### Known limits (by design, not bugs)

- **No playback control inside Pod.** Once YT Music opens, it controls the queue. Pod can't show "Now Playing" or skip tracks.
- **Shuffle isn't a true library shuffle.** YT Music has no way to receive a custom queue. Shuffle Songs uses your Likes list, so a true shuffle covers liked songs only.
- **No genres.** YouTube Music has no genre data.
- **The export script uses an unofficial API** (ytmusicapi). If Google changes YT Music, the script may need `pip install -U ytmusicapi`.
- **Recently Added order is approximate** for synced items. It's based on the library order YT Music returns.

## Files

```
index.html, style.css, app.js   the app
sw.js, manifest.webmanifest     offline support and install
icons/                          app icons
export/export_library.py        library export script (runs on your PC)
```
