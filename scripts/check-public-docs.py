"""Check tracked public docs for leaked local references and broken relative links."""
import re
import subprocess
from pathlib import Path
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parents[1]
PRIVATE = (
    r"/(?:home|Users|root)/|~/(?:\.paseo|\.gro[a-z]+)\b|"
    r"\b(?:wks|prj|srv)_[a-z0-9]{10,}\b|"
    r"\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b|"
    r"https?://(?:localhost|127\.0\.0\.1|[^/\s]+\.(?:local|internal))[:/\s]|"
    r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|"
    r"\b(?:gh[pousr]_|github_pat_|sk-)[a-zA-Z0-9_-]{25,}\b"
)
LINKS = {
    ".md": re.compile(r"\]\(([^)\s]+)\)"),
    ".html": re.compile(r'\b(?:src|href)="([^"]+)"'),
}
paths = subprocess.check_output(
    ["git", "ls-files", "-z", "--cached"], cwd=ROOT
)
tracked = {ROOT / raw.decode() for raw in paths.split(b"\0") if raw}
public_paths = tracked | {
    parent for path in tracked for parent in path.parents if parent.is_relative_to(ROOT)
}
failures = set()
for path in tracked:
    if path.suffix not in {".md", ".html"} or not path.is_file():
        continue
    for n, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        where = f"{path.relative_to(ROOT)}:{n}"
        if re.search(PRIVATE, line, re.I):
            failures.add(f"{where}: private reference or credential pattern")
        for match in LINKS[path.suffix].finditer(line):
            url = urlsplit(match[1])
            if url.scheme or url.netloc or not url.path:
                continue
            target = (path.parent / unquote(url.path)).resolve()
            if target not in public_paths or not target.exists():
                failures.add(f"{where}: relative link target is missing or not tracked")
if failures:
    raise SystemExit("\n".join(sorted(failures)))
print("Public docs: relative links and local reference checks passed")
