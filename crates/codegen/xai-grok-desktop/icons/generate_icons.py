#!/usr/bin/env python3
"""生成 grok-desktop 的全套应用图标（PNG + 多尺寸 ICO）。

设计：1024x1024 透明画布，12% 边距内是圆角方块，对角渐变
#7ee8ff -> #8d81dd -> #5b3fbf，中央一枚白色四角 sparkle（两个菱形并集，
参考 lucide Sparkles 的星形语言）。所有尺寸用 LANCZOS 从 4x 超采样母版缩放。

用法（任意 Python 3 + Pillow>=9 均可）：
    python icons/generate_icons.py            # 输出到脚本所在目录
    python icons/generate_icons.py --out DIR  # 输出到指定目录

产物：
    icon.png            1024x1024
    128x128@2x.png      256x256
    128x128.png         128x128
    32x32.png           32x32
    icon.ico            含 16/32/48/64/128/256 六种尺寸（256 用 PNG 压缩）
"""
from __future__ import annotations

import argparse
import io
import struct
import sys
from pathlib import Path

from PIL import Image, ImageDraw

SIZE = 1024
SS = 4  # 超采样倍数：母版按 4096 绘制再降采样，边缘无锯齿
MARGIN = 0.12
RADIUS = 0.225  # 圆角半径，相对圆角方块边长

STOPS = [
    (0.0, (0x7E, 0xE8, 0xFF)),  # #7ee8ff
    (0.5, (0x8D, 0x81, 0xDD)),  # #8d81dd
    (1.0, (0x5B, 0x3F, 0xBF)),  # #5b3fbf
]


def _lerp(a: int, b: int, t: float) -> int:
    return int(round(a + (b - a) * t))


def _gradient_rgb(stops, t: float) -> tuple[int, int, int]:
    t = min(max(t, 0.0), 1.0)
    for i in range(len(stops) - 1):
        t0, c0 = stops[i]
        t1, c1 = stops[i + 1]
        if t <= t1 or i == len(stops) - 2:
            local = 0.0 if t1 <= t0 else (t - t0) / (t1 - t0)
            return tuple(_lerp(c0[j], c1[j], local) for j in range(3))  # type: ignore[return-value]
    return stops[-1][1]


def gradient_image(n: int) -> Image.Image:
    """左上 -> 右下的对角线性渐变。"""
    img = Image.new("RGBA", (n, n))
    px = img.load()
    denom = 2.0 * (n - 1) if n > 1 else 1.0
    # 逐行写入：t = (x+y)/2(n-1)，先按行算 y 偏移，再逐像素插值。
    for y in range(n):
        row = [(x + y) / denom for x in range(n)]
        for x in range(n):
            r, g, b = _gradient_rgb(STOPS, row[x])
            px[x, y] = (r, g, b, 255)
    return img


def sparkle_points(cx: float, cy: float, long_half: float, short_half: float):
    """四角 sparkle 多边形：竖菱形与横菱形的并集。

    外顶点在上下左右（距中心 long_half），凹点在对角线方向
    d = short_half*long_half/(short_half+long_half)。
    """
    L, S = long_half, short_half
    d = S * L / (S + L)
    return [
        (cx, cy - L),
        (cx + d, cy - d),
        (cx + L, cy),
        (cx + d, cy + d),
        (cx, cy + L),
        (cx - d, cy + d),
        (cx - L, cy),
        (cx - d, cy - d),
    ]


def render_master() -> Image.Image:
    n = SIZE * SS
    margin = round(MARGIN * n)
    tile = n - 2 * margin

    # 1) 渐变本体 + 圆角遮罩。
    grad = gradient_image(n)
    mask = Image.new("L", (n, n), 0)
    ImageDraw.Draw(mask).rounded_rectangle(
        [margin, margin, n - margin, n - margin],
        radius=round(RADIUS * tile),
        fill=255,
    )
    tile_img = Image.new("RGBA", (n, n), (0, 0, 0, 0))
    tile_img.paste(grad, (0, 0), mask)

    # 2) 中央白色四角星：占圆角方块长轴的 ~62%。
    cx = cy = n / 2.0
    long_half = 0.31 * tile
    short_half = 0.39 * long_half
    star = Image.new("RGBA", (n, n), (0, 0, 0, 0))
    ImageDraw.Draw(star).polygon(sparkle_points(cx, cy, long_half, short_half), fill=(255, 255, 255, 255))
    tile_img = Image.alpha_composite(tile_img, star)

    return tile_img.resize((SIZE, SIZE), Image.Resampling.LANCZOS)


def _png_bytes(img: Image.Image) -> bytes:
    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


def _bmp_icon_bytes(img: Image.Image) -> bytes:
    """ICO 内嵌 32bpp BMP（BITMAPINFOHEADER + BGRA 倒序行 + AND 掩码）。"""
    w, h = img.size
    px = img.load()
    rows = []
    for y in range(h - 1, -1, -1):  # BMP 行序自下而上
        row = bytearray()
        for x in range(w):
            r, g, b, a = px[x, y]
            row += bytes((b, g, r, a))
        rows.append(bytes(row))
    pixels = b"".join(rows)
    mask_stride = ((w + 31) // 32) * 4
    mask = b"\x00" * (mask_stride * h)
    header = struct.pack(
        "<IiiHHIIiiII",
        40,          # biSize
        w, h * 2,    # biWidth, biHeight (XOR + AND 两半)
        1, 32,       # biPlanes, biBitCount
        0,           # biCompression = BI_RGB
        len(pixels) + len(mask),
        0, 0, 0, 0,
    )
    return header + pixels + mask


def write_ico(path: Path, master: Image.Image, sizes=((16, 16), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256))) -> None:
    frames = []
    for w, h in sizes:
        small = master.resize((w, h), Image.Resampling.LANCZOS)
        frames.append((w, h, _png_bytes(small) if w >= 256 else _bmp_icon_bytes(small)))
    count = len(frames)
    header = struct.pack("<HHH", 0, 1, count)
    offset = len(header) + 16 * count
    entries = b""
    for w, h, data in frames:
        entries += struct.pack("<BBBBHHII", w % 256, h % 256, 0, 0, 1, 32, len(data), offset)
        offset += len(data)
    path.write_bytes(header + entries + b"".join(d[2] for d in frames))


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate grok-desktop icon set")
    parser.add_argument("--out", default=str(Path(__file__).resolve().parent), help="output directory")
    args = parser.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)

    master = render_master()
    targets = {
        "icon.png": (1024, 1024),
        "128x128@2x.png": (256, 256),
        "128x128.png": (128, 128),
        "32x32.png": (32, 32),
    }
    for name, dims in targets.items():
        img = master if dims == (SIZE, SIZE) else master.resize(dims, Image.Resampling.LANCZOS)
        img.save(out / name, "PNG")
        print(f"wrote {out / name} {dims[0]}x{dims[1]}")
    write_ico(out / "icon.ico", master)
    print(f"wrote {out / 'icon.ico'} sizes=16,32,48,64,128,256")
    return 0


if __name__ == "__main__":
    sys.exit(main())
