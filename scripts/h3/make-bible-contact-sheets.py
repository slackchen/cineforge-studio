#!/usr/bin/env python3
"""Generate labeled contact sheets for local Qwen bible assets."""
from __future__ import annotations

import json
import os
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[2]
PROD = ROOT / "productions" / "duanjian-h3-ep01"
PRODUCTION = json.loads((PROD / "production.json").read_text(encoding="utf-8"))
MEDIA = Path(PRODUCTION["project"]["mediaRoot"].replace("/", os.sep))
BIBLE = MEDIA / "bible-local"
REPO_BIBLE = PROD / "bible-local"
MANIFEST = json.loads((PROD / "bible-manifest.json").read_text(encoding="utf-8"))

FONT_PATH = r"C:\Windows\Fonts\msyh.ttc"
FONT = ImageFont.truetype(FONT_PATH, 24)
SMALL_FONT = ImageFont.truetype(FONT_PATH, 18)
BG = (18, 20, 24)
CARD = (30, 33, 39)
FG = (235, 238, 245)
MUTED = (150, 158, 170)

LABELS: dict[str, str] = {}
for character in MANIFEST.get("characters", []):
    for item in character.get("items", []):
        LABELS[item["id"]] = f"{character['name']} · {item.get('kind', '')}"
for group in ("props", "scenes"):
    for item in MANIFEST.get(group, []):
        LABELS[item["id"]] = item.get("name", item["id"])

KIND_CN = {
    "portrait": "定妆肖像",
    "turnaround": "三视图",
    "expression_sheet": "表情页",
    "costume_detail": "服化细节",
}
for key, value in list(LABELS.items()):
    for en, cn in KIND_CN.items():
        value = value.replace(en, cn)
    LABELS[key] = value


def fit_image(src: Path, box_w: int, box_h: int) -> Image.Image:
    img = Image.open(src).convert("RGB")
    img.thumbnail((box_w, box_h), Image.LANCZOS)
    canvas = Image.new("RGB", (box_w, box_h), (12, 13, 16))
    x = (box_w - img.width) // 2
    y = (box_h - img.height) // 2
    canvas.paste(img, (x, y))
    return canvas


def make_sheet(category: str, columns: int, cell_w: int, img_h: int) -> Path | None:
    folder = BIBLE / category
    files = sorted(folder.glob("*.png")) if folder.exists() else []
    if not files:
        return None

    label_h = 58
    cell_h = img_h + label_h
    rows = (len(files) + columns - 1) // columns
    sheet = Image.new("RGB", (columns * cell_w, rows * cell_h), BG)
    draw = ImageDraw.Draw(sheet)

    for index, file in enumerate(files):
        row, col = divmod(index, columns)
        x, y = col * cell_w, row * cell_h
        card = Image.new("RGB", (cell_w - 12, cell_h - 12), CARD)
        sheet.paste(card, (x + 6, y + 6))
        thumb = fit_image(file, cell_w - 28, img_h - 16)
        sheet.paste(thumb, (x + 14, y + 14))

        label = LABELS.get(file.stem, file.stem)
        if len(label) > 28:
            label = label[:27] + "…"
        draw.text((x + 16, y + img_h + 10), label, font=FONT, fill=FG)
        draw.text((x + 16, y + img_h + 38), file.stem, font=SMALL_FONT, fill=MUTED)

    out = BIBLE / f"contact-{category}.jpg"
    sheet.save(out, quality=90, optimize=True)
    REPO_BIBLE.mkdir(parents=True, exist_ok=True)
    repo_out = REPO_BIBLE / out.name
    sheet.save(repo_out, quality=90, optimize=True)
    print(f"{category}: {out} ({sheet.width}x{sheet.height}, {len(files)} items)")
    return out


if __name__ == "__main__":
    make_sheet("characters", 4, 480, 360)
    make_sheet("props", 3, 560, 360)
    make_sheet("scenes", 3, 420, 640)
    print("CONTACT SHEETS DONE")
