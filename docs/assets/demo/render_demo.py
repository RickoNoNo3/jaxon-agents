#!/usr/bin/env python3
"""Render the abstract JaXon README demo GIF.

Illustrative, role-driven animation (not a screen recording). The roles act;
a fixed, quiet status bar names the current step as two words, "Role — Gerund".

Layout: Master and its board on the left, the member list on the right (one
row per role: avatar, name with an "e.g." model, board). Coder 2 is inserted
into the list as an indented sub-row under Coder and removed again when it
leaves, so the list never holds an empty slot.

Story: Master briefs on its board and cues each member (every solid cue token
starts at Master). Members work, write their own boards and read each other's
boards (thin dotted pulls) - they never dispatch. Coder asks for help on its
board; Master approves, Coder 2 (a lighter assistant) is queued and joins once
Coder's turn ends, then both code in parallel. Review fails, the result goes
back to Master, Master re-cues Coder. In the second review Reviewer and Coder
settle a small question directly, board to board: Reviewer leaves a question on
its own board, Coder reads it and answers on its own board, Reviewer reads the
answer - no cue, no relay. Master only watches (an eye on its board) and reads
both boards to stay informed. The review passes, the verdict goes to Master,
Master cues Writer, who pulls the plan and the verdict and writes the docs; with every
task done Coder 2 hands in its board and leaves, Master ships. No graph is
drawn up front.

Each role carries an "e.g." model tag (Opus / Kimi / GPT / Gemini): an example
pairing only - any model can fill any role. The frame itself carries no legend.

Usage:
    python3 docs/assets/demo/render_demo.py [--out docs/assets/jaxon-demo.gif]
                                            [--logo path/to/logo.png]
                                            [--frame T]   # one PNG preview

The defaults give a README-friendly file (< 1 MB, 800x450, same 34.9 s timeline): a 192-colour
palette, lossy inter-frame deltas and an adaptive frame budget (see the flags below).

Requires Pillow. Fonts: Noto Sans / Noto Sans Mono if present, else DejaVu.
"""
import argparse
import math
import os

from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

# ------------------------------------------------------------------ canvas
W, H = 800, 450          # output size (logical px)
S = 2                    # supersampling factor
COLORS = int(os.environ.get("JX_COLORS", "192"))   # index COLORS = transparent

# ------------------------------------------------------------------ palette
# Aligned with assets/jaxon-logo.svg and the console palette:
# mint = forward flow, blue = cross / loop flow, gold spark = the lead's call.
INK = (10, 15, 21)        # #0a0f15  logo shield bottom
INK2 = (16, 23, 32)       # #101720  logo shield middle
PANEL = (17, 26, 35)
PANEL2 = (22, 33, 45)
LINE = (48, 62, 75)       # #303e4b  logo orbit track
TEXT = (236, 242, 245)    # #ecf2f5  logo core
MUTED = (140, 158, 172)
DIM = (86, 102, 116)
MINT = (153, 220, 204)    # #99dccc  console --accent
MINT_HI = (196, 247, 232)  # #c4f7e8
BLUE = (108, 168, 255)    # #6ca8ff
LEAD = (245, 196, 81)     # #f5c451  logo spark
X_A = MINT
X_B = BLUE
PLAN = (184, 166, 255)
CODE = BLUE
REVIEW = (245, 154, 192)
WRITE = MINT
OK = (78, 201, 139)       # #4ec98b  console --green
BAD = (255, 123, 114)
KEY = (255, 159, 90)

# ------------------------------------------------------------------ fonts
FONT_DIRS = ["/usr/share/fonts/truetype/noto", "/usr/share/fonts/truetype/dejavu",
             "/usr/share/fonts/TTF", "/Library/Fonts", "C:/Windows/Fonts"]
FONT_FILES = {
    "regular": ["NotoSans-Regular.ttf", "DejaVuSans.ttf"],
    "bold": ["NotoSans-Bold.ttf", "DejaVuSans-Bold.ttf"],
    "mono": ["NotoSansMono-Bold.ttf", "DejaVuSansMono-Bold.ttf"],
}
_font_cache = {}


def font(kind, size):
    key = (kind, size)
    if key not in _font_cache:
        for name in FONT_FILES[kind]:
            for d in FONT_DIRS:
                p = os.path.join(d, name)
                if os.path.exists(p):
                    _font_cache[key] = ImageFont.truetype(p, int(size * S))
                    break
            if key in _font_cache:
                break
        else:
            _font_cache[key] = ImageFont.load_default(int(size * S))
    return _font_cache[key]


# ------------------------------------------------------------------ math
def clamp(v, a=0.0, b=1.0):
    return max(a, min(b, v))


def seg(t, a, b):
    if b <= a:
        return 1.0 if t >= a else 0.0
    return clamp((t - a) / (b - a))


def ease(x):
    x = clamp(x)
    return 4 * x * x * x if x < 0.5 else 1 - (-2 * x + 2) ** 3 / 2


def mix(c1, c2, a):
    return tuple(int(c1[i] + (c2[i] - c1[i]) * a) for i in range(3))


def rgba(c, a=1.0):
    return (c[0], c[1], c[2], int(255 * clamp(a)))


def P(x, y):
    return (x * S, y * S)


def bezier(p0, p1, p2, p3, n=48):
    pts = []
    for i in range(n + 1):
        u = i / n
        a = (1 - u) ** 3
        b = 3 * (1 - u) ** 2 * u
        c = 3 * (1 - u) * u ** 2
        d = u ** 3
        pts.append((a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0],
                    a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1]))
    return pts


def path_at(pts, u):
    """Point at arc-length fraction u along polyline pts."""
    lens = [0.0]
    for i in range(1, len(pts)):
        lens.append(lens[-1] + math.dist(pts[i - 1], pts[i]))
    total = lens[-1]
    target = clamp(u) * total
    for i in range(1, len(pts)):
        if lens[i] >= target:
            seg_len = lens[i] - lens[i - 1] or 1
            k = (target - lens[i - 1]) / seg_len
            return (pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * k,
                    pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * k)
    return pts[-1]


# ------------------------------------------------------------------ glow sprites
_glow_cache = {}


def glow_sprite(color, radius):
    key = (color, radius)
    if key not in _glow_cache:
        r = int(radius * S)
        size = r * 6
        im = Image.new("L", (size, size), 0)
        ImageDraw.Draw(im).ellipse((size / 2 - r, size / 2 - r, size / 2 + r, size / 2 + r), fill=255)
        im = im.filter(ImageFilter.GaussianBlur(r * 0.7))
        _glow_cache[key] = (Image.new("RGB", (size, size), color), im)
    return _glow_cache[key]


def glow(frame, center, color, radius, strength):
    if strength <= 0.01:
        return
    rgb, mask = glow_sprite(color, radius)
    level = int(clamp(strength) * 20) / 20
    m = mask.point(lambda v: int(v * level))
    size = rgb.size[0]
    frame.paste(rgb, (int(center[0] * S - size / 2), int(center[1] * S - size / 2)), m)


# ------------------------------------------------------------------ logo
# Pillow re-drawing of assets/jaxon-logo.svg (viewBox 0 0 128 128), so the GIF
# needs no SVG rasteriser. Keep in sync with the SVG if the logo changes.
def _lerp_stops(stops, u):
    for (o0, c0), (o1, c1) in zip(stops, stops[1:]):
        if u <= o1:
            k = 0 if o1 == o0 else (u - o0) / (o1 - o0)
            return tuple(int(c0[i] + (c1[i] - c0[i]) * k) for i in range(4))
    return stops[-1][1]


def _hexa(h, a=1.0):
    h = h.lstrip("#")
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), int(255 * a))


def _lin_grad(n, k, x1, y1, x2, y2, stops):
    lut = [_lerp_stops(stops, i / 255) for i in range(256)]
    dx, dy = x2 - x1, y2 - y1
    l2 = dx * dx + dy * dy
    data = []
    for py in range(n):
        yy = (py + 0.5) / k - y1
        base = yy * dy / l2
        step = dx / l2 / k
        u = ((0.5 / k - x1) * dx) / l2 + base
        for _px in range(n):
            data.append(lut[int(clamp(u) * 255)])
            u += step
    im = Image.new("RGBA", (n, n))
    im.putdata(data)
    return im


