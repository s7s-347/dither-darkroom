# One-off generator for the two committed binary fixtures (TEST_PLAN §2.4, Q11). Needs Pillow.
# Neither Node nor Chrome can write a CMYK JPEG or an animated GIF, so these are made once and committed.
# usage: python tests/fixtures/make-binaries.py
from pathlib import Path

from PIL import Image

here = Path(__file__).parent

# cmyk.jpg: 1024x768 Adobe CMYK (APP14). x < 512: C=M=Y=K=0 (paper white); x >= 512: K=100% (black).
cmyk = Image.new('CMYK', (1024, 768), (0, 0, 0, 0))
cmyk.paste((0, 0, 0, 255), (512, 0, 1024, 768))
cmyk.save(here / 'cmyk.jpg', quality=95)

# animated.gif: 640x480, frame 1 black, frame 2 white, 500 ms each, looping forever.
palette = [0, 0, 0, 255, 255, 255] + [0] * (256 * 3 - 6)
frames = []
for index in (0, 1):
    frame = Image.new('P', (640, 480), index)
    frame.putpalette(palette)
    frames.append(frame)
frames[0].save(here / 'animated.gif', save_all=True, append_images=frames[1:], duration=500, loop=0, optimize=False)
print('wrote cmyk.jpg, animated.gif')
