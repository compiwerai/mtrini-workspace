"""Draw the Mtrini Bots icon: the Dune face (the camel's humps and two eyes, as in the app) on a dark rounded tile.

Writes assets/bots.ico (for the exe and installer), frontend/public/bots.png (for the window) and
frontend/public/bots.svg (for pages and the trailer).
Run from the repo root: python scripts/make-bots-icon.py
"""
import re
from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
DUNE = "M6 54 C6 40 10 30 18 30 C24 30 26 36 30 36 C34 36 36 18 46 18 C55 18 58 32 58 46 L58 54 Q58 58 54 58 L10 58 Q6 58 6 54 Z"
EYES = (42, 30)  # centre of the left eye, as in frontend/src/bots/mascots.ts
EYE_W, EYE_H, EYE_GAP = 5, 10, 8
FACE, TILE, EYE = "#5ad1e6", "#17191d", "#17191d"
SCALE = 0.78  # the face fills most of the tile, centred (it spans x 6-58, y 18-58)
OX, OY = 32 - 32 * SCALE, 32 - 38 * SCALE


def points(d: str) -> list[tuple[float, float]]:
    toks = re.findall(r"[MCLQZ]|-?\d+(?:\.\d+)?", d)
    out: list[tuple[float, float]] = []
    i, cmd = 0, ""
    def num() -> float:
        nonlocal i
        i += 1
        return float(toks[i - 1])
    while i < len(toks):
        if toks[i] in "MCLQZ":
            cmd = toks[i]
            i += 1
            if cmd == "Z":
                continue
        if cmd in "ML":
            out.append((num(), num()))
        elif cmd == "C":
            p0 = out[-1]
            p1, p2, p3 = (num(), num()), (num(), num()), (num(), num())
            for k in range(1, 25):
                t = k / 24
                a, b, c, e = (1 - t) ** 3, 3 * (1 - t) ** 2 * t, 3 * (1 - t) * t * t, t ** 3
                out.append((a * p0[0] + b * p1[0] + c * p2[0] + e * p3[0], a * p0[1] + b * p1[1] + c * p2[1] + e * p3[1]))
        elif cmd == "Q":
            p0 = out[-1]
            p1, p2 = (num(), num()), (num(), num())
            for k in range(1, 13):
                t = k / 12
                a, b, c = (1 - t) ** 2, 2 * (1 - t) * t, t * t
                out.append((a * p0[0] + b * p1[0] + c * p2[0], a * p0[1] + b * p1[1] + c * p2[1]))
    return out


def icon(size: int) -> Image.Image:
    ss = 4  # draw big, shrink once: clean edges
    big = size * ss
    u = big / 64  # one unit of the 64-unit tile
    im = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle([0, 0, big - 1, big - 1], radius=round(big * 0.22), fill=TILE)
    def at(x: float, y: float) -> tuple[float, float]:
        return (OX + x * SCALE) * u, (OY + y * SCALE) * u

    pts = [at(x, y) for x, y in points(DUNE)]
    d.polygon(pts, fill=FACE)
    w = round(5 * SCALE * u)  # the app's 5-unit round stroke softens the corners
    d.line(pts + [pts[0]], fill=FACE, width=w, joint="curve")
    for p in pts:
        d.ellipse([p[0] - w / 2, p[1] - w / 2, p[0] + w / 2, p[1] + w / 2], fill=FACE)
    for ex in (EYES[0], EYES[0] + EYE_GAP):
        x0, y0 = at(ex - EYE_W / 2, EYES[1] - EYE_H / 2)
        x1, y1 = at(ex + EYE_W / 2, EYES[1] + EYE_H / 2)
        d.rounded_rectangle([x0, y0, x1, y1], radius=(x1 - x0) / 2, fill=EYE)
    return im.resize((size, size), Image.LANCZOS)


def svg() -> str:
    eyes = "".join(
        f'<rect x="{ex - EYE_W / 2}" y="{EYES[1] - EYE_H / 2}" width="{EYE_W}" height="{EYE_H}" rx="{EYE_W / 2}" fill="{EYE}"/>'
        for ex in (EYES[0], EYES[0] + EYE_GAP))
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="{TILE}"/>'
            f'<g transform="translate({OX:.2f} {OY:.2f}) scale({SCALE})"><path d="{DUNE}" fill="{FACE}" stroke="{FACE}" '
            f'stroke-width="5" stroke-linejoin="round"/>{eyes}</g></svg>\n')


if __name__ == "__main__":
    (ROOT / "assets").mkdir(exist_ok=True)
    icon(256).save(ROOT / "assets" / "bots.ico", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    icon(256).save(ROOT / "frontend" / "public" / "bots.png")
    (ROOT / "frontend" / "public" / "bots.svg").write_text(svg(), encoding="utf-8")
    print("wrote assets/bots.ico, frontend/public/bots.png and bots.svg")
