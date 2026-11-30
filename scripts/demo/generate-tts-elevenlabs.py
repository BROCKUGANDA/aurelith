"""Breath-grouped narration via ElevenLabs (free Edge TTS blocked, OpenAI out of credits)."""
import json
import os
import time

import requests

ROOT = os.environ.get("DEMO_ROOT") or os.path.join(
    os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
    "artifacts", "demo",
)
JOBS = os.path.join(ROOT, "tmp", "speech", "jobs.jsonl")
OUT = os.path.join(ROOT, "audio", "phrases")
VOICE_ID = "EXAVITQu4vr4xnSDxMaL"  # Sarah - Mature, Reassuring, Confident
MODEL = "eleven_turbo_v2_5"

raw = open(r"D:\access and keys\Elevenlabs.txt", encoding="utf-8", errors="ignore").read()
key = ""
for line in raw.splitlines():
    line = line.strip()
    if not line:
        continue
    if ":" in line or "=" in line:
        sep = ":" if ":" in line else "="
        label, value = line.split(sep, 1)
        if "key" in label.lower() or "token" in label.lower():
            key = value.strip().strip('"').strip("'")
    elif len(line) > 20:
        key = line
if not key:
    raise SystemExit("No ElevenLabs key found")

os.makedirs(OUT, exist_ok=True)
jobs = [json.loads(line) for line in open(JOBS, encoding="utf-8") if line.strip()]
for job in jobs:
    target = os.path.join(OUT, job["out"])
    if os.path.exists(target) and os.path.getsize(target) > 0:
        continue
    payload = {
        "text": job["input"],
        "model_id": MODEL,
        "voice_settings": {"stability": 0.55, "similarity_boost": 0.75, "style": 0.15},
    }
    for attempt in range(4):
        response = requests.post(
            f"https://api.elevenlabs.io/v1/text-to-speech/{VOICE_ID}",
            headers={"xi-api-key": key, "Accept": "audio/mpeg", "Content-Type": "application/json"},
            json=payload,
            timeout=60,
        )
        if response.ok:
            with open(target, "wb") as handle:
                handle.write(response.content)
            print("tts", job["out"], len(response.content))
            break
        if response.status_code == 429:
            time.sleep(12 * (attempt + 1))
            continue
        print("failed", job["out"], response.status_code, response.text[:120])
        break
    else:
        print("rate_limited", job["out"])
    time.sleep(0.7)
