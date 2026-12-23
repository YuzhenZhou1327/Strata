# Strata 客户端图标生成器：单一几何源 → master SVG / favicon SVG / PNG / ICO / ICNS。
# 美学对齐 docs/images/banner.png：宣纸底 + 层峦水墨（青绿由浅入深）+ 山脚雾带 + 山脊白色等高线。
# 运行：uv run --with pillow --with numpy python desktop/scripts/build-icons.py
# 或直接用带 Pillow+numpy 的解释器：python desktop/scripts/build-icons.py
from __future__ import annotations

import io
import struct
import tempfile
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[2]
RES = ROOT / "desktop" / "resources"
WEB = ROOT / "web" / "public"

# 1024 设计坐标；圆角 tile
CANVAS = 1024
RX = 230
PAPER = (252, 251, 249)
MIST = (252, 251, 249)
LINE = (240, 250, 246)

# 每层：cubic 段列表 ((c1, c2, end), ...)，起点单独给；颜色/雾.fade 参数
# fade: (alpha, fade_start_y, fade_end_y)；None 表示不透明实心层
LAYERS = [
    {  # 远山：左侧山簇（banner 左组）
        "start": (-24, 470),
        "segs": [
            ((120, 430), (170, 300), (280, 292)),
            ((360, 286), (400, 372), (500, 380)),
            ((580, 386), (640, 330), (720, 336)),
            ((830, 344), (930, 420), (1048, 440)),
        ],
        "top": (168, 216, 202),
        "bot": (205, 233, 224),
        "y_top": 292,
        "y_bot": 640,
        "fade": (0.9, 320, 640),
    },
    {  # 主峰：右侧 dominant peak（banner 右山）
        "start": (-24, 620),
        "segs": [
            ((140, 560), (260, 520), (400, 470)),
            ((520, 428), (600, 210), (700, 196)),
            ((790, 184), (830, 300), (900, 330)),
            ((950, 352), (1000, 360), (1048, 372)),
        ],
        "top": (105, 177, 160),
        "bot": (156, 207, 194),
        "y_top": 196,
        "y_bot": 760,
        "fade": (0.95, 260, 760),
    },
    {  # 中景横岭
        "start": (-24, 700),
        "segs": [
            ((120, 640), (220, 600), (360, 622)),
            ((480, 640), (560, 566), (700, 582)),
            ((830, 596), (930, 660), (1048, 672)),
        ],
        "top": (35, 137, 115),
        "bot": (72, 153, 134),
        "y_top": 566,
        "y_bot": 880,
        "fade": (0.95, 620, 880),
    },
    {  # 前景深岭（app primary 色系）
        "start": (-24, 850),
        "segs": [
            ((120, 806), (230, 742), (380, 764)),
            ((520, 784), (610, 716), (760, 734)),
            ((880, 748), (960, 800), (1048, 818)),
        ],
        "top": (13, 97, 82),
        "bot": (6, 53, 46),
        "y_top": 716,
        "y_bot": 1024,
        "fade": None,
    },
]

# 雾带：(center_y, sigma, peak_alpha)，画在第 n 层之后
MIST_BANDS = [(2, 620, 55, 0.55), (3, 760, 50, 0.6)]
# 等高线：沿主峰右坡偏移 (dy, alpha, width)，x 起点
CONTOURS = [(60, 0.5, 5), (100, 0.32, 5)]
CONTOUR_X0 = 600


