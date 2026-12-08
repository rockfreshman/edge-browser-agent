"""把 1280x800 的网页背景和侧边栏拼成商店截图。"""
from PIL import Image, ImageFilter

BG = "store/page-bg.png"
PANEL = "docs/panel.png"
OUT = "store/screenshot-1280x800.png"

W, H = 1280, 800

bg = Image.open(BG).convert("RGB").resize((W, H), Image.LANCZOS)
panel = Image.open(PANEL).convert("RGB")
pw = round(panel.width * H / panel.height)
panel = panel.resize((pw, H), Image.LANCZOS)

x = W - pw

# 面板左侧的投影
shadow = Image.new("RGBA", (24, H), (0, 0, 0, 0))
for i in range(24):
    alpha = int(70 * (1 - i / 24) ** 2)
    for y in range(H):
        shadow.putpixel((i, y), (0, 0, 0, alpha))
shadow = shadow.filter(ImageFilter.GaussianBlur(3))
bg.paste(shadow, (x - 24, 0), shadow)

bg.paste(panel, (x, 0))

# 面板左边一条细线，边界清楚一点
from PIL import ImageDraw

d = ImageDraw.Draw(bg)
d.line([(x, 0), (x, H)], fill=(208, 213, 221), width=1)

bg.save(OUT)
print("wrote", OUT, bg.size)
