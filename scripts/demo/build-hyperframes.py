"""Generate the editable HyperFrames project from captured screens + timed narration."""
import json
import os
import shutil

ROOT = os.environ.get("DEMO_ROOT") or os.path.join(
    os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
    "artifacts", "demo",
)
PROJECT = os.path.join(ROOT, "hyperframes")
ASSETS = os.path.join(PROJECT, "assets")
COMPOSITIONS = os.path.join(PROJECT, "compositions")
for folder in (ASSETS, COMPOSITIONS):
    os.makedirs(folder, exist_ok=True)

for sub in ("shots", "captions", "audio"):
    target = os.path.join(ASSETS, sub)
    os.makedirs(target, exist_ok=True)
    for name in os.listdir(os.path.join(ROOT, sub)):
        if name.endswith((".png", ".mp3")):
            shutil.copy2(os.path.join(ROOT, sub, name), os.path.join(target, name))
for name in os.listdir(os.path.join(ROOT, "audio", "scenes")):
    if name.endswith(".mp3"):
        shutil.copy2(os.path.join(ROOT, "audio", "scenes", name), os.path.join(ASSETS, "audio", name))
shutil.copy2(os.path.join(ROOT, "captions", "endcard.png"), os.path.join(ASSETS, "shots", "endcard.png"))
for config_name, content in {
    "hyperframes.json": json.dumps({
        "$schema": "https://hyperframes.heygen.com/schema/hyperframes.json",
        "registry": "https://raw.githubusercontent.com/heygen-com/hyperframes/main/registry",
        "paths": {"blocks": "compositions", "components": "compositions/components", "assets": "assets"},
        "media": {"autoProxy": True},
    }, indent=2),
    "meta.json": json.dumps({"id": "aurelith-demo", "name": "AURELITH demo", "createdAt": "2026-11-29T00:00:00.000Z"}, indent=2),
    "package.json": json.dumps({
        "name": "aurelith-demo", "private": True, "type": "module",
        "scripts": {
            "dev": "npx --yes hyperframes@0.9.106 preview",
            "check": "npx --yes hyperframes@0.9.106 check",
            "render": "npx --yes hyperframes@0.9.106 render",
        },
    }, indent=2),
}.items():
    open(os.path.join(PROJECT, config_name), "w", encoding="utf-8").write(content + "\n")

timing = json.load(open(os.path.join(ROOT, "timing.json"), encoding="utf-8"))
scenes = timing["scenes"]
scene_shots = {
    "s01": ["landing-1.png", "landing-2.png"],
    "s02": ["product-intelligence-1.png", "product-intelligence-2.png"],
    "s03": ["intelligence.png"],
    "s04": ["knowledge.png"],
    "s05": ["agents.png"],
    "s06": ["workflows.png"],
    "s07": ["models.png", "security-settings.png"],
    "s08": ["themes.png"],
    "s09": ["endcard.png"],
}

hosts = []
audios = []
for index, (scene_id, scene) in enumerate(scenes.items(), start=1):
    hosts.append(
        f'''    <div id="{scene_id}" data-composition-id="{scene_id}" data-composition-src="compositions/{scene_id}.html" data-start="{scene['start']}" data-duration="{scene['duration']}" data-track-index="{index}" data-track-kind="graphics" data-width="1920" data-height="1080"></div>'''
    )
    audios.append(
        f'''    <audio id="narr-{scene_id}" class="clip" data-start="{scene['start']}" data-duration="{scene['narrationDuration']}" data-volume="1" src="assets/audio/{scene_id}.mp3"></audio>'''
    )

hosts.append(
    '    <div id="captions" data-composition-id="captions" data-composition-src="compositions/captions.html" data-start="0" data-duration="175" data-track-index="10" data-track-kind="captions" data-width="1920" data-height="1080"></div>'
)
audios.append(
    '    <audio id="ambient" class="clip" data-start="0" data-duration="175" data-volume="0.07" src="assets/audio/ambient.mp3"></audio>'
)

