"""Convert original CSS captures to bounded WebP assets (manual build-time step)."""
import json
import math
import sys
from pathlib import Path

from PIL import Image, ImageDraw

directory = Path(__file__).resolve().parents[1] / 'public' / 'startup'
size = (1280, 720)
captures = Path(sys.argv[1])
for name in ['neutral', 'ambient', 'scene']:
    image = Image.open(captures / f'startup-{name}.png').convert('RGB').resize(size, Image.Resampling.LANCZOS)
    image.save(directory / f'startup-{name}.webp', quality=90, method=6)
source = (directory / 'portrait-contours.js').read_text(encoding='utf-8')
points = json.loads(source[source.index('['):source.rindex(']') + 1])
lines = Image.new('RGBA', size)
draw = ImageDraw.Draw(lines)
for x, y, horizontal, vertical in points:
    angle = math.atan2(horizontal, -vertical)
    px, py = x * size[0] / 960, y * size[1] / 540
    draw.line((px, py, px + math.cos(angle) * 2.6, py + math.sin(angle) * 2.6), fill=(187, 217, 220, 185), width=1)
lines.save(directory / 'startup-contours.webp', lossless=True, method=6)
print('Prepared original startup background textures and contour fallback.')
