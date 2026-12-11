#!/usr/bin/env python3
"""
Solana Token Check — backend.

A tiny stdlib-only server that:
  1. Serves the single-page UI from ./static
  2. Proxies CoinGecko onchain API calls so the API key stays server-side.

Data source:
  - If COINGECKO_API_KEY is set, calls the CoinGecko API
    (https://pro-api.coingecko.com/api/v3/onchain/...) with the
    x-cg-pro-api-key header. This is the production path and works with
    the hackathon Analyst key (500k calls/month, 500 RPM).
  - If no key is set, falls back to the keyless GeckoTerminal public API
    (CoinGecko's onchain data product, same dataset, lower rate limits)
    so the app still runs for local development and public demos.

Run:  python3 server.py            (http://localhost:8000)
      PORT=3000 python3 server.py
"""

import json
import os
import re
import time
import urllib.error
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
STATIC = ROOT / "static"
PORT = int(os.environ.get("PORT", "8000"))
API_KEY = os.environ.get("COINGECKO_API_KEY", "").strip()

CG_BASE = "https://pro-api.coingecko.com/api/v3/onchain"
GT_BASE = "https://api.geckoterminal.com/api/v2"

# Only allow the exact onchain paths this app needs (no open proxy).
ALLOWED = re.compile(
    r"^networks/solana/(tokens/[A-Za-z0-9]{32,44}(/info|/pools)?|trending_pools)$"
)

_cache = {}  # path -> (expires_at, status, body_bytes)
CACHE_TTL = 60  # seconds; keeps us well inside rate limits


def fetch_upstream(path):
    """Fetch one logical onchain path, e.g. networks/solana/tokens/<addr>/info."""
    now = time.time()
    hit = _cache.get(path)
    if hit and hit[0] > now:
        return hit[1], hit[2]

    if API_KEY:
        url = f"{CG_BASE}/{path}"
        headers = {"Accept": "application/json", "x-cg-pro-api-key": API_KEY}
    else:
        url = f"{GT_BASE}/{path}"
        headers = {"Accept": "application/json"}

    status, body = None, b""
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(req, timeout=20) as resp:
                status, body = resp.status, resp.read()
            break
        except urllib.error.HTTPError as e:
            status, body = e.code, e.read()
            if status != 429:
                break
            time.sleep(2 * (attempt + 1))  # back off on rate limit
        except Exception as e:  # network error etc.
            status = 502
            body = json.dumps({"error": f"upstream unreachable: {e}"}).encode()
            break

    if status == 200:
        _cache[path] = (now + CACHE_TTL, status, body)
    return status, body


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(STATIC), **kwargs)

    def log_message(self, fmt, *args):  # keep console quiet
        pass

    def _json(self, status, payload):
        body = payload if isinstance(payload, bytes) else json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/api/health":
            self._json(200, {
                "ok": True,
                "mode": "coingecko-key" if API_KEY else "keyless-proxy",
            })
            return

        if self.path.startswith("/api/cg/"):
            path = self.path[len("/api/cg/"):].split("?", 1)[0]
            if not ALLOWED.match(path):
                self._json(400, {"error": "path not allowed"})
                return
            status, body = fetch_upstream(path)
            self._json(status, body)
            return

        if self.path in ("/", ""):
            self.path = "/index.html"
        super().do_GET()


if __name__ == "__main__":
    mode = "CoinGecko API (key set)" if API_KEY else "keyless GeckoTerminal fallback"
    print(f"Solana Token Check running at http://localhost:{PORT}  [{mode}]")
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
