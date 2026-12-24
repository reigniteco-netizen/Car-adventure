# Builds the vehicle card images from source-images/hd. Run from the project root.
from PIL import Image, ImageDraw, ImageFilter
for n in ('toyota-vitz', 'nissan-dualis', 'honda-crv', 'subaru-xv'):
    im = Image.open(f'source-images/hd/{n}.png').convert('RGBA')
    im = im.crop(im.getchannel('A').point(lambda a: 255 if a > 20 else 0).getbbox())
    im = im.resize((860, round(im.height * 860 / im.width)), Image.LANCZOS)
    top = 575 - im.height
    mask = im.getchannel('A').point(lambda a: 255 if a > 128 else 0)
    def low(x0, x1):  # lowest car pixel between two columns, on the canvas
        return top + mask.crop((x0, 0, x1, im.height)).getbbox()[3]
    rear, front, right = low(30, 130), low(300, 480), low(700, 810)
    # The shadow follows the ground line through the wheels
    ground = [(35, rear - 14), (110, rear + 3), (400, front + 3), (500, front - 2), (800, right + 8), (850, right - 14), (600, rear - 30), (200, rear - 40)]
    canvas = Image.new('RGBA', (900, 600))
    for blur, alpha in ((13, 120), (4, 90)):
        layer = Image.new('RGBA', canvas.size, (18, 38, 40, 0))
        ImageDraw.Draw(layer).polygon(ground, fill=(18, 38, 40, alpha))
        canvas = Image.alpha_composite(canvas, layer.filter(ImageFilter.GaussianBlur(blur)))
    canvas.alpha_composite(im, (20, top))
    canvas.save(f'assets/img/{n}.webp', quality=86)
    print(n, rear, front, right)
