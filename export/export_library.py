#!/usr/bin/env python3
"""
Export your YouTube Music library to library.json for the Pod app.

Setup (once):
    pip install ytmusicapi
    python make_auth.py         # optional: your login, creates browser.json (see README)

Artists you like: put one name per line in artists.txt next to this script.
That part needs no login — with only artists.txt you get all their albums.

Run:
    python export_library.py                     # full export -> library.json
    python export_library.py --albums saved      # only fetch details for albums you saved (faster)
    python export_library.py --albums none       # skip album lookups entirely (fastest, fewer years)
    python export_library.py --limit 50          # quick test run
    python export_library.py --singles           # also add singles & EPs of artists.txt artists
    python export_library.py --no-library        # only artists.txt, even if browser.json exists

Album details are cached in .album_cache.json, so later runs only look up new albums.
"""
import argparse
import datetime as dt
import json
import os
import re
import sys
import time

try:
    from ytmusicapi import YTMusic
except ImportError:
    sys.exit("ytmusicapi is not installed. Run:  pip install ytmusicapi")

SKIP_PLAYLISTS = {"LM", "SE"}  # Liked Music (exported as liked songs) and Episodes for Later


def log(*a):
    print(*a, flush=True)


def best_thumb(thumbs, size=300):
    if not thumbs:
        return None
    url = max(thumbs, key=lambda t: (t.get("width") or 0))["url"]
    # googleusercontent URLs can be resized in place
    return re.sub(r"=w\d+-h\d+[^&?/]*$", f"=w{size}-h{size}-l90-rj", url)


def names(artists):
    return [a.get("name") for a in (artists or []) if a and a.get("name")]


def ids(artists):
    return [a.get("id") for a in (artists or []) if a and a.get("name")]


def year_of(v):
    try:
        return int(str(v)[:4]) if v else None
    except ValueError:
        return None


def fetch_all(label, fn, *args, limit=None, **kw):
    log(f"• {label}…")
    try:
        res = fn(*args, limit=limit, **kw)
    except TypeError:
        res = fn(*args, limit=limit or 100000, **kw)
    except Exception as e:  # keep going if one section fails
        log(f"  ! {label} failed: {e}")
        return []
    if isinstance(res, dict):
        res = res.get("tracks", [])
    log(f"  {len(res)} found")
    return res or []