def _rad_grad(n, k, cx, cy, r, stops):
    lut = [_lerp_stops(stops, i / 255) for i in range(256)]
    data = []
    for py in range(n):
        yy = (py + 0.5) / k - cy
        for px in range(n):
            xx = (px + 0.5) / k - cx
            data.append(lut[int(clamp(math.hypot(xx, yy) / r) * 255)])
    im = Image.new("RGBA", (n, n))
    im.putdata(data)
    return im


def render_logo(px):
    """Return the JaXon emblem as an RGBA image of px x px."""
    n = px * 4
    k = n / 128
    out = Image.new("RGBA", (n, n), (0, 0, 0, 0))

    def L(v):
        return v * k

    def apply(layer, mask, opacity=1.0):
        a = ImageChops.multiply(layer.getchannel("A"), mask)
        if opacity < 1:
            a = a.point(lambda v: int(v * opacity))
        layer = layer.copy()
        layer.putalpha(a)
        out.alpha_composite(layer)

    def solid(h, a=1.0):
        return Image.new("RGBA", (n, n), _hexa(h, a))

    def mask():
        m = Image.new("L", (n, n), 0)
        return m, ImageDraw.Draw(m)

    def stroke(pts, width, caps=True):
        m, d = mask()
        d.line([(L(x), L(y)) for x, y in pts], fill=255, width=max(1, round(L(width))), joint="curve")
        if caps:
            r = L(width) / 2
            for x, y in (pts[0], pts[-1]):
                d.ellipse((L(x) - r, L(y) - r, L(x) + r, L(y) + r), fill=255)
        return m

    # shield
    m, d = mask()
    d.rounded_rectangle((L(6), L(6), L(122), L(122)), radius=L(28), fill=255)
    apply(_lin_grad(n, k, 16, 8, 112, 120, [(0, _hexa("#182430")), (0.55, _hexa("#101720")),
                                           (1, _hexa("#0a0f15"))]), m)
    m, d = mask()
    d.rounded_rectangle((L(12), L(12), L(116), L(116)), radius=L(22), fill=255)
    apply(_rad_grad(n, k, 64, 60, 52, [(0, _hexa("#99dccc", 0.22)), (0.6, _hexa("#6ca8ff", 0.06)),
                                        (1, _hexa("#10161d", 0))]), m)
    m, d = mask()
    d.rounded_rectangle((L(4.75), L(4.75), L(123.25), L(123.25)), radius=L(29.25), outline=255,
                        width=round(L(2.5)))
    apply(_lin_grad(n, k, 12, 12, 116, 116, [(0, _hexa("#99dccc", 0.55)), (0.5, _hexa("#303e4b", 0.8)),
                                             (1, _hexa("#6ca8ff", 0.45))]), m)
    # orbit
    box = (L(25), L(25), L(103), L(103))
    m, d = mask()
    per = 12 / 39 * 180 / math.pi
    a0 = 0.0
    while a0 < 360:
        d.arc(box, a0, min(360, a0 + per / 2), fill=255, width=round(L(2)))
        a0 += per
    apply(solid("#303e4b"), m, 0.75)
    m, d = mask()
    d.arc(box, 221.9, 318.1, fill=255, width=round(L(2)))
    apply(solid("#99dccc"), m, 0.45)
    m, d = mask()
    d.arc(box, 41.9, 138.1, fill=255, width=round(L(2)))
    apply(solid("#6ca8ff"), m, 0.45)
    # J arm (blue) and X arm (mint)
    j = [(94, 32)] + bezier((46, 80), (37, 89), (27, 88), (24, 79), 32)
    apply(_lin_grad(n, k, 98, 26, 30, 104, [(0, _hexa("#a6ccff")), (0.5, _hexa("#6ca8ff")),
                                           (1, _hexa("#3b7be0"))]), stroke(j, 13))
    apply(_lin_grad(n, k, 28, 26, 100, 102, [(0, _hexa("#c4f7e8")), (0.45, _hexa("#99dccc")),
                                            (1, _hexa("#4ec98b"))]), stroke([(34, 32), (94, 92)], 13))
    # visor brow
    brow = [((1 - u) ** 2 * 34 + 2 * (1 - u) * u * 64 + u * u * 94,
             (1 - u) ** 2 * 32 + 2 * (1 - u) * u * 42 + u * u * 32) for u in (i / 32 for i in range(33))]
    apply(solid("#99dccc"), stroke(brow, 3.5), 0.85)
    # core diamond
    layer = Image.new("RGBA", (n, n), (0, 0, 0, 0))
    ImageDraw.Draw(layer).rounded_rectangle((L(53), L(51), L(75), L(73)), radius=L(5), fill=_hexa("#0d131a"),
                                            outline=_hexa("#99dccc"), width=round(L(2.5)))
    out.alpha_composite(layer.rotate(45, resample=Image.BICUBIC, center=(L(64), L(62))))
    d = ImageDraw.Draw(out)

    def dot(cx, cy, r, fill, ring=None, w=0):
        if ring:
            d.ellipse((L(cx - r - w / 2), L(cy - r - w / 2), L(cx + r + w / 2), L(cy + r + w / 2)), fill=_hexa(ring))
            r -= w / 2
        d.ellipse((L(cx - r), L(cy - r), L(cx + r), L(cy + r)), fill=_hexa(fill))

    dot(64, 62, 4.5, "#ecf2f5")
    dot(34, 32, 5, "#101720", "#c4f7e8", 3)
    dot(94, 92, 5, "#101720", "#4ec98b", 3)
    dot(42, 84, 4.5, "#101720", "#6ca8ff", 3)
    star = [(94, 21), (96.8, 29.2), (105, 32), (96.8, 34.8), (94, 43), (91.2, 34.8), (83, 32), (91.2, 29.2)]
    d.polygon([(L(x), L(y)) for x, y in star], fill=_hexa("#f5c451"))
    return out.resize((px, px), Image.LANCZOS)


_alpha_cache = {}


def paste_logo(frame, logo, xy, alpha=1.0):
    level = round(clamp(alpha) * 20) / 20
    if level <= 0:
        return
    key = (id(logo), level)
    if key not in _alpha_cache:
        _alpha_cache[key] = (logo.convert("RGB"), logo.getchannel("A").point(lambda v: int(v * level)))
    rgb, a = _alpha_cache[key]
    frame.paste(rgb, (int(xy[0]), int(xy[1])), a)


# ------------------------------------------------------------------ background
def make_background():
    bg = Image.new("RGB", (W * S, H * S), INK)
    d = ImageDraw.Draw(bg, "RGBA")
    # soft central light
    light = Image.new("L", (W * S, H * S), 0)
    ImageDraw.Draw(light).ellipse(P(150, 20) + P(700, 400), fill=110)
    light = light.filter(ImageFilter.GaussianBlur(120 * S))
    bg.paste(Image.new("RGB", bg.size, INK2), (0, 0), light)
    # dot grid
    for gx in range(20, W, 24):
        for gy in range(52, 440, 24):
            d.ellipse(P(gx - 0.7, gy - 0.7) + P(gx + 0.7, gy + 0.7), fill=rgba(LINE, 0.55))
    return bg


# ------------------------------------------------------------------ icons
def icon_check(d, cx, cy, s, color, a=1.0, w=2.4):
    pts = [P(cx - 0.5 * s, cy), P(cx - 0.15 * s, cy + 0.35 * s), P(cx + 0.5 * s, cy - 0.4 * s)]
    d.line(pts, fill=rgba(color, a), width=int(w * S), joint="curve")


def icon_cross(d, cx, cy, s, color, a=1.0, w=2.4):
    h = 0.4 * s
    d.line(P(cx - h, cy - h) + P(cx + h, cy + h), fill=rgba(color, a), width=int(w * S))
    d.line(P(cx - h, cy + h) + P(cx + h, cy - h), fill=rgba(color, a), width=int(w * S))



