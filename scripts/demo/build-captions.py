"""Pillow-generated caption cards and end card for the HyperFrames composition."""
import json
import os
import textwrap

from PIL import Image, ImageDraw, ImageFont

ROOT = os.environ.get("DEMO_ROOT") or os.path.join(
    os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
    "artifacts", "demo",
)
OUT = os.path.join(ROOT, "captions")
os.makedirs(OUT, exist_ok=True)
W, H = 1920, 1080
CYAN = (85, 230, 224)
WHITE = (242, 245, 250)
SLATE = (148, 163, 184)
REGULAR = "C:/Windows/Fonts/segoeui.ttf"
BOLD = "C:/Windows/Fonts/segoeuib.ttf"

timing = json.load(open(os.path.join(ROOT, "timing.json"), encoding="utf-8"))
scene_labels = {
    "s01": "HYBRID INTELLIGENCE",
    "s02": "EXECUTION POLICY",
    "s03": "HONEST STATES",
    "s04": "GROUNDED KNOWLEDGE",
    "s05": "BOUNDED AGENTS",
    "s06": "WORKFLOWS",
    "s07": "ADMINISTRATION",
    "s08": "DESIGN & OFFLINE",
}

for scene_id, scene in timing["scenes"].items():
    for phrase in scene["phrases"]:
        image = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        draw = ImageDraw.Draw(image)
        x0, y0, x1, y1 = 192, 742, 1728, 922
        draw.rounded_rectangle((x0, y0, x1, y1), radius=20, fill=(7, 13, 22, 214))
        draw.rounded_rectangle((x0, y0, x0 + 8, y1), radius=4, fill=(*CYAN, 255))
        font_label = ImageFont.truetype(BOLD, 26)
        font_text = ImageFont.truetype(REGULAR, 44)
        draw.text((x0 + 40, y0 + 24), scene_labels.get(scene_id, "AURELITH"), font=font_label, fill=(*CYAN, 255))
        lines = textwrap.wrap(phrase["text"], width=68)[:2]
        y = y0 + 72
        for line in lines:
            draw.text((x0 + 40, y), line, font=font_text, fill=(*WHITE, 255))
            y += 56
        image.save(os.path.join(OUT, phrase["id"] + ".png"))

# End card
end = Image.new("RGB", (W, H), (9, 13, 22))
draw = ImageDraw.Draw(end)
for radius, alpha_color in [(430, (18, 40, 60)), (330, (24, 66, 86)), (230, (34, 104, 118))]:
    draw.ellipse((W // 2 - radius, H // 2 - radius - 60, W // 2 + radius, H // 2 + radius - 60), fill=alpha_color)
draw.text((192, 300), "AURELITH", font=ImageFont.truetype(BOLD, 132), fill=WHITE)
draw.text((196, 470), "Hybrid intelligence with execution boundaries", font=ImageFont.truetype(REGULAR, 46), fill=CYAN)
draw.line((192, 566, 860, 566), fill=CYAN, width=3)
draw.text((196, 620), "github.com/BROCKUGANDA/aurelith", font=ImageFont.truetype(REGULAR, 36), fill=WHITE)
draw.text((196, 674), "aurelith.aiazimara.com", font=ImageFont.truetype(REGULAR, 36), fill=WHITE)
draw.text((196, 760), "Apache-2.0  ·  Built with Firebase AI Logic hybrid inference", font=ImageFont.truetype(REGULAR, 28), fill=SLATE)
draw.text((196, 806), "Narration is AI-generated.", font=ImageFont.truetype(REGULAR, 26), fill=SLATE)
end.save(os.path.join(OUT, "endcard.png"))
print("captions", sum(len(s["phrases"]) for s in timing["scenes"].values()), "endcard 1")
