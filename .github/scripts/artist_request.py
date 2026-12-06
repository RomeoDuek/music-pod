"""Apply an 'add-artist: Name' / 'remove-artist: Name' issue title to artists.txt."""
import os, re, sys

title = os.environ.get("TITLE", "")
m = re.match(r"^\s*(add|remove)-artist:\s*(.+?)\s*$", title, re.I)
if not m:
    sys.exit("Not an artist request")
action, name = m.group(1).lower(), m.group(2)
name = re.sub(r"[\x00-\x1f\x7f]", "", name).strip()[:100]
if not name:
    sys.exit("Empty name")

path = "artists.txt"
lines = open(path, encoding="utf-8").read().splitlines() if os.path.exists(path) else []
key = name.casefold()
present = any(l.strip().casefold() == key for l in lines if not l.strip().startswith("#"))

if action == "add":
    if present:
        print(f"'{name}' is already listed")
    else:
        lines.append(name)
        print(f"Added '{name}'")
else:
    before = len(lines)
    lines = [l for l in lines if l.strip().startswith("#") or l.strip().casefold() != key]
    print(f"Removed '{name}'" if len(lines) < before else f"'{name}' was not listed")

with open(path, "w", encoding="utf-8") as f:
    f.write("\n".join(lines) + "\n")
