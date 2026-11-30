"""Publish the demo video with Google device-code consent (no stored refresh token)."""
import json
import os
import sys
import time

import requests

ROOT = os.environ.get("DEMO_ROOT") or os.path.join(
    os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
    "artifacts", "demo",
)
VIDEO = os.path.join(ROOT, "aurelith-demo.mp4")
STATE = os.path.join(ROOT, "tmp", "youtube-device.json")
CLIENT_ID = "602853298120-is6hbukiuk8g0l9bupbradq0vf6uo3ds.apps.googleusercontent.com"
CLIENT_SECRET = open(r"D:\access and keys\youtube client id.txt", encoding="utf-8", errors="ignore").read().splitlines()[4].strip()
SCOPE = "https://www.googleapis.com/auth/youtube.upload"
DEVICE_URL = "https://oauth2.googleapis.com/device/code"
TOKEN_URL = "https://oauth2.googleapis.com/token"


def start_device_flow():
    response = requests.post(DEVICE_URL, data={
        "client_id": CLIENT_ID,
        "scope": SCOPE,
    }, timeout=30)
    response.raise_for_status()
    data = response.json()
    os.makedirs(os.path.dirname(STATE), exist_ok=True)
    with open(STATE, "w", encoding="utf-8") as handle:
        json.dump(data, handle)
    print("verification_url:", data["verification_url"])
    print("user_code:", data["user_code"])
    print("expires_in:", data["expires_in"])


def get_token():
    device = json.load(open(STATE, encoding="utf-8"))
    interval = device.get("interval", 5)
    deadline = time.time() + device["expires_in"]
    while time.time() < deadline:
        response = requests.post(TOKEN_URL, data={
            "client_id": CLIENT_ID,
            "client_secret": CLIENT_SECRET,
            "device_code": device["device_code"],
            "grant_type": "urn:ietf:params:oauth:grant-type:device_code",
        }, timeout=30)
        payload = response.json()
        if response.ok:
            return payload["access_token"]
        if payload.get("error") == "authorization_pending":
            time.sleep(interval)
            continue
        if payload.get("error") == "slow_down":
            interval += 5
            time.sleep(interval)
            continue
        raise SystemExit("oauth_error: " + str(payload.get("error")))
    raise SystemExit("oauth_expired")


def upload(access_token):
    metadata = {
        "snippet": {
            "title": "AURELITH — Hybrid intelligence with execution boundaries",
            "description": (
                "AURELITH demo for the Firebase #BuildHybridAI 2026 hackathon. "
                "Real hosted and local-first screens, honest capability states, and "
                "breath-paced AI-generated narration. Source: github.com/BROCKUGANDA/aurelith "
                "Hosted: aurelith.aiazimara.com"
            ),
            "tags": ["Firebase", "AI Logic", "hybrid inference", "Gemini Nano", "AURELITH"],
            "defaultLanguage": "en",
            "defaultAudioLanguage": "en",
        },
        "status": {"privacyStatus": "unlisted", "embeddable": True, "publicStatsViewable": False},
    }
    headers = {"Authorization": f"Bearer {access_token}", "Content-Type": "application/json; charset=UTF-8"}
    init = requests.post(
        "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
        headers=headers,
        data=json.dumps(metadata),
        timeout=60,
    )
    init.raise_for_status()
    location = init.headers["Location"]
    size = os.path.getsize(VIDEO)
    with open(VIDEO, "rb") as handle:
        put = requests.put(
            location,
            data=handle,
            headers={"Content-Type": "video/mp4", "Content-Length": str(size), "Authorization": f"Bearer {access_token}"},
            timeout=600,
        )
    put.raise_for_status()
    video_id = put.json().get("id")
    print("video_id:", video_id)
    print("url:", "https://www.youtube.com/watch?v=" + str(video_id))


if __name__ == "__main__":
    command = sys.argv[1] if len(sys.argv) > 1 else "device"
    if command == "device":
        start_device_flow()
    elif command == "upload":
        upload(get_token())
    else:
        raise SystemExit("usage: youtube-upload.py device|upload")
