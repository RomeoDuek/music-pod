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

## 2. Fill your library on your PC

You need Python 3.10 or newer. Open **PowerShell** (not the Python prompt — if you see `>>>`, type `exit()` first):

```powershell
mkdir $HOME\pod-export; cd $HOME\pod-export
pip install ytmusicapi
curl.exe -O https://raw.githubusercontent.com/RomeoDuek/music-pod/main/export/export_library.py
curl.exe -O https://raw.githubusercontent.com/RomeoDuek/music-pod/main/export/make_auth.py
```

There are two sources. Use either one, or both.

### Option A — a list of artists you like (no login needed)

Create `artists.txt` in the same folder, one artist per line, in Hebrew or English:

```
Arik Einstein
שלמה ארצי
Radiohead
# lines starting with # are ignored
```

Then run:

```powershell
python export_library.py
```

You get every album by each listed artist, with years, track lists and covers. Add `--singles` to include singles and EPs too. Check the output: if a name matched the wrong artist, the script prints `(matched '…' — check it's the right one)`. Write the name exactly as YT Music shows it.

### Option B — your actual YT Music library (likes, saved albums, playlists)

This needs your login, once:

1. In Chrome, open https://music.youtube.com while signed in and press **F12** → **Network**.
2. Type `browse` in the filter box and click **Library** in YT Music.
3. Right-click the `browse?prettyPrint=false` request → **Copy** → **Copy as cURL (bash)**.
4. Run `python make_auth.py`. It reads the clipboard and creates `browser.json`.
5. Run `python export_library.py`.

> ⚠️ `browser.json` holds your Google session. Keep it on your PC and never share it or screenshots of those headers. It's already in `.gitignore`.

With both `browser.json` and `artists.txt` present, one run exports both. Use `--no-library` to export only the artist list.

### Speed options

- The first run looks up every album, so it can take a few minutes. Later runs reuse `.album_cache.json`.
- `--albums saved` or `--albums none` make it faster, but you get fewer years and fewer play-album links.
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

## Playlists & sync to YouTube Music

Build playlists in Pod: **Music → Playlists → ＋ New playlist**, then long-press any song or album → **Add to playlist…**. Tap **⟳ Sync** in a playlist to create it on your YouTube account. It then shows up in **YT Music → Library → Playlists**, and **▶ Play** in Pod plays it there.

### One-time setup (about 10 minutes, phone or computer)

Google requires every app that edits your playlists to have its own "Client ID". It's free:

1. Open https://console.cloud.google.com/ and create a project (top bar → **New project** → name it `Pod`).
2. **APIs & Services → Library**, search for **YouTube Data API v3**, then **Enable**.
3. **Google Auth Platform → Branding** (or "OAuth consent screen"): App name `Pod`, your email as the support and developer contact, then **Save**.
4. **Audience**: leave it as **External / Testing**, and under **Test users** add your own Gmail address.
5. **Clients → Create client** → type **Web application**:
   - **Authorized JavaScript origins:** `https://romeoduek.github.io`
   - **Authorized redirect URIs:** `https://romeoduek.github.io/music-pod/`
   - **Create**, then copy the **Client ID** (it ends with `.apps.googleusercontent.com`).
6. In Pod: **Settings → Google Client ID** → paste it.

On the first sync, Google shows a "Google hasn't verified this app" warning, because the app is yours and in testing mode. Tap **Continue**.

### Limits

- YouTube allows about **190 added songs per day** per project. A bigger sync stops politely and continues from the same point when you tap Sync the next day.
- Sign-in lasts about an hour. After that, Pod sends you to Google again for one tap.
- Changing song order inside Pod isn't sent to YT Music. New songs are added at the end. Removed songs are removed there too.
- Playlists are created as **private**.

## Using Pod

| Action | What it does |
|---|---|
| Tap a song | Plays it in YT Music |
| Tap a song inside an album or playlist | Plays it, then continues with the rest of that album or playlist |
| ▶ Play on an album or playlist | Plays the whole thing |
| Long-press anything | Play, go to album or artist, edit info, hide or remove |
| Filter box, sort menu, chips | On every list |
| A–Z strip on the right | Jump through long lists |
| ⤮ Shuffle on an artist | Opens YT Music's own shuffle of that artist (artists from artists.txt) |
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
