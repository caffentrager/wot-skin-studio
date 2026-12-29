"""Launch WoT 3D Decal Skin Studio locally."""

from __future__ import annotations

import argparse
import threading
import time
import webbrowser

import uvicorn


def main() -> None:
    parser = argparse.ArgumentParser(description="WoT 3D Decal Skin Studio")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()

    url = f"http://{args.host}:{args.port}"
    if not args.no_browser:
        def _open() -> None:
            time.sleep(1.2)
            webbrowser.open(url)
        threading.Thread(target=_open, daemon=True).start()

    print(f"[WoT Skin Studio] Starting server at {url}")
    uvicorn.run("backend.server:app", host=args.host, port=args.port, log_level="info")


if __name__ == "__main__":
    main()
