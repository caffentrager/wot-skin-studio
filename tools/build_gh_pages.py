"""Sync static assets into docs/ for zero-server GitHub Pages deployment."""

from __future__ import annotations

import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
STATIC = ROOT / "static"
DOCS = ROOT / "docs"


def build_gh_pages() -> None:
    if DOCS.exists():
        shutil.rmtree(DOCS)
    DOCS.mkdir(parents=True, exist_ok=True)

    # Disable Jekyll so paths and ES modules are served verbatim
    (DOCS / ".nojekyll").write_text("", encoding="utf-8")

    # Root index.html + 404.html fallback + LICENSE
    index_src = STATIC / "index.html"
    shutil.copy2(index_src, DOCS / "index.html")
    shutil.copy2(index_src, DOCS / "404.html")
    license_src = ROOT / "LICENSE"
    if license_src.exists():
        shutil.copy2(license_src, DOCS / "LICENSE")

    # Copy static/ (css, js, web_wot, vendor) excluding duplicate index.html
    dest_static = DOCS / "static"
    shutil.copytree(
        STATIC,
        dest_static,
        ignore=shutil.ignore_patterns("index.html", "*.map", "__pycache__"),
    )

    total_files = sum(1 for p in DOCS.rglob("*") if p.is_file())
    total_kb = sum(p.stat().st_size for p in DOCS.rglob("*") if p.is_file()) / 1024.0
    print(f"[build_gh_pages] Built {DOCS} ({total_files} files, {total_kb:.1f} KB)")


if __name__ == "__main__":
    build_gh_pages()