index_html = f'''<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=1920, height=1080" />
  <script src="https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js"></script>
  <title>AURELITH — Hybrid intelligence demo</title>
  <style>
    html, body {{ margin: 0; padding: 0; background: #090d16; }}
    #root {{ position: absolute; inset: 0; overflow: hidden; background: #090d16; }}
    #captions {{ z-index: 20; }}
  </style>
</head>
<body>
  <div id="root" data-composition-id="main" data-start="0" data-duration="175" data-width="1920" data-height="1080">
{chr(10).join(hosts)}
{chr(10).join(audios)}
  </div>
  <script>
    window.__timelines["main"] = gsap.timeline({{ paused: true }});
    window.__timelines["main"].seek(0);
  </script>
</body>
</html>
'''
open(os.path.join(PROJECT, "index.html"), "w", encoding="utf-8").write(index_html)

for scene_id, scene in scenes.items():
    duration = scene["duration"]
    shots = scene_shots[scene_id]
    marks = []
    tweens = []
    for shot_index, shot in enumerate(shots):
        if shot_index == 0:
            start, length = 0, duration
        else:
            start, length = round(duration / 2, 3), round(duration / 2, 3)
        marks.append(
            f'''      <div id="{scene_id}-shot{shot_index + 1}" class="clip" data-start="{start}" data-duration="{length}" data-track-index="{shot_index + 1}">
        <img id="{scene_id}-shot{shot_index + 1}-img" src="assets/shots/{shot}" alt="" />
      </div>'''
        )
        tweens.append(
            f'''    tl.fromTo("#{scene_id}-shot{shot_index + 1}-img", {{ scale: 1.0 }}, {{ scale: 1.055, duration: {length}, ease: "none" }}, {start});'''
        )
        if shot_index > 0:
            tweens.append(
                f'''    tl.fromTo("#{scene_id}-shot{shot_index + 1}-img", {{ opacity: 0 }}, {{ opacity: 1, duration: 0.6, ease: "power2.out" }}, {start});'''
            )

    scene_html = f'''<template>
  <style>
    #root {{ position: absolute; inset: 0; overflow: hidden; background: #090d16; }}
    #root .clip {{ position: absolute; inset: 0; }}
    #root img {{ position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }}
  </style>
  <div id="root" data-composition-id="{scene_id}" data-width="1920" data-height="1080">
{chr(10).join(marks)}
  </div>
  <script>
    const tl = gsap.timeline({{ paused: true }});
{chr(10).join(tweens)}
    window.__timelines["{scene_id}"] = tl;
    tl.seek(0);
  </script>
</template>
'''
    open(os.path.join(COMPOSITIONS, f"{scene_id}.html"), "w", encoding="utf-8").write(scene_html)

caption_marks = []
caption_tweens = []
for scene_id, scene in scenes.items():
    for phrase in scene["phrases"]:
        cid = phrase["id"]
        start = round(scene["start"] + phrase["start"], 3)
        length = round(phrase["duration"] + 0.35, 3)
        caption_marks.append(
            f'''      <div id="{cid}-cap" class="clip" data-start="{start}" data-duration="{length}" data-track-index="1">
        <img id="{cid}-cap-img" src="assets/captions/{cid}.png" alt="" />
      </div>'''
        )
        caption_tweens.append(
            f'''    tl.fromTo("#{cid}-cap-img", {{ opacity: 0 }}, {{ opacity: 1, duration: 0.2, ease: "power2.out" }}, {start});'''
        )
        caption_tweens.append(
            f'''    tl.to("#{cid}-cap-img", {{ opacity: 0, duration: 0.22, ease: "power2.in" }}, {round(start + length - 0.24, 3)});'''
        )

captions_html = f'''<template>
  <style>
    #root {{ position: absolute; inset: 0; pointer-events: none; }}
    #root .clip {{ position: absolute; inset: 0; }}
    #root img {{ position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; }}
  </style>
  <div id="root" data-composition-id="captions" data-width="1920" data-height="1080">
{chr(10).join(caption_marks)}
  </div>
  <script>
    const tl = gsap.timeline({{ paused: true }});
{chr(10).join(caption_tweens)}
    window.__timelines["captions"] = tl;
    tl.seek(0);
  </script>
</template>
'''
open(os.path.join(COMPOSITIONS, "captions.html"), "w", encoding="utf-8").write(captions_html)
print("hyperframes project", PROJECT, "scenes", len(scenes), "captions", len(caption_marks))