def cubic(p0, c1, c2, p1, n=48):
    pts = []
    for i in range(1, n + 1):
        t = i / n
        u = 1 - t
        x = u**3 * p0[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t**3 * p1[0]
        y = u**3 * p0[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t**3 * p1[1]
        pts.append((x, y))
    return pts


def ridge_points(layer, n=48):
    pts = [layer["start"]]
    p = layer["start"]
    for c1, c2, p1 in layer["segs"]:
        pts.extend(cubic(p, c1, c2, p1, n))
        p = p1
    return pts


def closed_poly(pts, w, h):
    return pts + [(w + 40, h + 40), (-40, h + 40)]


def hexc(c):
    return "#%02x%02x%02x" % tuple(int(v) for v in c)


def render(size: int, small: bool = False, ss: int | None = None) -> Image.Image:
    """small=True：小尺寸变体（3 层、无雾带/等高线，轮廓更整）。"""
    ss = ss or (4 if size <= 512 else 2)
    W = H = size * ss
    k = W / CANVAS
    base = Image.new("RGBA", (W, H), PAPER + (255,))
    layers = LAYERS if not small else [
        dict(LAYERS[1], top=(169, 210, 197), bot=(169, 210, 197), fade=(0.9, 260, 760)),
        dict(LAYERS[2], fade=None),
        dict(LAYERS[3]),
    ]
    for idx, layer in enumerate(layers):
        pts = [(x * k, y * k) for x, y in ridge_points(layer)]
        mask = Image.new("L", (W, H), 0)
        ImageDraw.Draw(mask).polygon(closed_poly(pts, W, H), fill=255)
        m = np.asarray(mask, dtype=np.float32) / 255.0
        ys = np.arange(H, dtype=np.float32) / k
        if layer["fade"]:
            a0, f0, f1 = layer["fade"]
            ramp = np.clip((f1 - ys) / (f1 - f0), 0, 1) * a0
        else:
            ramp = np.ones(H, dtype=np.float32)
        t = np.clip((ys - layer["y_top"]) / (layer["y_bot"] - layer["y_top"]), 0, 1)
        top = np.array(layer["top"], dtype=np.float32)
        bot = np.array(layer["bot"], dtype=np.float32)
        rgb = top[None, :] * (1 - t[:, None]) + bot[None, :] * t[:, None]
        rgba = np.empty((H, W, 4), dtype=np.uint8)
        rgba[:, :, :3] = np.repeat(rgb[:, None, :], W, axis=1).astype(np.uint8)
        rgba[:, :, 3] = np.repeat((m * ramp[:, None]) * 255, 1, axis=1).astype(np.uint8)
        base = Image.alpha_composite(base, Image.fromarray(rgba))
        if not small:
            for after, cy, sigma, peak in MIST_BANDS:
                if after != idx + 1:
                    continue
                a = peak * np.exp(-((ys - cy) / sigma) ** 2)
                mist = np.empty((H, W, 4), dtype=np.uint8)
                mist[:, :, :3] = np.array(MIST, dtype=np.uint8)[None, None, :]
                mist[:, :, 3] = np.repeat((a[:, None] * 255), W, axis=1).astype(np.uint8)
                base = Image.alpha_composite(base, Image.fromarray(mist))
    if not small:
        overlay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        d = ImageDraw.Draw(overlay)
        ridge = ridge_points(LAYERS[1])
        for dy, alpha, width in CONTOURS:
            line = [(x * k, (y + dy) * k) for x, y in ridge if x >= CONTOUR_X0]
            d.line(line, fill=LINE + (int(alpha * 255),), width=max(1, int(width * k)), joint="curve")
        base = Image.alpha_composite(base, overlay)
    # 圆角 tile
    tile = Image.new("L", (W, H), 0)
    ImageDraw.Draw(tile).rounded_rectangle([0, 0, W - 1, H - 1], radius=RX * k, fill=255)
    a = np.asarray(base)[:, :, 3].astype(np.float32) * (np.asarray(tile, dtype=np.float32) / 255.0)
    arr = np.asarray(base).copy()
    arr[:, :, 3] = a.astype(np.uint8)
    base = Image.fromarray(arr)
    return base.resize((size, size), Image.LANCZOS)


def svg_layer(layer, gid, small=False):
    d = "M%.1f %.1f" % layer["start"]
    for c1, c2, p1 in layer["segs"]:
        d += "C%.1f %.1f %.1f %.1f %.1f %.1f" % (*c1, *c2, *p1)
    d += "L1048 1048L-24 1048Z"
    if layer["fade"]:
        a0, f0, f1 = layer["fade"]
        grad = (
            f'<linearGradient id="{gid}" x1="0" y1="{f0}" x2="0" y2="{f1}" gradientUnits="userSpaceOnUse">'
            f'<stop offset="0" stop-color="{hexc(layer["top"])}" stop-opacity="{a0}"/>'
            f'<stop offset="1" stop-color="{hexc(layer["bot"])}" stop-opacity="0"/></linearGradient>'
        )
        fill = f"url(#{gid})"
    else:
        grad = (
            f'<linearGradient id="{gid}" x1="0" y1="{layer["y_top"]}" x2="0" y2="{layer["y_bot"]}" gradientUnits="userSpaceOnUse">'
            f'<stop offset="0" stop-color="{hexc(layer["top"])}"/>'
            f'<stop offset="1" stop-color="{hexc(layer["bot"])}"/></linearGradient>'
        )
        fill = f"url(#{gid})"
    return grad, f'<path fill="{fill}" d="{d}"/>'


def master_svg() -> str:
    defs, body = [], []
    for i, layer in enumerate(LAYERS):
        g, p = svg_layer(layer, f"l{i}")
        defs.append(g)
        body.append(p)
        for after, cy, sigma, peak in MIST_BANDS:
            if after != i + 1:
                continue
            defs.append(
                f'<linearGradient id="m{i}" x1="0" y1="{cy - sigma * 2.2:.0f}" x2="0" y2="{cy + sigma * 2.2:.0f}" gradientUnits="userSpaceOnUse">'
                f'<stop offset="0" stop-color="{hexc(MIST)}" stop-opacity="0"/>'
                f'<stop offset=".5" stop-color="{hexc(MIST)}" stop-opacity="{peak}"/>'
                f'<stop offset="1" stop-color="{hexc(MIST)}" stop-opacity="0"/></linearGradient>'
            )
            body.append(f'<rect x="-24" y="{cy - sigma * 2.2:.0f}" width="1072" height="{sigma * 4.4:.0f}" fill="url(#m{i})"/>')
    ridge = ridge_points(LAYERS[1])
    for j, (dy, alpha, width) in enumerate(CONTOURS):
        line = [(x, y + dy) for x, y in ridge if x >= CONTOUR_X0]
        d = "M%.1f %.1f" % line[0] + "".join("L%.1f %.1f" % pt for pt in line[1:])
        body.append(f'<path fill="none" stroke="{hexc(LINE)}" stroke-opacity="{alpha}" stroke-width="{width}" stroke-linecap="round" d="{d}"/>')
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">\n'
        "  <defs>\n    " + "\n    ".join(defs) + "\n  </defs>\n"
        '  <clipPath id="tile"><rect width="1024" height="1024" rx="230"/></clipPath>\n'
        '  <g clip-path="url(#tile)">\n'
        f'    <rect width="1024" height="1024" fill="{hexc(PAPER)}"/>\n    '
        + "\n    ".join(body)
        + "\n  </g>\n</svg>\n"
    )


def favicon_svg() -> str:
    """32 viewBox 小尺寸变体：3 层实心/微渐变，无雾带与等高线。"""
    layers = [
        dict(LAYERS[1], top=(169, 210, 197), bot=(169, 210, 197), fade=(0.9, 260, 760)),
        dict(LAYERS[2], fade=None),
        dict(LAYERS[3]),
    ]
    defs, body = [], []
    for i, layer in enumerate(layers):
        g, p = svg_layer(layer, f"s{i}")
        defs.append(g)
        body.append(p)
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">\n'
        "  <defs>\n    " + "\n    ".join(defs) + "\n  </defs>\n"
        '  <clipPath id="tile"><rect width="32" height="32" rx="7.2"/></clipPath>\n'
        '  <g clip-path="url(#tile)">\n'
        '    <g transform="scale(0.03125)">\n'
        f'      <rect width="1024" height="1024" fill="{hexc(PAPER)}"/>\n      '
        + "\n      ".join(body)
        + "\n    </g>\n  </g>\n</svg>\n"
    )