def icon_loop(d, cx, cy, s, color, a=1.0):
    r = 0.42 * s
    d.arc(P(cx - r, cy - r) + P(cx + r, cy + r), 40, 330, fill=rgba(color, a), width=int(2 * S))
    ang = math.radians(330)
    tip = (cx + r * math.cos(ang), cy + r * math.sin(ang))
    d.polygon([P(tip[0] + 0.22 * s, tip[1] - 0.02 * s), P(tip[0] - 0.12 * s, tip[1] - 0.2 * s),
               P(tip[0] - 0.02 * s, tip[1] + 0.18 * s)], fill=rgba(color, a))


def icon_arrow(d, x, cy, s, color, a=1.0):
    d.line(P(x, cy) + P(x + s, cy), fill=rgba(color, a), width=int(2 * S))
    d.polygon([P(x + s + 1, cy), P(x + s - 4, cy - 4), P(x + s - 4, cy + 4)], fill=rgba(color, a))




# ------------------------------------------------------------------ text
def text(d, xy, s, f, color, a=1.0, anchor="lm"):
    d.text(P(*xy), s, font=f, fill=rgba(color, a), anchor=anchor)


def text_w(s, f):
    return f.getlength(s) / S


def fit(kind, size, s, max_w):
    while size > 9 and text_w(s, font(kind, size)) > max_w:
        size -= 0.5
    return font(kind, size)



def path_upto(pts, u0, u1, n=40):
    return [path_at(pts, u0 + (u1 - u0) * i / n) for i in range(n + 1)]


def latest(items, t):
    cur, idx = items[0], 0
    for k, it in enumerate(items):
        if it[0] <= t:
            cur, idx = it, k
    return cur, idx


# ------------------------------------------------------------------ extra icons
def icon_terminal(d, cx, cy, color, a, k=1.0):
    c = rgba(color, a)
    w = max(2, int(3 * S * k))
    d.line([P(cx - 12 * k, cy - 9 * k), P(cx - 3 * k, cy), P(cx - 12 * k, cy + 9 * k)], fill=c, width=w, joint="curve")
    d.line(P(cx + 1 * k, cy + 9 * k) + P(cx + 13 * k, cy + 9 * k), fill=c, width=w)


def icon_role(d, kind, cx, cy, color, a, k=1.0):
    c = rgba(color, a)
    w = max(2, int(2.2 * S * k))
    if kind == "doc":
        d.rounded_rectangle(P(cx - 8 * k, cy - 10 * k) + P(cx + 8 * k, cy + 10 * k), radius=2 * S, outline=c, width=w)
        for j, ln in enumerate((9, 9, 6)):
            yy = cy + (-4 + j * 4.5) * k
            d.line(P(cx - 4 * k, yy) + P(cx + (-4 + ln) * k, yy), fill=c, width=w)
    elif kind in ("code", "helper"):
        dx = -2 * k if kind == "helper" else 0
        d.line([P(cx + dx - 6 * k, cy - 7 * k), P(cx + dx - 12 * k, cy), P(cx + dx - 6 * k, cy + 7 * k)],
               fill=c, width=w, joint="curve")
        d.line([P(cx + dx + 6 * k, cy - 7 * k), P(cx + dx + 12 * k, cy), P(cx + dx + 6 * k, cy + 7 * k)],
               fill=c, width=w, joint="curve")
        d.line(P(cx + dx + 2.5 * k, cy - 9 * k) + P(cx + dx - 2.5 * k, cy + 9 * k), fill=c, width=w)
        if kind == "helper":
            bx, by = cx + 11 * k, cy - 9 * k
            d.line(P(bx - 4.5 * k, by) + P(bx + 4.5 * k, by), fill=c, width=w)
            d.line(P(bx, by - 4.5 * k) + P(bx, by + 4.5 * k), fill=c, width=w)
    elif kind == "pen":
        body = [(cx + 5 * k, cy - 11 * k), (cx + 10 * k, cy - 6 * k), (cx - 3 * k, cy + 7 * k),
                (cx - 8 * k, cy + 2 * k)]
        d.polygon([P(x, y) for x, y in body], outline=c, width=w)
        d.line([P(cx - 8 * k, cy + 2 * k), P(cx - 11 * k, cy + 10 * k), P(cx - 3 * k, cy + 7 * k)],
               fill=c, width=w, joint="curve")
        d.line(P(cx + 1 * k, cy + 10 * k) + P(cx + 11 * k, cy + 10 * k), fill=c, width=w)
    elif kind == "lens":
        d.ellipse(P(cx - 9 * k, cy - 9 * k) + P(cx + 4 * k, cy + 4 * k), outline=c, width=w)
        d.line(P(cx + 3 * k, cy + 3 * k) + P(cx + 10 * k, cy + 10 * k), fill=c, width=int(w * 1.4))
    elif kind == "terminal":
        icon_terminal(d, cx, cy, color, a, k * 0.85)
    elif kind == "person":
        d.ellipse(P(cx - 5 * k, cy - 11 * k) + P(cx + 5 * k, cy - 1 * k), outline=c, width=w)
        d.arc(P(cx - 10 * k, cy + 2 * k) + P(cx + 10 * k, cy + 20 * k), 180, 360, fill=c, width=w)
    elif kind == "crew":
        for ox, oy in ((-8, 4), (8, 4), (0, -7)):
            d.ellipse(P(cx + (ox - 4.5) * k, cy + (oy - 4.5) * k) + P(cx + (ox + 4.5) * k, cy + (oy + 4.5) * k),
                      outline=c, width=w)



def icon_spark(d, cx, cy, r, color, a=1.0, core=None):
    """Four-point spark (the logo's gold star) - Master's mark and cue token."""
    k = 0.3
    pts = [(cx, cy - r), (cx + k * r, cy - k * r), (cx + r, cy), (cx + k * r, cy + k * r),
           (cx, cy + r), (cx - k * r, cy + k * r), (cx - r, cy), (cx - k * r, cy - k * r)]
    d.polygon([P(x, y) for x, y in pts], fill=rgba(color, a))
    if core:
        d.ellipse(P(cx - r * 0.22, cy - r * 0.22) + P(cx + r * 0.22, cy + r * 0.22), fill=rgba(core, a))


def icon_plus(d, cx, cy, s, color, a=1.0, w=2.4):
    h = 0.42 * s
    d.line(P(cx - h, cy) + P(cx + h, cy), fill=rgba(color, a), width=int(w * S))
    d.line(P(cx, cy - h) + P(cx, cy + h), fill=rgba(color, a), width=int(w * S))


def icon_pin(d, cx, cy, s, color, a=1.0):
    r = 0.26 * s
    d.ellipse(P(cx - r, cy - 0.32 * s - r) + P(cx + r, cy - 0.32 * s + r), fill=rgba(color, a))
    d.line(P(cx, cy - 0.32 * s) + P(cx, cy + 0.45 * s), fill=rgba(color, a), width=int(2 * S))


def icon_up(d, cx, cy, s, color, a=1.0, w=2.2):
    h = 0.42 * s
    d.line(P(cx, cy + h) + P(cx, cy - h), fill=rgba(color, a), width=int(w * S))
    d.line([P(cx - h * 0.8, cy - h * 0.1), P(cx, cy - h), P(cx + h * 0.8, cy - h * 0.1)],
           fill=rgba(color, a), width=int(w * S), joint="curve")


def icon_bubble(d, cx, cy, s, color, a=1.0):
    """Speech bubble: an answer left on the member's own board."""
    w, h = 0.5 * s, 0.32 * s
    d.rounded_rectangle(P(cx - w, cy - h - 1) + P(cx + w, cy + h - 1), radius=2.5 * S, outline=rgba(color, a),
                        width=int(1.5 * S))
    d.polygon([P(cx - 0.25 * s, cy + h - 1.5), P(cx - 0.32 * s, cy + h + 3), P(cx - 0.02 * s, cy + h - 1.5)],
              fill=rgba(color, a))
    for k in (-1, 0, 1):
        x = cx + k * 0.24 * s
        d.ellipse(P(x - 1, cy - 2) + P(x + 1, cy), fill=rgba(color, a))


