"""Standard OAuth flow for YouTube upload; prints a URL for the user to approve."""
import http.server
import importlib.util
import json
import os
import secrets
import threading
import urllib.parse

import requests

ROOT = os.environ.get("DEMO_ROOT") or os.path.join(
    os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
    "artifacts", "demo",
)
spec = importlib.util.spec_from_file_location("youtube_upload", os.path.join(ROOT, "youtube-upload.py"))
yt = importlib.util.module_from_spec(spec)
spec.loader.exec_module(yt)

CODE_FILE = os.path.join(ROOT, "tmp", "youtube-code.json")
REDIRECT = "http://localhost:8080/callback"
state = secrets.token_urlsafe(16)
params = {
    "client_id": yt.CLIENT_ID,
    "redirect_uri": REDIRECT,
    "response_type": "code",
    "scope": yt.SCOPE,
    "access_type": "offline",
    "prompt": "consent",
    "state": state,
}
url = "https://accounts.google.com/o/oauth2/v2/auth?" + urllib.parse.urlencode(params)
print("AUTH_URL=" + url, flush=True)

server = http.server.HTTPServer(("127.0.0.1", 8080), None)


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        query = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        code = query.get("code", [""])[0]
        os.makedirs(os.path.dirname(CODE_FILE), exist_ok=True)
        with open(CODE_FILE, "w", encoding="utf-8") as handle:
            json.dump({"code": code, "state": query.get("state", [""])[0]}, handle)
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.end_headers()
        self.wfile.write(b"<h1>AURELITH</h1><p>You can close this window and return to the chat.</p>")
        threading.Thread(target=server.shutdown, daemon=True).start()

    def log_message(self, *_args):
        return


server.RequestHandlerClass = Handler
server.serve_forever()

data = json.load(open(CODE_FILE, encoding="utf-8"))
if data["state"] != state or not data["code"]:
    raise SystemExit("oauth_state_mismatch")
token = requests.post("https://oauth2.googleapis.com/token", data={
    "client_id": yt.CLIENT_ID,
    "client_secret": yt.CLIENT_SECRET,
    "code": data["code"],
    "grant_type": "authorization_code",
    "redirect_uri": REDIRECT,
}, timeout=60)
token.raise_for_status()
print("oauth ok", flush=True)
yt.upload(token.json()["access_token"])