class Exporter:
    def __init__(self, yt, limit, album_mode, cache_path, delay):
        self.yt, self.limit, self.album_mode, self.delay = yt, limit, album_mode, delay
        self.cache_path = cache_path
        self.cache = {}
        if os.path.exists(cache_path):
            try:
                with open(cache_path, encoding="utf-8") as f:
                    self.cache = json.load(f)
            except Exception:
                self.cache = {}
        self.songs, self.albums, self.artists, self.playlists = {}, {}, {}, []

    # ---------- songs ----------
    def add_track(self, t, rank=None, **flags):
        vid = t.get("videoId")
        if not vid:
            return None
        album = t.get("album") or {}
        s = self.songs.get(vid)
        if s is None:
            s = {
                "id": vid,
                "title": t.get("title") or "Untitled",
                "artists": names(t.get("artists")) or ["Unknown Artist"],
                "artistIds": ids(t.get("artists")),
                "album": album.get("name"),
                "albumId": album.get("id"),
                "duration": t.get("duration_seconds"),
                "thumb": best_thumb(t.get("thumbnails"), 226),
            }
            self.songs[vid] = s
        if rank is not None and (s.get("rank") is None or rank < s["rank"]):
            s["rank"] = rank
        for k, v in flags.items():
            if v:
                s[k] = True
        if t.get("trackNumber") and not s.get("track"):
            s["track"] = t["trackNumber"]
        return s

    # ---------- albums ----------
    def album_details(self, browse_id):
        if browse_id in self.cache:
            return self.cache[browse_id]
        try:
            a = self.yt.get_album(browse_id)
        except Exception as e:
            log(f"  ! album {browse_id}: {e}")
            return None
        slim = {
            "title": a.get("title"),
            "type": a.get("type"),
            "artists": names(a.get("artists")),
            "artistIds": ids(a.get("artists")),
            "year": year_of(a.get("year")),
            "playlistId": a.get("audioPlaylistId"),
            "thumb": best_thumb(a.get("thumbnails")),
            "tracks": [
                {
                    "videoId": t.get("videoId"),
                    "title": t.get("title"),
                    "artists": t.get("artists"),
                    "duration_seconds": t.get("duration_seconds"),
                    "trackNumber": t.get("trackNumber") or (i + 1),
                    "thumbnails": t.get("thumbnails"),
                }
                for i, t in enumerate(a.get("tracks") or [])
                if t.get("videoId") and t.get("isAvailable", True) is not False
            ],
        }
        # The album page can list different video ids than the album's own playlist, and YT Music plays the
        # playlist. Take the tracks from the playlist so "play this song, then the rest of the album" works.
        pid = slim["playlistId"]
        if pid:
            try:
                pl = self.yt.get_playlist(pid, limit=None)
                ptracks = [t for t in (pl.get("tracks") or []) if t.get("videoId")]
                if ptracks:
                    slim["tracks"] = [
                        {
                            "videoId": t["videoId"],
                            "title": t.get("title"),
                            "artists": t.get("artists"),
                            "duration_seconds": t.get("duration_seconds"),
                            "trackNumber": i + 1,
                            "thumbnails": t.get("thumbnails"),
                        }
                        for i, t in enumerate(ptracks)
                    ]
            except Exception as e:
                log(f"  ! album playlist {pid}: {e} (keeping the album page's track list)")
        self.cache[browse_id] = slim
        time.sleep(self.delay)
        return slim

    def save_cache(self):
        with open(self.cache_path, "w", encoding="utf-8") as f:
            json.dump(self.cache, f, ensure_ascii=False)

    # ---------- artists by name (works without logging in) ----------
    def add_artists_by_name(self, artist_names, singles, start_rank=0):
        yt = self.yt
        rank = start_rank
        log(f"• Artists from your list: {len(artist_names)}")
        for name in artist_names:
            try:
                hits = yt.search(name, filter="artists", limit=5)
            except Exception as e:
                log(f"  ! search '{name}': {e}")
                continue
            hits = [h for h in hits if h.get("browseId")]
            if not hits:
                log(f"  ? '{name}': not found on YouTube Music")
                continue
            exact = [h for h in hits if (h.get("artist") or "").strip().lower() == name.strip().lower()]
            hit = (exact or hits)[0]
            try:
                art = yt.get_artist(hit["browseId"])
            except Exception as e:
                log(f"  ! '{name}': {e}")
                continue
            yt_name = art.get("name") or hit.get("artist") or name
            note = "" if yt_name.strip().lower() == name.strip().lower() else f"  (matched '{yt_name}' — check it's the right one)"
            real = name.strip()  # show the name the way you wrote it
            self.artists[real.strip().lower()] = {
                "id": hit["browseId"], "name": real, "thumb": best_thumb(art.get("thumbnails")),
                "subscribed": True, "shuffleId": art.get("shuffleId"), "radioId": art.get("radioId"),
            }
            # Top songs: YT Music's own "popular" playlist for the artist + its first tracks
            top = art.get("songs") or {}
            top_id = top.get("browseId") or ""
            if top_id.startswith("VL"):
                top_id = top_id[2:]
            top_tracks = []
            top_items = top.get("results") or []
            if top_id:  # same id mismatch as albums: use the playlist's own tracks
                try:
                    top_items = (yt.get_playlist(top_id, limit=10).get("tracks") or [])[:10] or top_items
                except Exception as e:
                    log(f"  ! top songs for {name}: {e}")
            for t in top_items:
                tr = self.add_track(t, fromTop=True)
                if tr:
                    top_tracks.append(tr["id"])
            self.artists[real.strip().lower()].update({"topSongsId": top_id or None, "top": top_tracks})
            releases = []
            for kind in (("albums", "singles") if singles else ("albums",)):
                sec = art.get(kind) or {}
                items = sec.get("results") or []
                if sec.get("params") and sec.get("browseId"):
                    try:
                        items = yt.get_artist_albums(sec["browseId"], sec["params"], limit=None) or items
                    except Exception as e:
                        log(f"  ! full {kind} list for {real}: {e} (using the short list)")
                releases += items
                time.sleep(self.delay)
            added = 0
            for r in releases:
                bid = r.get("browseId")
                if not bid or bid in self.albums:
                    continue
                self.albums[bid] = {
                    "id": bid, "playlistId": r.get("audioPlaylistId") or r.get("playlistId"),
                    "title": r.get("title"), "type": r.get("type"),
                    "artists": [real], "artistIds": [hit["browseId"]],
                    "year": year_of(r.get("year")), "thumb": best_thumb(r.get("thumbnails")),
                    "rank": rank, "saved": True, "tracks": [], "listedArtist": True,
                }
                rank += 1
                added += 1
            log(f"  {real}: {added} releases{note}")
            time.sleep(self.delay)

    # ---------- run ----------
    def run(self, library=True, artist_names=(), singles=False):
        L = self.limit
        yt = self.yt

        lib_songs = fetch_all("Library songs", yt.get_library_songs, limit=L, order="recently_added") if library else []
        for i, t in enumerate(lib_songs):
            self.add_track(t, rank=i, inLibrary=True)

        liked = fetch_all("Liked songs", yt.get_liked_songs, limit=L) if library else []
        for i, t in enumerate(liked):
            self.add_track(t, rank=i, liked=True)

        lib_albums = fetch_all("Saved albums", yt.get_library_albums, limit=L, order="recently_added") if library else []
        for i, a in enumerate(lib_albums):
            bid = a.get("browseId")
            if not bid:
                continue
            self.albums[bid] = {
                "id": bid,
                "playlistId": a.get("playlistId"),
                "title": a.get("title"),
                "type": a.get("type"),
                "artists": names(a.get("artists")),
                "artistIds": ids(a.get("artists")),
                "year": year_of(a.get("year")),
                "thumb": best_thumb(a.get("thumbnails")),
                "rank": i,
                "saved": True,
                "tracks": [],
            }

        # Artists you listed by name: all their albums (and optionally singles/EPs)
        if artist_names:
            self.add_artists_by_name(artist_names, singles, start_rank=len(self.albums))

        # Albums referenced by songs but not saved
        for s in self.songs.values():
            bid = s.get("albumId")
            if bid and bid not in self.albums:
                self.albums[bid] = {"id": bid, "title": s.get("album"), "artists": [s["artists"][0]],
                                    "thumb": s.get("thumb"), "rank": s.get("rank"), "saved": False, "tracks": []}

        # Album details: year, playlist id (for "play album") and the full track list
        targets = []
        if self.album_mode == "all":
            targets = list(self.albums)
        elif self.album_mode == "saved":
            targets = [k for k, a in self.albums.items() if a["saved"]]
        if targets:
            todo = [k for k in targets if k not in self.cache]
            log(f"• Album details: {len(targets)} albums ({len(todo)} new, {len(targets) - len(todo)} cached)")
            for n, bid in enumerate(targets, 1):
                if bid not in self.cache and n % 10 == 0:
                    log(f"  {n}/{len(targets)}")
                d = self.album_details(bid)
                if n % 25 == 0:
                    self.save_cache()
                if not d:
                    continue
                a = self.albums[bid]
                for k in ("title", "type", "year", "playlistId", "thumb"):
                    if d.get(k) and not a.get(k):
                        a[k] = d[k]
                if d.get("artists") and not a.get("listedArtist"):
                    a["artists"], a["artistIds"] = d["artists"], d.get("artistIds", [])
                track_ids = []
                for t in d["tracks"]:
                    s = self.add_track({**t, "album": {"name": a["title"], "id": bid}},
                                       rank=a.get("rank"), fromAlbum=a["saved"])
                    if s:
                        s["track"] = t.get("trackNumber")
                        if not s.get("albumId"):
                            s["albumId"], s["album"] = bid, a["title"]
                        track_ids.append(s["id"])
                a["tracks"] = track_ids
            self.save_cache()

        # Years and album art onto songs
        for s in self.songs.values():
            a = self.albums.get(s.get("albumId"))
            if a:
                if a.get("year"):
                    s["year"] = a["year"]
                if not s.get("thumb"):
                    s["thumb"] = a.get("thumb")

        # Artists
        for label, fn in ((("Library artists", yt.get_library_artists), ("Subscriptions", yt.get_library_subscriptions)) if library else ()):
            for a in fetch_all(label, fn, limit=L):
                name = a.get("artist") or a.get("title")
                if not name:
                    continue
                key = name.strip().lower()
                cur = self.artists.setdefault(key, {"id": a.get("browseId"), "name": name, "thumb": best_thumb(a.get("thumbnails"))})
                if fn == yt.get_library_subscriptions:
                    cur["subscribed"] = True

        # Playlists
        pls = fetch_all("Playlists", yt.get_library_playlists, limit=L) if library else []
        for i, p in enumerate(pls):
            pid = p.get("playlistId")
            if not pid or pid in SKIP_PLAYLISTS:
                continue
            log(f"  playlist: {p.get('title')}")
            try:
                full = yt.get_playlist(pid, limit=L)
            except TypeError:
                full = yt.get_playlist(pid, limit=L or 100000)
            except Exception as e:
                log(f"  ! {e}")
                full = {"tracks": []}
            track_ids = []
            for t in full.get("tracks") or []:
                s = self.add_track(t, fromPlaylist=True)
                if s:
                    track_ids.append(s["id"])
            self.playlists.append({"id": pid, "title": p.get("title"), "thumb": best_thumb(p.get("thumbnails")),
                                   "count": len(track_ids), "tracks": track_ids, "rank": i})
            time.sleep(self.delay)

        return {
            "format": "pod-library",
            "version": 1,
            "exportedAt": dt.datetime.now(dt.timezone.utc).isoformat(),
            "songs": list(self.songs.values()),
            "albums": list(self.albums.values()),
            "artists": list(self.artists.values()),
            "playlists": self.playlists,
        }


