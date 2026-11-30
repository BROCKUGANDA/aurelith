"""Breath-grouped narration via free Edge neural TTS (OpenAI had no credits)."""
import asyncio
import json
import os

import edge_tts

ROOT = os.environ.get("DEMO_ROOT") or os.path.join(
    os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
    "artifacts", "demo",
)
JOBS = os.path.join(ROOT, "tmp", "speech", "jobs.jsonl")
OUT = os.path.join(ROOT, "audio", "phrases")
VOICE = "en-US-GuyNeural"
RATE = "-6%"


async def main() -> None:
    os.makedirs(OUT, exist_ok=True)
    with open(JOBS, encoding="utf-8") as handle:
        jobs = [json.loads(line) for line in handle if line.strip()]
    for job in jobs:
        target = os.path.join(OUT, job["out"])
        if os.path.exists(target) and os.path.getsize(target) > 0:
            continue
        communicate = edge_tts.Communicate(job["input"], VOICE, rate=RATE)
        await communicate.save(target)
        print("tts", job["out"])


asyncio.run(main())
