"""生成「代码体检」的 PWA 图标（Pillow 绘制，无外部素材）。
用法：python tools/make_icons.py
"""
import os
from PIL import Image, ImageDraw, ImageFilter

BG = (10, 14, 20, 255)
LIME = (200, 247, 81, 255)
MINT = (94, 234, 212, 255)
OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "icons")


def stamp(draw, pts, color, width):
    r = width / 2
    for x, y in pts:
        draw.ellipse([x - r, y - r, x + r, y + r], fill=color)


def line_pts(a, b, n=60):
    return [(a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n) for i in range(n + 1)]


def render(size, mode="rounded"):
    S = 4
    W = size * S
    content = 1.0 if mode == "rounded" else 0.80
    pad = W * (1 - content) / 2
    img = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if mode == "rounded":
        d.rounded_rectangle([0, 0, W - 1, W - 1], radius=int(W * 0.23), fill=BG)
    else:
        d.rectangle([0, 0, W - 1, W - 1], fill=BG)

    glow = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse([-W * 0.15, -W * 0.25, W * 0.55, W * 0.35], fill=(200, 247, 81, 60))
    glow = glow.filter(ImageFilter.GaussianBlur(W * 0.10))
    img.alpha_composite(glow)

    def P(x, y):
        return (pad + x * W * content, pad + y * W * content)

    stroke = Image.new("RGBA", (W, W), (0, 0, 0, 0))
    sd = ImageDraw.Draw(stroke)
    w = W * content * 0.062
    left = line_pts(P(0.38, 0.30), P(0.22, 0.50)) + line_pts(P(0.22, 0.50), P(0.38, 0.70))
    right = line_pts(P(0.62, 0.30), P(0.78, 0.50)) + line_pts(P(0.78, 0.50), P(0.62, 0.70))
    stamp(sd, left, LIME, w)
    stamp(sd, right, LIME, w)
    stamp(sd, line_pts(P(0.58, 0.24), P(0.42, 0.76), 80), MINT, w * 0.8)
    img.alpha_composite(stroke)

    if mode == "rounded":
        mask = Image.new("L", (W, W), 0)
        md = ImageDraw.Draw(mask)
        md.rounded_rectangle([0, 0, W - 1, W - 1], radius=int(W * 0.23), fill=255)
        img.putalpha(mask)
    return img.resize((size, size), Image.LANCZOS)


def main():
    os.makedirs(OUT, exist_ok=True)
    for name, size, mode in [
        ("icon-192.png", 192, "rounded"),
        ("icon-512.png", 512, "rounded"),
        ("icon-maskable-512.png", 512, "square"),
        ("apple-touch-icon.png", 180, "square"),
    ]:
        render(size, mode).save(os.path.join(OUT, name))
        print("wrote", name)


if __name__ == "__main__":
    main()