def icon_eye(d, cx, cy, s, color, a=1.0):
    """Watching: Master follows along without stepping in."""
    w, h = 0.55 * s, 0.34 * s
    top = bezier((cx - w, cy), (cx - w * 0.4, cy - h * 1.3), (cx + w * 0.4, cy - h * 1.3), (cx + w, cy), 12)
    bot = bezier((cx + w, cy), (cx + w * 0.4, cy + h * 1.3), (cx - w * 0.4, cy + h * 1.3), (cx - w, cy), 12)
    d.line([P(*p) for p in top + bot[1:]], fill=rgba(color, a), width=int(1.5 * S), joint="curve")
    r = 0.17 * s
    d.ellipse(P(cx - r, cy - r) + P(cx + r, cy + r), fill=rgba(color, a))


def dashed_circle(d, cx, cy, r, color, a, w, n=16, phase=0.0):
    step = 360 / n
    for k in range(n):
        a0 = phase + k * step
        d.arc(P(cx - r, cy - r) + P(cx + r, cy + r), a0, a0 + step * 0.55, fill=rgba(color, a), width=int(w * S))


def dotted(d, pts, color, a, gap=7.0, r=1.1):
    if a <= 0.02:
        return
    lens = [0.0]
    for i in range(1, len(pts)):
        lens.append(lens[-1] + math.dist(pts[i - 1], pts[i]))
    s = 0.0
    while s <= lens[-1]:
        x, y = path_at(pts, s / lens[-1])
        d.ellipse(P(x - r, y - r) + P(x + r, y + r), fill=rgba(color, a))
        s += gap


# ------------------------------------------------------------------ cast & layout
# Left: the lead (Master) and its board. Right: the member list, one row per role
# (avatar | name + "e.g." model | board). Coder 2 is not a fixed row: once approved,
# a sub-row opens under Coder (the rows below slide down), and it closes again when
# Coder 2 leaves - so the list never carries an empty slot.
C2 = (132, 168, 214)       # Coder 2: same family as Coder, quieter
CAST = {
    "master": dict(name="Master", color=LEAD, icon="spark", r=32, w=2.8),
    "planner": dict(name="Planner", color=PLAN, icon="doc", r=20, w=2.2, model="Opus"),
    "coder": dict(name="Coder", color=CODE, icon="code", r=20, w=2.2, model="Kimi"),
    "coder2": dict(name="Coder 2", color=C2, icon="code", r=15, w=1.6),
    "reviewer": dict(name="Reviewer", color=REVIEW, icon="lens", r=20, w=2.2, model="GPT"),
    "writer": dict(name="Writer", color=WRITE, icon="pen", r=20, w=2.2, model="Gemini"),
}
ROWS = ["planner", "coder", "coder2", "reviewer", "writer"]
MEMBERS = ROWS
STATION = (28, 114, 772, 436)
DIVIDER_X = 288
FLOAT_C, FLOAT_W, FLOAT_H = (400, 80), 420, 44

MX, MY = 156, 226                      # Master, centred in the left panel
MASTER_BOARD = (92, 298, 220, 354)
LIST_Y0, LIST_Y1 = 128, 424            # member list band
ROW_X, SUB_DX = 334, 30                # avatar column; Coder 2 is indented one level
NAME_X = 368
BOARD_X0, BOARD_X1 = 490, 722
C2_WEIGHT = 0.7                         # Coder 2 sub-row height, relative to a full row
C2_SLOT_OPEN, C2_SLOT_CLOSE = (10.65, 11.15), (32.1, 32.65)

# right-margin bulge for board-to-board pulls (members read each other's boards)
SIDE_OFF = {("coder", "reviewer"): 30, ("coder2", "reviewer"): 17, ("reviewer", "writer"): 20,
            ("planner", "writer"): 36, ("coder", "coder2"): 17, ("reviewer", "coder"): 30}


def slot(t):
    """How open Coder 2's sub-row is (0 = absent, 1 = full)."""
    return ease(seg(t, *C2_SLOT_OPEN)) * (1 - ease(seg(t, *C2_SLOT_CLOSE)))


def row_y(key, t):
    ws = [C2_WEIGHT * slot(t) if k == "coder2" else 1.0 for k in ROWS]
    unit = (LIST_Y1 - LIST_Y0) / sum(ws)
    y = LIST_Y0
    for k, w in zip(ROWS, ws):
        if k == key:
            return y + w * unit / 2
        y += w * unit
    raise KeyError(key)


def home(key, t):
    if key == "master":
        return MX, MY
    return ROW_X + (SUB_DX if key == "coder2" else 0), row_y(key, t)


def board_rect(key, t):
    if key == "master":
        return MASTER_BOARD
    cy = row_y(key, t)
    if key == "coder2":
        return (BOARD_X0 + 16, cy - 15, BOARD_X1, cy + 15)
    return (BOARD_X0, cy - 20, BOARD_X1, cy + 20)


def _b(*p):
    return bezier(*p, n=44)


def _master_port(y_from):
    """Point on Master's rim facing a row at height y_from (right-hand side)."""
    th = math.atan2(clamp(y_from - MY, -150, 150), 210)
    r = CAST["master"]["r"] + 3
    return MX + r * math.cos(th), MY + r * math.sin(th)


def cue_path(dst, t):
    """Master's cue flight to a member's avatar (every cue starts at Master)."""
    ax, ay = home(dst, t)
    r = CAST[dst]["r"]
    p0 = _master_port(ay)
    return _b(p0, (p0[0] + 64, p0[1] + (ay - p0[1]) * 0.15), (ax - r - 64, ay), (ax - r - 4, ay))


def read_path(src, dst, t):
    """Dotted pull from the source board to the reader (members never dispatch)."""
    x0, y0, x1, y1 = board_rect(src, t)
    if dst == "master":
        gy = y1 + 8                                    # run in the gap under the row
        end = _master_port(gy)
        lead_in = bezier((x0 + 20, y1), (x0 + 20, gy), (x0 + 12, gy), (x0, gy), 8)
        run = [(x0, gy), (DIVIDER_X + 12, gy)]
        land = _b((DIVIDER_X + 12, gy), (DIVIDER_X - 50, gy), (end[0] + 60, end[1]), end)
        return lead_in + run[1:] + land[1:]
    dx0, dy0, dx1, dy1 = board_rect(dst, t)
    off = SIDE_OFF[(src, dst)] * 1.4
    ys, yd = (y0 + y1) / 2, (dy0 + dy1) / 2
    return _b((x1, ys), (x1 + off, ys), (dx1 + off, yd), (dx1, yd))


# ------------------------------------------------------------------ timeline
T_TOTAL = 34.9
T_FADE_OUT = (34.45, 34.9)
T_SHIP = 32.8

# status bar: (start, role, gerund, roles in focus)
SCENES = [
    (0.0, "master", "Briefing", {"master"}),
    (2.1, "master", "Dispatching", {"master", "planner"}),
    (3.2, "planner", "Planning", {"planner"}),
    (5.1, "master", "Deciding", {"master", "planner"}),
    (6.8, "coder", "Coding", {"coder"}),
    (8.8, "coder", "Requesting", {"coder", "master"}),
    (10.4, "master", "Onboarding", {"master", "coder", "coder2"}),
    (12.3, "coders", "Building", {"coder", "coder2"}),
    (16.0, "reviewer", "Reviewing", {"reviewer", "coder", "coder2"}),
    (18.9, "master", "Rerouting", {"master", "reviewer", "coder"}),
    (20.9, "coder", "Fixing", {"coder"}),
    (22.4, "reviewer", "Rechecking", {"reviewer", "coder"}),
    (23.95, "peers", "Syncing", {"reviewer", "coder"}),     # Reviewer <-> Coder direct, board to board
    (26.55, "reviewer", "Approving", {"reviewer", "coder"}),
    (27.7, "writer", "Documenting", {"writer", "master", "planner", "reviewer"}),
    (30.6, "master", "Offboarding", {"master", "coder2", "writer"}),
    (T_SHIP, "master", "Shipping", set(CAST)),
]
STATUS_ROLE = {"master": ("Master", LEAD), "planner": ("Planner", PLAN), "coder": ("Coder", CODE),
               "coders": ("Coders", CODE), "reviewer": ("Reviewer", REVIEW), "writer": ("Writer", WRITE),
               "peers": ("Peers", (REVIEW, CODE))}       # two words only: the frame already shows who
# Reviewer <-> Coder direct exchange (no cue, no relay); Master only watches
T_PEER = (23.95, 26.9)
FOCUS_DIM = 0.5

