"""生成扩展图标：深色圆角方块 + 白色光标 + 三个小点。"""
from PIL import Image, ImageDraw

SIZE = 512
BG_TOP = (37, 99, 235)
BG_BOTTOM = (29, 78, 216)
FG = (255, 255, 255)

img = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
d = ImageDraw.Draw(img)

# 渐变底
for y in range(SIZE):
    t = y / SIZE
    r = int(BG_TOP[0] + (BG_BOTTOM[0] - BG_TOP[0]) * t)
    g = int(BG_TOP[1] + (BG_BOTTOM[1] - BG_TOP[1]) * t)
    b = int(BG_TOP[2] + (BG_BOTTOM[2] - BG_TOP[2]) * t)
    d.line([(0, y), (SIZE, y)], fill=(r, g, b, 255))

# 圆角遮罩
mask = Image.new("L", (SIZE, SIZE), 0)
ImageDraw.Draw(mask).rounded_rectangle([0, 0, SIZE - 1, SIZE - 1], radius=int(SIZE * 0.22), fill=255)
img.putalpha(mask)

# 光标箭头
d = ImageDraw.Draw(img)
pts = [(150, 96), (150, 380), (222, 309), (272, 424), (330, 400), (280, 287), (382, 287)]
d.polygon(pts, fill=FG)

# 三个点（暗示「看 / 想 / 做」）
for i, cx in enumerate((150, 205, 260)):
    d.ellipse([cx - 5, 430 - 5, cx + 5, 430 + 5], fill=(255, 255, 255, 200))

for size in (16, 32, 48, 128):
    img.resize((size, size), Image.LANCZOS).save(f"icons/icon{size}.png")
print("icons written")
