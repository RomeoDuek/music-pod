#!/usr/bin/env python3
"""
Create browser.json for export_library.py from a "Copy as cURL (bash)" of a YT Music request.

1. Chrome on music.youtube.com -> F12 -> Network -> filter "browse" -> click Library
2. Right-click the  browse?prettyPrint=false  request -> Copy -> Copy as cURL (bash)
3. Run:  python make_auth.py
   (it reads the clipboard; if that fails it asks you to paste, then Enter, Ctrl+Z, Enter)
"""
import shlex
import sys

try:
    from ytmusicapi.auth.browser import setup_browser
except ImportError:
    sys.exit("ytmusicapi is not installed. Run:  pip install ytmusicapi")


def read_clipboard():
    try:
        import tkinter
        r = tkinter.Tk()
        r.withdraw()
        text = r.clipboard_get()
        r.destroy()
        return text
    except Exception:
        return ""


def read_pasted():
    print("Paste the copied cURL command, then press Enter, Ctrl+Z, Enter (Mac/Linux: Ctrl+D):")
    lines = []
    while True:
        try:
            lines.append(input())
        except EOFError:
            break
    return "\n".join(lines)


def curl_to_headers(text):
    text = text.replace("\\\r\n", " ").replace("\\\n", " ").strip()
    if text.lower().startswith("curl ^") or " ^\"" in text:
        sys.exit("That looks like 'Copy as cURL (cmd)'. Please use 'Copy as cURL (bash)' instead.")
    tokens = shlex.split(text)
    headers = []
    i = 0
    while i < len(tokens):
        t = tokens[i]
        if t in ("-H", "--header") and i + 1 < len(tokens):
            headers.append(tokens[i + 1]); i += 2; continue
        if t in ("-b", "--cookie") and i + 1 < len(tokens):
            headers.append("cookie: " + tokens[i + 1]); i += 2; continue
        i += 1
    return headers


def main():
    text = read_clipboard()
    if "curl" not in text[:20].lower():
        text = read_pasted()
    if "curl" not in text[:20].lower():
        sys.exit("No cURL command found. Copy it with: right-click the request -> Copy -> Copy as cURL (bash)")
    headers = curl_to_headers(text)
    names = {h.split(":", 1)[0].strip().lower() for h in headers}
    for need in ("cookie", "x-goog-authuser"):
        if need not in names:
            sys.exit(f"The copied request has no '{need}' header. Copy a POST 'browse' request while signed in.")
    setup_browser("browser.json", "\n".join(headers))
    print("✓ browser.json created. Now run:  python export_library.py")


if __name__ == "__main__":
    main()