CUES = [  # (t0, t1, target)
    (2.3, 3.0, "planner"),
    (6.6, 7.2, "coder"),
    (12.4, 13.0, "coder"), (12.4, 13.1, "coder2"),          # two cues at once
    (16.1, 16.7, "reviewer"),
    (20.2, 20.8, "coder"),                                  # re-cue after the failed review
    (22.4, 23.0, "reviewer"),
    (27.9, 28.5, "writer"),                                 # docs once the review passes
]
READS = [  # (t0, t1, source board, reader)
    (5.3, 6.1, "planner", "master"),
    (9.6, 10.3, "coder", "master"),
    (14.2, 14.9, "coder", "coder2"),
    (16.9, 17.6, "coder", "reviewer"), (17.2, 17.9, "coder2", "reviewer"),
    (19.0, 19.7, "reviewer", "master"),
    (23.1, 23.7, "coder", "reviewer"),
    # direct exchange: each side reads the other's board; Master reads along, never relays
    (24.1, 24.75, "reviewer", "coder"), (24.3, 24.95, "reviewer", "master"),
    (25.8, 26.45, "coder", "reviewer"), (26.0, 26.65, "coder", "master"),
    (27.05, 27.65, "reviewer", "master"),                  # the formal verdict
    (28.6, 29.3, "planner", "writer"), (28.9, 29.55, "reviewer", "writer"),
    (30.7, 31.3, "writer", "master"),
    (30.9, 31.6, "coder2", "master"),                       # hand-in before leaving
]
WORK = {  # (t0, t1, spin speed)
    "planner": [(3.0, 4.9, 1.0)],
    "coder": [(7.2, 11.2, 1.0), (13.0, 15.6, 1.15), (20.8, 22.2, 1.0), (24.75, 25.75, 0.9)],
    "coder2": [(13.1, 15.8, 0.75)],
    "reviewer": [(16.7, 18.6, 0.9), (23.0, 24.0, 0.9), (26.3, 26.95, 0.9)],
    "writer": [(28.5, 30.3, 0.95)],
}
THINK = [(5.9, 6.6), (10.25, 10.65), (19.55, 20.2), (27.55, 27.9), (32.45, 32.9)]
WRITES = {  # (t0, t1, lines written)
    "master": [(0.4, 1.9, 2), (6.15, 6.55, 1), (19.85, 20.15, 1), (27.65, 27.9, 1), (32.9, 33.3, 1)],
    "planner": [(3.2, 4.8, 3)],
    "coder": [(7.5, 9.0, 2), (10.4, 11.1, 1),
              (13.1, 13.8, 1), (14.0, 14.6, 1), (14.8, 15.5, 1),
              (21.0, 22.0, 1), (24.95, 25.55, 1)],
    "coder2": [(13.3, 14.2, 1), (14.95, 15.7, 2)],
    "reviewer": [(17.7, 18.5, 2), (23.55, 23.95, 1), (26.5, 26.9, 1)],
    "writer": [(29.0, 29.6, 1), (29.65, 30.2, 2)],
}
MARKS = {  # (t, kind) - the latest one wins; None clears
    "master": [(0.0, None), (6.55, "pin"), (10.6, "approve"), (13.0, None), (20.15, "pin"),
               (20.8, None), (24.05, "eye"), (26.9, None), (27.9, "pin"), (28.5, None), (33.3, "check")],
    "planner": [(0.0, None), (4.9, "check")],
    "coder": [(0.0, None), (9.0, "plus"), (11.2, "check"), (13.0, None), (15.6, "check"),
              (20.8, None), (22.2, "check"), (24.75, None), (25.75, "reply"), (27.0, "check")],
    "coder2": [(0.0, None), (15.8, "check"), (30.8, "up")],
    "reviewer": [(0.0, None), (18.6, "cross"), (23.0, None), (23.95, "ask"), (27.0, "check")],
    "writer": [(0.0, None), (30.3, "check")],
}
# Coder 2 lifecycle: sub-row opens -> queued ghost -> effective -> hand-in -> leave -> sub-row closes
C2_QUEUE, C2_JOIN, C2_TETHER = (10.9, 11.25), (11.4, 11.9), (11.15, 11.6)
C2_DIM, C2_UNTETHER, C2_LEAVE = (31.6, 31.9), (31.8, 32.1), (31.9, 32.4)


def ghost_vis(t):
    return ease(seg(t, *C2_QUEUE)) * (1 - ease(seg(t, *C2_JOIN)))


def c2_vis(t):
    return ease(seg(t, *C2_JOIN)) * (1 - ease(seg(t, *C2_LEAVE)))


def focus_alpha(key, t):
    sc, idx = latest(SCENES, t)

    def f(s):
        return 1.0 if key in s[3] else FOCUS_DIM
    if idx == 0:
        return f(sc)
    k = ease(seg(t, sc[0], sc[0] + 0.3))
    return f(SCENES[idx - 1]) * (1 - k) + f(sc) * k


def working(key, t):
    for t0, t1, sp in WORK.get(key, []):
        if t0 - 0.2 <= t <= t1 + 0.2:
            return min(ease(seg(t, t0 - 0.2, t0)), 1 - ease(seg(t, t1, t1 + 0.2))), sp, t0
    return 0.0, 1.0, 0.0


def lines_written(key, t):
    return sum(n * ease(seg(t, t0, t1)) for t0, t1, n in WRITES.get(key, []))


def writing(key, t):
    return any(t0 <= t <= t1 for t0, t1, _n in WRITES.get(key, []))


def avatar_pos(key, t):
    cx, cy = home(key, t)
    a, sp, t0 = working(key, t)
    bob = 1.6 * a * math.sin((t - t0) * 7.5 * sp)
    if key == "coder2":
        cx += 10 * ease(seg(t, *C2_LEAVE))      # steps out of the list as it leaves
    return cx, cy - bob


# ------------------------------------------------------------------ drawing
def draw_header(d, frame, logos):
    paste_logo(frame, logos["small"], P(26, 14))
    f = font("bold", 21)
    x = 64
    for part, col in (("Ja", TEXT), ("X", MINT), ("on", TEXT)):
        text(d, (x, 29), part, f, col)
        x += text_w(part, f)
    text(d, (x + 7, 29.5), "Agents", font("regular", 21), MUTED)
    label = "ILLUSTRATIVE DEMO"
    f = font("mono", 10.5)
    w = text_w(label, f) + 20
    d.rounded_rectangle(P(W - 28 - w, 18) + P(W - 28, 40), radius=11 * S, outline=rgba(MUTED, 0.7), width=S)
    text(d, (W - 28 - w / 2, 29), label, f, MUTED, anchor="mm")


def draw_station(d, frame, t, logos):
    fin = ease(seg(t, T_SHIP, T_SHIP + 0.6))
    x0, y0, x1, y1 = STATION
    d.rounded_rectangle(P(x0, y0) + P(x1, y1), radius=18 * S, fill=rgba(INK, 0.32),
                        outline=rgba(mix(LINE, OK, fin * 0.7), 0.9), width=int(1.4 * S))
    # quiet split between the lead (left) and the member list (right)
    for y in range(y0 + 22, y1 - 18, 9):
        d.ellipse(P(DIVIDER_X - 0.8, y - 0.8) + P(DIVIDER_X + 0.8, y + 0.8), fill=rgba(LINE, 0.9))
    # the shared emblem marks the station that hosts the members
    d.rounded_rectangle(P(x0 + 14, y0 - 11) + P(x0 + 38, y0 + 11), radius=7 * S, fill=rgba(INK))
    paste_logo(frame, logos["tiny"], P(x0 + 16, y0 - 10))


def draw_floater(d, t):
    """Quiet, fixed status bar: no motion, no glow; only the words fade (0.25 s per change)."""
    cx, cy = FLOAT_C
    d.rounded_rectangle(P(cx - FLOAT_W / 2, cy - FLOAT_H / 2) + P(cx + FLOAT_W / 2, cy + FLOAT_H / 2),
                        radius=FLOAT_H / 2 * S, fill=rgba(PANEL, 0.75), outline=rgba(LINE, 0.9), width=int(1.2 * S))
    sc, idx = latest(SCENES, t)
    if idx > 0 and t < sc[0] + 0.12:          # old words out, then new words in - never overlapping
        _status(d, SCENES[idx - 1], 1 - ease(seg(t, sc[0], sc[0] + 0.12)))
        return
    _status(d, sc, ease(seg(t, sc[0] + 0.12, sc[0] + 0.25)) if idx > 0 else 1.0)


