"""Regenerate the offline toolbar PNGs: python assets/generate_icons.py.

Requires Pillow only at asset-authoring time, never during the plugin build.
"""
from pathlib import Path
from PIL import Image, ImageDraw

SIZE = 128
SCALE = 4
INK = '#F1FCFB'
COLORS = {
    'white-bg': '#3279DB', 'effect': '#E48A2A', 'smart': '#149A96',
    'hole': '#D34A83', 'split': '#8A58CE', 'crop': '#565AC6', 'invert': '#27715F', 'outline': '#B65A43',
}


def render(name, color):
    image = Image.new('RGBA', (SIZE * SCALE, SIZE * SCALE))
    draw = ImageDraw.Draw(image)

    def box(bounds, radius=0, fill=INK, outline=None, width=8):
        draw.rounded_rectangle(tuple(v * SCALE for v in bounds), radius * SCALE,
                               fill=fill, outline=outline, width=width * SCALE)

    def ellipse(bounds, fill=INK):
        draw.ellipse(tuple(v * SCALE for v in bounds), fill=fill)

    def line(points, width=8, fill=INK):
        draw.line([(x * SCALE, y * SCALE) for x, y in points], fill=fill,
                  width=width * SCALE, joint='curve')
        for x, y in (points[0], points[-1]):
            r = width / 2
            ellipse((x - r, y - r, x + r, y + r), fill)

    def polygon(points, fill=INK):
        draw.polygon([(x * SCALE, y * SCALE) for x, y in points], fill=fill)

    box((4, 4, 124, 124), radius=30, fill=color)
    if name == 'white-bg':
        # Image card with a peeled background corner and transparency checks.
        box((29, 29, 99, 99), radius=12)
        ellipse((43, 42, 55, 54), color)
        polygon([(37, 82), (55, 61), (67, 73), (78, 59), (91, 82)], color)
        box((67, 67, 101, 101), fill=color)
        for x, y in [(70, 70), (86, 86)]:
            box((x, y, x + 13, y + 13), radius=2)
    elif name == 'effect':
        polygon([(61, 25), (72, 50), (97, 61), (72, 72),
                 (61, 101), (50, 72), (25, 61), (50, 50)])
        polygon([(95, 23), (99, 33), (109, 37), (99, 41),
                 (95, 51), (91, 41), (81, 37), (91, 33)])
    elif name == 'smart':
        ellipse((51, 34, 77, 60))
        box((42, 67, 86, 96), radius=15)
        for points in [[(40, 30), (28, 30), (28, 44)],
                       [(88, 30), (100, 30), (100, 44)],
                       [(28, 84), (28, 100), (40, 100)],
                       [(100, 84), (100, 100), (88, 100)]]:
            line(points, width=7)
    elif name == 'hole':
        box((29, 29, 99, 99), radius=17)
        ellipse((45, 45, 83, 83), color)
    elif name == 'split':
        for x in (29, 70):
            for y in (29, 70):
                box((x, y, x + 29, y + 29), radius=7)
    elif name == 'crop':
        line([(45, 27), (45, 83), (101, 83)], width=10)
        line([(27, 45), (83, 45), (83, 101)], width=10)
    elif name == 'invert':
        # Split light/dark disk: a color negative, not an alpha operation.
        ellipse((29, 29, 99, 99))
        draw.pieslice((29 * SCALE, 29 * SCALE, 99 * SCALE, 99 * SCALE),
                      -90, 90, fill='#142A25')
        draw.ellipse((29 * SCALE, 29 * SCALE, 99 * SCALE, 99 * SCALE),
                     outline=INK, width=5 * SCALE)
    elif name == 'outline':
        box((26, 26, 102, 102), radius=24, fill=None, outline=INK, width=7)
        box((42, 42, 86, 86), radius=11)
    return image.resize((SIZE, SIZE), Image.Resampling.LANCZOS)


if __name__ == '__main__':
    for name, color in COLORS.items():
        render(name, color).save(Path(__file__).parent / f'{name}.png', optimize=True)