def main():
    ap = argparse.ArgumentParser(description="Export YouTube Music library for the Pod app")
    ap.add_argument("--auth", default="browser.json", help="ytmusicapi auth file (default: browser.json)")
    ap.add_argument("--out", default="library.json", help="output file (default: library.json)")
    ap.add_argument("--albums", choices=["all", "saved", "none"], default="all",
                    help="which albums to look up for year/track list/play link (default: all)")
    ap.add_argument("--limit", type=int, default=None, help="max items per section (for testing)")
    ap.add_argument("--delay", type=float, default=0.15, help="pause between lookups in seconds")
    ap.add_argument("--artists", default=None,
                    help="text file with one artist name per line (default: artists.txt if it exists)")
    ap.add_argument("--singles", action="store_true", help="also add singles & EPs of listed artists")
    ap.add_argument("--no-library", action="store_true", help="skip your YT Music library, only use artists.txt")
    ap.add_argument("--location", default=os.environ.get("YTM_LOCATION", "IL"),
                    help="country code whose YT Music catalogue to use (default IL); empty for the server's own")
    args = ap.parse_args()

    artists_file = args.artists or ("artists.txt" if os.path.exists("artists.txt") else None)
    artist_names = []
    if artists_file:
        if not os.path.exists(artists_file):
            sys.exit(f"Artist list '{artists_file}' not found.")
        with open(artists_file, encoding="utf-8-sig") as f:
            for line in f:
                line = line.split("#", 1)[0].strip()
                if line and line.lower() not in {n.lower() for n in artist_names}:
                    artist_names.append(line)

    use_library = not args.no_library and os.path.exists(args.auth)
    if not use_library and not artist_names:
        sys.exit(f"Nothing to export: no '{args.auth}' (your login) and no artists.txt.\n"
                 "Either create artists.txt with one artist per line, or set up browser.json (see README).")
    if use_library:
        yt = YTMusic(args.auth)
    else:
        log("• No login file — exporting only the artists from your list (no library, likes or playlists).")
        # Ask for the country you listen from: track ids differ between regions, and a song id from
        # another region isn't found inside your album playlist (YT Music then starts the album from track 1).
        yt = YTMusic(location=args.location) if args.location else YTMusic()

    here = os.path.dirname(os.path.abspath(args.out))
    ex = Exporter(yt, args.limit, args.albums, os.path.join(here, ".album_cache.json"), args.delay)
    data = ex.run(library=use_library, artist_names=artist_names, singles=args.singles)
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, separators=(",", ":"))
    size = os.path.getsize(args.out) / 1024
    log(f"\n✓ Wrote {args.out} ({size:,.0f} KB): {len(data['songs'])} songs, {len(data['albums'])} albums, "
        f"{len(data['artists'])} artists, {len(data['playlists'])} playlists")
    log("Send it to your phone (Drive, Telegram, cable…) and import it in Pod → Settings.")


if __name__ == "__main__":
    main()