def write_ico(path: Path, images: dict[int, Image.Image]):
    sizes = sorted(images)
    blobs = []
    for s in sizes:
        buf = io.BytesIO()
        images[s].save(buf, format="PNG")
        blobs.append(buf.getvalue())
    out = struct.pack("<HHH", 0, 1, len(sizes))
    offset = 6 + 16 * len(sizes)
    for s, blob in zip(sizes, blobs):
        w = 0 if s >= 256 else s
        out += struct.pack("<BBBBHHII", w, w, 0, 0, 1, 32, len(blob), offset)
        offset += len(blob)
    out += b"".join(blobs)
    path.write_bytes(out)


def write_icns(path: Path, images: dict[int, Image.Image]):
    types = {16: b"icp4", 32: b"icp5", 128: b"ic07", 256: b"ic08", 512: b"ic09", 1024: b"ic10"}
    retina = {32: b"ic11", 64: b"ic12", 256: b"ic13", 512: b"ic14"}
    chunks = []
    for s, t in list(types.items()) + list(retina.items()):
        if s not in images:
            continue
        buf = io.BytesIO()
        images[s].save(buf, format="PNG")
        blob = buf.getvalue()
        chunks.append(t + struct.pack(">I", len(blob) + 8) + blob)
    body = b"".join(chunks)
    path.write_bytes(b"icns" + struct.pack(">I", len(body) + 8) + body)


def main():
    RES.mkdir(parents=True, exist_ok=True)
    (RES / "icon.svg").write_text(master_svg(), encoding="utf-8")
    (WEB / "favicon.svg").write_text(favicon_svg(), encoding="utf-8")
    full = {s: render(s) for s in (16, 24, 32, 48, 64, 128, 256, 512, 1024)}
    small = {s: render(s, small=True) for s in (16, 24, 32)}
    ico_sizes = {s: (small[s] if s <= 32 else full[s]) for s in (16, 24, 32, 48, 64, 128, 256)}
    write_ico(RES / "icon.ico", ico_sizes)
    write_icns(RES / "icon.icns", full)
    full[1024].save(RES / "icon.png")
    # 视觉校验预览（不进仓库）
    prev = Path(tempfile.gettempdir()) / "strata-icon-preview"
    prev.mkdir(parents=True, exist_ok=True)
    full[256].save(prev / "full-256.png")
    full[48].save(prev / "full-48.png")
    full[32].save(prev / "full-32.png")
    small[32].save(prev / "small-32.png")
    small[16].save(prev / "small-16.png")
    sheet = Image.new("RGBA", (16 * 8 * 5 + 60, 16 * 8 + 20), (255, 255, 255, 255))
    for i, im in enumerate([small[16], small[32].resize((16, 16), Image.LANCZOS), full[32].resize((16, 16), Image.LANCZOS), full[48].resize((16, 16), Image.LANCZOS), full[256].resize((16, 16), Image.LANCZOS)]):
        sheet.paste(im.resize((128, 128), Image.NEAREST), (10 + i * 138, 10))
    sheet.save(prev / "sheet-16px.png")
    print("written:", RES / "icon.svg", RES / "icon.ico", RES / "icon.icns", RES / "icon.png", WEB / "favicon.svg")
    print("preview:", prev)


if __name__ == "__main__":
    main()
