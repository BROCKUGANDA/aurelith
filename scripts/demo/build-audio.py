"""Stitch breath-grouped TTS phrases into per-scene narration with ffprobe-measured timing."""
import json
import os
import subprocess

ROOT = os.environ.get("DEMO_ROOT") or os.path.join(
    os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
    "artifacts", "demo",
)
PHRASES = os.path.join(ROOT, "audio", "phrases")
SCENES = os.path.join(ROOT, "audio", "scenes")
TMP = os.path.join(ROOT, "tmp", "audio")
os.makedirs(SCENES, exist_ok=True)
os.makedirs(TMP, exist_ok=True)

SCENE_DURATIONS = [15, 20, 25, 20, 20, 20, 20, 20, 15]
BREATH = 0.42
LEAD_IN = 1.0
SCENE_STARTS = []
cursor = 0.0
for duration in SCENE_DURATIONS:
    SCENE_STARTS.append(cursor)
    cursor += duration
TOTAL = cursor


def run(args):
    subprocess.run(args, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def duration_of(path):
    out = subprocess.check_output([
        "ffprobe", "-v", "error", "-show_entries", "format=duration",
        "-of", "default=nw=1:nk=1", path,
    ], text=True)
    return float(out.strip())


jobs = [json.loads(line) for line in open(os.path.join(ROOT, "tmp", "speech", "jobs.jsonl"), encoding="utf-8") if line.strip()]
by_scene = {}
for job in jobs:
    scene = int(job["out"][1:3])
    by_scene.setdefault(scene, []).append(job)

timing = {"totalDuration": TOTAL, "sceneDurations": SCENE_DURATIONS, "sceneStarts": SCENE_STARTS, "scenes": {}}
for scene, entries in sorted(by_scene.items()):
    entries.sort(key=lambda job: job["out"])
    wavs = []
    phrase_meta = []
    t = LEAD_IN
    for job in entries:
        mp3 = os.path.join(PHRASES, job["out"])
        wav = os.path.join(TMP, job["out"].replace(".mp3", ".wav"))
        run(["ffmpeg", "-y", "-i", mp3, "-ar", "48000", "-ac", "1", "-c:a", "pcm_s16le", wav])
        d = duration_of(wav)
        phrase_meta.append({"id": job["out"].replace(".mp3", ""), "text": job["input"], "start": round(t, 3), "duration": round(d, 3)})
        wavs.append((wav, d))
        t += d + BREATH

    silence = os.path.join(TMP, f"breath-{scene}.wav")
    run(["ffmpeg", "-y", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono", "-t", str(BREATH), "-c:a", "pcm_s16le", silence])

    concat_list = os.path.join(TMP, f"concat-{scene}.txt")
    with open(concat_list, "w", encoding="utf-8") as handle:
        for index, (wav, _) in enumerate(wavs):
            handle.write(f"file '{wav.replace(chr(92), '/')}'\n")
            if index < len(wavs) - 1:
                handle.write(f"file '{silence.replace(chr(92), '/')}'\n")

    scene_wav = os.path.join(SCENES, f"s{scene:02d}.wav")
    run(["ffmpeg", "-y", "-f", "concat", "-safe", "0", "-i", concat_list, "-c:a", "pcm_s16le", scene_wav])
    scene_mp3 = os.path.join(SCENES, f"s{scene:02d}.mp3")
    run(["ffmpeg", "-y", "-i", scene_wav, "-c:a", "libmp3lame", "-b:a", "160k", scene_mp3])

    narration_duration = duration_of(scene_mp3)
    timing["scenes"][f"s{scene:02d}"] = {
        "start": SCENE_STARTS[scene - 1],
        "duration": SCENE_DURATIONS[scene - 1],
        "narrationDuration": round(narration_duration, 3),
        "phrases": phrase_meta,
    }
    print(f"s{scene:02d}", "phrases", len(phrase_meta), "narration", round(narration_duration, 2), "slot", SCENE_DURATIONS[scene - 1])

with open(os.path.join(ROOT, "timing.json"), "w", encoding="utf-8") as handle:
    json.dump(timing, handle, indent=2)
print("total", TOTAL)