def _status(d, sc, a):
    if a <= 0.02:
        return
    _t, role, word, _f = sc
    fb, fr = font("bold", 26), font("regular", 26)
    dash = " \u2014 "
    if role == "peers":
        _status_peers(d, STATUS_ROLE[role], word, a, fb, fr, dash)
        return
    label, col = STATUS_ROLE[role]
    wl, wd, ww = text_w(label, fb), text_w(dash, fr), text_w(word, fb)
    x = FLOAT_C[0] - (wl + wd + ww) / 2 + 8
    cy = FLOAT_C[1] - 1
    d.ellipse(P(x - 22, cy - 4) + P(x - 14, cy + 4), fill=rgba(mix(col, MUTED, 0.4), a * 0.9))
    text(d, (x, cy), label, fb, mix(col, MUTED, 0.45), a * 0.9)
    text(d, (x + wl, cy), dash, fr, DIM, a)
    text(d, (x + wl + wd, cy), word, fb, mix(TEXT, MUTED, 0.5), a * 0.9)


def _status_peers(d, role, word, a, fb, fr, dash):
    """'Peers - Syncing': still two words; the role word blends Reviewer pink into Coder blue."""
    label, (c1, c2) = role
    wl, wd, ww = text_w(label, fb), text_w(dash, fr), text_w(word, fb)
    x = FLOAT_C[0] - (wl + wd + ww) / 2 + 8
    cy = FLOAT_C[1] - 1
    d.pieslice(P(x - 22, cy - 4) + P(x - 14, cy + 4), 90, 270, fill=rgba(mix(c1, MUTED, 0.4), a * 0.9))
    d.pieslice(P(x - 22, cy - 4) + P(x - 14, cy + 4), 270, 90, fill=rgba(mix(c2, MUTED, 0.4), a * 0.9))
    n = len(label)
    for i, ch in enumerate(label):         # per-glyph gradient, kerning kept via prefix widths
        col = mix(c1, c2, i / max(1, n - 1))
        text(d, (x + text_w(label[:i], fb), cy), ch, fb, mix(col, MUTED, 0.45), a * 0.9)
    text(d, (x + wl, cy), dash, fr, DIM, a)
    text(d, (x + wl + wd, cy), word, fb, mix(TEXT, MUTED, 0.5), a * 0.9)


def draw_peer_thread(d, t):
    """While Reviewer and Coder talk directly, a faint open thread joins their two boards."""
    t0, t1 = T_PEER
    a = min(ease(seg(t, t0, t0 + 0.3)), 1 - ease(seg(t, t1 - 0.2, t1 + 0.2)))
    if a <= 0.01:
        return
    pts = read_path("reviewer", "coder", t)
    n = len(pts) - 1
    for i in range(n):
        col = mix(REVIEW, CODE, i / n)
        d.line(P(*pts[i]) + P(*pts[i + 1]), fill=rgba(col, 0.32 * a), width=int(1.3 * S))


def draw_reads(d, t):
    for t0, t1, src, dst in READS:
        if not (t0 - 0.15 <= t <= t1 + 0.25):
            continue
        pts = read_path(src, dst, t)
        a = min(ease(seg(t, t0 - 0.15, t0)), 1 - ease(seg(t, t1, t1 + 0.25)))
        dotted(d, pts, MUTED, 0.55 * a)
        col = CAST[src]["color"]
        u0 = seg(t, t0, t1) * 1.6
        for k in range(3):
            u = u0 - k * 0.3
            if 0 <= u <= 1:
                x, y = path_at(pts, u)
                d.ellipse(P(x - 3.6, y - 3.6) + P(x + 3.6, y + 3.6), fill=rgba(INK, a),
                          outline=rgba(col, a), width=int(1.6 * S))


def draw_cues(d, frame, t):
    for t0, t1, dst in CUES:
        if not (t0 - 0.1 <= t <= t1 + 0.35):
            continue
        pts = cue_path(dst, t)
        u = ease(seg(t, t0, t1))
        gone = ease(seg(t, t1, t1 + 0.35))
        # faint guide only while this cue is in flight
        d.line([P(*p) for p in pts], fill=rgba(LEAD, 0.16 * (1 - gone) * ease(seg(t, t0 - 0.1, t0 + 0.1))),
               width=int(1.2 * S))
        if t <= t1 + 0.05:
            trail = path_upto(pts, max(0.0, u - 0.22), u, 16)
            d.line([P(*p) for p in trail], fill=rgba(LEAD, 0.75), width=int(3 * S), joint="curve")
            x, y = path_at(pts, u)
            glow(frame, (x, y), LEAD, 11, 0.85)
            icon_spark(d, x, y, 9, LEAD, 1.0, core=(255, 246, 214))
        # arrival ripple at the receiver
        if t >= t1:
            ax, ay = avatar_pos(dst, t)
            rr = CAST[dst]["r"] + 4 + 12 * ease(seg(t, t1, t1 + 0.35))
            d.ellipse(P(ax - rr, ay - rr) + P(ax + rr, ay + rr), outline=rgba(LEAD, 0.8 * (1 - gone)),
                      width=int(2 * S))


def draw_avatar(d, frame, key, t):
    m = CAST[key]
    col, r = m["color"], m["r"]
    vis = 1.0
    hx, hy = home(key, t)
    if key == "coder2":
        g = ghost_vis(t)
        if g > 0.01:   # queued: approved, waiting for Coder's turn to end
            dashed_circle(d, hx, hy, r, col, 0.6 * g, 1.4, 14, t * 40)
            text(d, (hx + r + 10, hy), m["name"], font("bold", 13), col, 0.45 * g, anchor="lm")
        vis = c2_vis(t)
        if vis <= 0.01:
            return
    fa = focus_alpha(key, t)
    a = vis * (0.45 + 0.55 * fa)
    cx, cy = avatar_pos(key, t)
    wk, sp, t0 = working(key, t)
    if key == "master":
        glow(frame, (cx, cy), LEAD, 36, 0.18 + 0.32 * fa)
    elif wk > 0:
        glow(frame, (cx, cy), col, r + 6, 0.5 * wk * vis)
    if key == "coder2" and C2_JOIN[0] < t < C2_JOIN[1] + 0.4:   # effective: one ring
        k = seg(t, C2_JOIN[0], C2_JOIN[1] + 0.4)
        rr = r + 3 + 12 * k
        d.ellipse(P(cx - rr, cy - rr) + P(cx + rr, cy + rr), outline=rgba(col, 0.7 * (1 - k)), width=int(1.6 * S))
    d.ellipse(P(cx - r, cy - r) + P(cx + r, cy + r), fill=rgba(PANEL, vis), outline=rgba(col, a),
              width=int(m["w"] * S))
    if m["icon"] == "spark":
        icon_spark(d, cx, cy, 16, LEAD, a, core=PANEL)
    else:
        icon_role(d, m["icon"], cx, cy, col, a, r / 20)
    if wk > 0:
        ang = ((t - t0) * 400 * sp) % 360
        rr = r + 5
        bw = int((2.6 if key != "coder2" else 2.0) * S)
        d.arc(P(cx - rr, cy - rr) + P(cx + rr, cy + rr), ang, ang + 110, fill=rgba(col, wk * vis), width=bw)
        if key in ("coder", "coder2"):
            d.arc(P(cx - rr, cy - rr) + P(cx + rr, cy + rr), ang + 180, ang + 230,
                  fill=rgba(col, 0.6 * wk * vis), width=bw)
    for q0, q1 in THINK if key == "master" else ():
        if q0 <= t <= q1 + 0.15:
            ta = min(ease(seg(t, q0, q0 + 0.15)), 1 - ease(seg(t, q1, q1 + 0.15)))
            for k in range(3):
                ang = t * 5.5 + k * 2 * math.pi / 3
                x, y = cx + (r + 9) * math.cos(ang), cy + (r + 9) * math.sin(ang)
                d.ellipse(P(x - 2.6, y - 2.6) + P(x + 2.6, y + 2.6), fill=rgba(LEAD, ta))
    if key == "master" and t >= T_SHIP + 0.4:
        k = seg(t, T_SHIP + 0.4, T_SHIP + 1.4)
        for off in (0.0, 0.35):
            kk = clamp(k - off)
            if 0 < kk < 1:
                rr = r + 5 + 22 * ease(kk)
                d.ellipse(P(cx - rr, cy - rr) + P(cx + rr, cy + rr), outline=rgba(LEAD, 0.7 * (1 - kk)),
                          width=int(2 * S))
    # name (+ example model)
    if key == "master":
        text(d, (hx, hy + r + 20), m["name"], font("bold", 18), mix(INK, LEAD, a), anchor="mm")
    elif key == "coder2":
        text(d, (cx + r + 10, hy), m["name"], font("bold", 13), mix(INK, col, a), vis, anchor="lm")
    else:
        text(d, (NAME_X, hy - 9), m["name"], font("bold", 16), mix(INK, col, a), anchor="lm")
        draw_model_tag(d, NAME_X, hy + 11, m["model"], col, a)


