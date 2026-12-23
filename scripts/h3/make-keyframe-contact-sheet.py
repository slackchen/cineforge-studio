#!/usr/bin/env python3
"""Generate a labeled contact sheet for Qwen keyframes."""
from __future__ import annotations

import json
import os
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[2]
PROD = ROOT / "productions" / "duanjian-h3-ep01"
PRODUCTION = json.loads((PROD / "production.json").read_text(encoding="utf-8"))
MEDIA = Path(PRODUCTION["project"]["mediaRoot"].replace("/", os.sep))
FRAME_DIR = MEDIA / "keyframes-qwen"
REPO_DIR = PROD / "keyframes-qwen"

FONT = ImageFont.truetype(r"C:\Windows\Fonts\msyh.ttc", 24)
SMALL = ImageFont.truetype(r"C:\Windows\Fonts\msyh.ttc", 18)
BG = (15, 17, 21)
CARD = (28, 31, 38)
FG = (236, 239, 246)
MUTED = (154, 162, 174)
BAD = (255, 118, 118)

COLUMNS = 5
CELL_W = 300
IMG_H = 500
LABEL_H = 76
CELL_H = IMG_H + LABEL_H


def fit(src: Path) -> Image.Image:
    img = Image.open(src).convert("RGB")
    img.thumbnail((CELL_W - 20, IMG_H - 16), Image.LANCZOS)
    canvas = Image.new("RGB", (CELL_W - 20, IMG_H - 16), (8, 9, 12))
    canvas.paste(img, ((canvas.width - img.width) // 2, (canvas.height - img.height) // 2))
    return canvas


def main() -> None:
    shots = PRODUCTION["shots"]
    rows = (len(shots) + COLUMNS - 1) // COLUMNS
    sheet = Image.new("RGB", (COLUMNS * CELL_W, rows * CELL_H), BG)
    draw = ImageDraw.Draw(sheet)

    for i, shot in enumerate(shots):
        row, col = divmod(i, COLUMNS)
        x, y = col * CELL_W, row * CELL_H
        sheet.paste(Image.new("RGB", (CELL_W - 10, CELL_H - 10), CARD), (x + 5, y + 5))
        frame = FRAME_DIR / f"{shot['id']}.png"
        if frame.exists():
            sheet.paste(fit(frame), (x + 10, y + 10))
            status = "READY"
            status_color = (110, 220, 160)
        else:
            draw.rectangle((x + 10, y + 10, x + CELL_W - 10, y + IMG_H), fill=(10, 11, 14))
            status = "MISSING"
            status_color = BAD

        title = f"{shot['id']} · {shot.get('title', '')}"
        if len(title) > 24:
            title = title[:23] + "…"
        draw.text((x + 12, y + IMG_H + 8), title, font=FONT, fill=FG)
        draw.text((x + 12, y + IMG_H + 40), status, font=SMALL, fill=status_color)

    out = FRAME_DIR / "contact-keyframes.jpg"
    sheet.save(out, quality=90, optimize=True)
    REPO_DIR.mkdir(parents=True, exist_ok=True)
    repo_out = REPO_DIR / out.name
    sheet.save(repo_out, quality=90, optimize=True)
    print(f"keyframe contact sheet: {out} ({sheet.width}x{sheet.height})")


if __name__ == "__main__":
    main()