def draw_model_tag(d, x0, cy, model, col, a):
    """Static 'e.g. <model>' pill under a role name: an example pairing, not a fixed config."""
    fe, fm = font("regular", 11), font("bold", 12.5)
    pre = "e.g. "
    we, wm = text_w(pre, fe), text_w(model, fm)
    w = we + wm + 16
    d.rounded_rectangle(P(x0 - 2, cy - 9) + P(x0 - 2 + w, cy + 9), radius=9 * S, fill=rgba(INK, 0.9),
                        outline=rgba(mix(LINE, col, 0.45), 0.55 + 0.45 * a), width=S)
    x = x0 - 2 + 8
    text(d, (x, cy), pre, fe, MUTED, 0.6 + 0.3 * a)
    text(d, (x + we, cy), model, fm, mix(col, TEXT, 0.35), 0.55 + 0.45 * a)


BOARD_W = [0.92, 0.66, 0.84, 0.54, 0.76, 0.62, 0.88, 0.7]


def draw_board(d, frame, key, t):
    m = CAST[key]
    col = m["color"]
    x0, y0, x1, y1 = board_rect(key, t)
    small = key == "coder2"
    vis = 1.0
    if small:
        vis = ease(seg(t, *C2_JOIN))
        if vis <= 0.01:
            return
        vis *= 1 - 0.68 * ease(seg(t, *C2_DIM))     # handed in: kept, dark ...
        vis *= 1 - ease(seg(t, C2_LEAVE[0] + 0.1, C2_SLOT_CLOSE[0] + 0.2))   # ... until the sub-row closes
        if vis <= 0.01:
            return
    fa = focus_alpha(key, t)
    a = vis * (0.5 + 0.5 * fa)
    fin = ease(seg(t, T_SHIP + 0.5, T_SHIP + 1.1))
    being_read = 0.0
    for r0, r1, src, _dst in READS:
        if src == key:
            being_read = max(being_read, min(ease(seg(t, r0 - 0.15, r0)), 1 - ease(seg(t, r1, r1 + 0.25))))
    edge = mix(LINE, col, 0.35 + 0.45 * max(being_read, 1.0 if writing(key, t) else 0.0))
    if not (small and t > C2_DIM[0]):
        edge = mix(edge, OK, 0.7 * fin)
    d.rounded_rectangle(P(x0, y0) + P(x1, y1), radius=(6 if small else 8) * S, fill=rgba(PANEL2, vis),
                        outline=rgba(edge, a), width=int((1.2 if small else 1.5) * S))
    d.rounded_rectangle(P(x0 + 5, y0 + 6) + P(x0 + 8, y1 - 6), radius=S, fill=rgba(col, a * 0.85))
    # abstract content: newest stripe at the bottom, scrolling as more are written
    rows = 4 if key == "master" else 3
    n = lines_written(key, t)
    sp = 8.0 if small else 10.0
    top = y0 + (7 if small else 9) + (2 if key == "master" else 0)
    lx0 = x0 + 14
    lw = (x1 - 12) - lx0
    base = max(0.0, n - rows)
    for k in range(int(base), int(math.ceil(n))):
        y = top + (k - base) * sp
        frac = clamp(n - k)
        fade = 1 - clamp(base - k)
        if fade <= 0:
            continue
        w = lw * BOARD_W[(k + len(key)) % len(BOARD_W)] * frac
        newest = k == int(math.ceil(n)) - 1
        lc = col if newest and writing(key, t) else mix(col, MUTED, 0.5)
        d.rounded_rectangle(P(lx0, y) + P(lx0 + max(w, 2), y + (3 if small else 3.6)), radius=S,
                            fill=rgba(lc, a * fade * (0.95 if newest else 0.7)))
        if newest and writing(key, t):
            cx = lx0 + w + 3
            d.rectangle(P(cx, y - 1) + P(cx + 2, y + 4.6), fill=rgba(TEXT, a * (0.5 + 0.5 * math.sin(t * 14))))
    # status sticker on the corner
    (mt, kind), _ = latest(MARKS[key], t)
    if kind is None:
        return
    pop = ease(seg(t, mt, mt + 0.25))
    rr = (7 if small else 9) * (0.6 + 0.4 * pop)
    sx, sy = x1 - 1, y0 + 1
    kc = {"check": OK, "approve": OK, "cross": BAD, "plus": col, "pin": LEAD, "up": col,
          "ask": col, "reply": col, "eye": LEAD}[kind]
    ring = LEAD if kind == "approve" else kc
    if kind == "plus" and t < 11.2:      # a raised hand keeps pulsing until it is answered
        pr = rr + 3 + 5 * ((t * 1.6) % 1)
        d.ellipse(P(sx - pr, sy - pr) + P(sx + pr, sy + pr), outline=rgba(kc, a * 0.7 * (1 - (t * 1.6) % 1)),
                  width=int(1.4 * S))
    d.ellipse(P(sx - rr, sy - rr) + P(sx + rr, sy + rr), fill=rgba(PANEL, a), outline=rgba(ring, a * pop),
              width=int(1.8 * S))
    s = rr * 1.25
    if kind in ("check", "approve"):
        icon_check(d, sx, sy, s, kc, a * pop, 2.0)
    elif kind == "cross":
        icon_cross(d, sx, sy, s, kc, a * pop, 2.0)
    elif kind == "plus":
        icon_plus(d, sx, sy, s, kc, a * pop, 2.0)
    elif kind == "pin":
        icon_pin(d, sx, sy, s, kc, a * pop)
    elif kind == "up":
        icon_up(d, sx, sy, s, kc, a * pop, 1.8)
    elif kind == "ask":
        text(d, (sx, sy + 0.5), "?", font("bold", 13), kc, a * pop, anchor="mm")
    elif kind == "reply":
        icon_bubble(d, sx, sy, s, kc, a * pop)
    elif kind == "eye":
        icon_eye(d, sx, sy, s, kc, a * pop)


def draw_tether(d, t):
    """Coder 2 hangs off Coder as a tree branch (list hierarchy); it retracts when Coder 2 leaves."""
    s = slot(t)
    if s <= 0.01:
        return
    cx, cy = home("coder", t)
    hx, hy = home("coder2", t)
    pts = [(cx, cy + CAST["coder"]["r"] + 4)] + \
        bezier((cx, hy - 8), (cx, hy - 2), (cx + 2, hy), (cx + 8, hy), 8) + [(hx - CAST["coder2"]["r"] - 4, hy)]
    col = mix(CODE, C2, 0.5)
    queued = ease(seg(t, C2_TETHER[0] - 0.3, C2_TETHER[0])) * (1 - ease(seg(t, *C2_TETHER)))
    if queued > 0.01:                           # approved but not yet effective: a dotted stub
        dotted(d, pts, col, 0.6 * queued, gap=5, r=1.0)
    joined = ease(seg(t, *C2_TETHER))
    if joined <= 0.01:
        return
    k = ease(seg(t, *C2_UNTETHER))
    gone = ease(seg(t, C2_UNTETHER[1], C2_UNTETHER[1] + 0.2))
    a = 0.65 * joined * (1 - gone)
    if a <= 0.01:
        return
    part = path_upto(pts, 0.0, 1.0 - k, 24)     # retracts back toward Coder
    if len(part) > 1 and k < 0.98:
        d.line([P(*p) for p in part], fill=rgba(col, a), width=int(1.4 * S), joint="curve")


def render_frame(t, bg, logos):
    frame = bg.copy()
    d = ImageDraw.Draw(frame, "RGBA")
    draw_header(d, frame, logos)
    draw_station(d, frame, t, logos)
    draw_floater(d, t)
    draw_tether(d, t)
    draw_peer_thread(d, t)
    for key in ["master"] + MEMBERS:
        draw_board(d, frame, key, t)
    draw_reads(d, t)
    for key in ["master"] + MEMBERS:
        draw_avatar(d, frame, key, t)
    draw_cues(d, frame, t)
    fade = min(seg(t, 0, 0.3), 1 - seg(t, *T_FADE_OUT))
    if fade < 1:
        frame = Image.blend(bg, frame, ease(fade))
    return frame.resize((W, H), Image.LANCZOS)


def build_palette(sheet):
    """Exact role/state colours (at a few blend levels over the ink) + median cut for the rest.

    A pure median cut is dominated by the dark background and drifts the small, saturated
    role colours (purple -> grey, green -> teal); pinning them keeps every role recognisable.
    """
    keys = [LEAD, PLAN, CODE, C2, REVIEW, OK, BAD, MINT, BLUE, TEXT, MUTED, DIM, LINE, (255, 246, 214)]
    fixed = []
    for c in keys:
        for k in (1.0, 0.78, 0.58, 0.42, 0.28):
            v = mix(PANEL, c, k)
            if v not in fixed:
                fixed.append(v)
    for c in (LEAD, PLAN, CODE, C2, REVIEW, WRITE):   # muted role tints: status words, board stripes
        for v in (mix(c, MUTED, 0.45), mix(c, MUTED, 0.5), mix(PANEL2, mix(c, MUTED, 0.5), 0.7)):
            if v not in fixed:
                fixed.append(v)
    for k in range(12):                       # the background light: smooth ink ramp, no rings
        v = mix(INK, INK2, k / 11)
        if v not in fixed:
            fixed.append(v)
    for c in (LEAD, CODE, PLAN, REVIEW, C2):  # faint halos
        for k in (0.05, 0.1, 0.16, 0.24):
            fixed.append(mix(INK2, c, k))
    rest = COLORS - len(fixed)
    cut = sheet.quantize(colors=rest, method=Image.Quantize.MEDIANCUT).getpalette()[: 3 * rest]
    flat = [ch for c in fixed for ch in c] + cut
    # pad with a colour the art never uses, so no pixel can land on the transparent index
    flat += [255, 0, 255] * (256 - len(flat) // 3)
    pal = Image.new("P", (1, 1))
    pal.putpalette(flat)
    return pal


def main():
    ap = argparse.ArgumentParser()
    here = os.path.dirname(os.path.abspath(__file__))
    ap.add_argument("--out", default=os.path.join(here, "..", "jaxon-demo.gif"))
    ap.add_argument("--logo", default=None,
                    help="optional square PNG to use instead of the built-in redraw of assets/jaxon-logo.svg")
    ap.add_argument("--scale", type=float, default=1.0, help="output size factor (1 = 800x450)")
    ap.add_argument("--grid-cs", type=int, default=4, help="render grid, centiseconds")
    ap.add_argument("--min-cs", type=int, default=16, help="shortest time one kept frame is shown")
    ap.add_argument("--max-cs", type=int, default=24, help="longest time before a forced refresh")
    ap.add_argument("--change-px", type=int, default=2000, help="pixels that must change to keep a frame")
    ap.add_argument("--refresh-cs", type=int, default=100,
                    help="every so often a kept frame is exact, clearing lossy residue")
    ap.add_argument("--lossy", type=int, default=16, help="delta tolerance per channel (0 = exact)")
    ap.add_argument("--frame", type=float, default=None, help="render a single PNG at time t (preview)")
    args = ap.parse_args()

    if args.logo:
        big = Image.open(args.logo).convert("RGBA").resize((88 * S, 88 * S), Image.LANCZOS)
    else:
        big = render_logo(88 * S)
    logos = {"small": big.resize((30 * S, 30 * S), Image.LANCZOS),
             "tiny": big.resize((20 * S, 20 * S), Image.LANCZOS)}

    bg = make_background()
    if args.frame is not None:
        render_frame(args.frame, bg, logos).save(os.path.splitext(args.out)[0] + f"-{args.frame:.1f}.png")
        return

    # Frame budget: render on a fine grid, then keep only the frames that earn their bytes.
    # A frame is kept once at least `min_cs` has passed AND the picture moved noticeably
    # (>= `change_px` pixels differ from what is on screen), or when `max_cs` has passed
    # (that frame is an exact refresh). Lossy deltas (`--lossy`) skip sub-perceptual change; an exact frame every `--refresh-cs` clears
    # any residue. Each kept frame is shown until the next kept one, so
    # the timeline and total length are unchanged; quiet stretches simply hold longer.
    grid = args.grid_cs
    OW, OH = round(W * args.scale), round(H * args.scale)

    def shot(t):
        im = render_frame(t, bg, logos)
        return im if (OW, OH) == (W, H) else im.resize((OW, OH), Image.LANCZOS)
    step = grid / 100
    n = int(round(T_TOTAL / step))

    # one global palette -> no flicker between frames
    samples = [shot(k * step) for k in range(0, n, max(1, n // 32))]
    sheet = Image.new("RGB", (OW, OH * len(samples)))
    for k, im in enumerate(samples):
        sheet.paste(im, (0, OH * k))
    pal = build_palette(sheet)
    tidx = COLORS                              # transparent index = "same as before"
    pal_bytes = pal.getpalette()[: 3 * COLORS] + [0, 0, 0]

    def as_rgb(idx):
        p = Image.frombytes("P", idx.size, idx.tobytes())
        p.putpalette(pal_bytes)
        return p.convert("RGB")

    def keep_mask(cur, shown, tol):
        """255 where `cur` still looks like `shown` (within `tol` per channel)."""
        if tol <= 0:
            return ImageChops.difference(cur, shown).point(lambda v: 255 if v == 0 else 0)
        r, g, b = ImageChops.difference(as_rgb(cur), as_rgb(shown)).split()
        diff = ImageChops.lighter(ImageChops.lighter(r, g), b)
        return diff.point(lambda v, t=tol: 255 if v <= t else 0)

    out, times = [], []
    shown, last, last_exact = None, 0, 0
    for k in range(n):
        im = shot(k * step).quantize(palette=pal, dither=Image.Dither.NONE)
        cur = Image.frombytes("L", im.size, im.tobytes())
        if shown is None:
            idx, shown = cur, cur
        else:
            gap = (k - last) * grid
            if gap < args.min_cs:
                continue
            exact = (k - last_exact) * grid >= args.refresh_cs
            keep = keep_mask(cur, shown, 0 if exact else args.lossy)
            moved = OW * OH - keep.histogram()[255]
            if moved < args.change_px and gap < args.max_cs:
                continue
            if gap >= args.max_cs and not exact and moved < args.change_px:
                exact, keep = True, keep_mask(cur, shown, 0)   # quiet stretch: exact refresh
            if exact:
                last_exact = k
            idx = cur.copy()
            idx.paste(tidx, mask=keep)
            shown = shown.copy()
            shown.paste(cur, mask=ImageChops.invert(keep))
        last = k
        p = Image.frombytes("P", im.size, idx.tobytes())
        p.putpalette(pal_bytes)
        out.append(p)
        times.append(k * grid)
    times.append(round(T_TOTAL * 100))
    durations = [(times[i + 1] - times[i]) * 10 for i in range(len(out))]
    out[0].save(os.path.abspath(args.out), save_all=True, append_images=out[1:], duration=durations, loop=0, palette=bytes(pal_bytes),
                optimize=False, disposal=1, transparency=tidx)
    n = len(out)
    print(f"wrote {os.path.abspath(args.out)}: {n} frames, {os.path.getsize(args.out) / 1e6:.2f} MB")


if __name__ == "__main__":
    main()
