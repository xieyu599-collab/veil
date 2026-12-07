"""Offline preview asset authoring; Python/OpenCV are never runtime dependencies.

Animate only the hair of the existing illustration. Face, eyes, body, jewelry,
background and framing stay fixed. This is a local cinemagraph study.
Run: python frontend/preview/startup/render-portrait.py
"""
from pathlib import Path
import math
import subprocess
import tempfile

import cv2
import numpy as np

ROOT = Path(__file__).resolve().parent
SOURCE = ROOT.parents[1] / 'public' / 'startup' / 'startup-scene.webp'
OUTPUT = ROOT / 'assets' / 'portrait-motion.mp4'
WIDTH, HEIGHT, FPS, SECONDS = 1280, 720, 60, 12


def ease(value):
    value = np.clip(value, 0, 1)
    return value * value * (3 - 2 * value)


def main():
    image = cv2.imread(str(SOURCE))
    if image is None or image.shape[:2] != (HEIGHT, WIDTH):
        raise RuntimeError('The expected 1280 x 720 source portrait is unavailable')
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    scratch = Path(tempfile.mkdtemp(prefix='co-worker-portrait-authoring-'))
    yy, xx = np.mgrid[0:HEIGHT, 0:WIDTH].astype(np.float32)
    # Feather only the editable hair regions; hard protection inside the face
    # and earrings guarantees the original eyes and expression never animate.
    editable = np.zeros((HEIGHT, WIDTH), np.float32)
    for polygon in (
        ((200, 0), (850, 0), (806, 151), (730, 222), (670, 174), (577, 108), (488, 104), (385, 190), (365, 335), (440, 540), (500, 630), (395, 665), (220, 615), (167, 480), (195, 180)),
        ((675, 0), (850, 0), (1025, 190), (1100, 320), (1245, 455), (1280, 570), (1120, 590), (975, 470), (1000, 660), (840, 660), (740, 578), (766, 430), (729, 285), (712, 180)),
    ):
        cv2.fillPoly(editable, [np.array(polygon, np.int32)], 1)
    editable = cv2.GaussianBlur(editable, (0, 0), 18)
    protected = np.zeros_like(editable)
    face = ((441, 113), (533, 77), (633, 145), (694, 225), (720, 341), (692, 457),
            (614, 550), (529, 583), (443, 537), (380, 402), (366, 294), (390, 195))
    cv2.fillPoly(protected, [np.array(face, np.int32)], 1)
    cv2.ellipse(protected, (358, 433), (22, 40), 0, 0, 360, 1, -1)
    cv2.ellipse(protected, (751, 425), (22, 42), 0, 0, 360, 1, -1)
    shoulder = ((905, 449), (972, 466), (1052, 554), (1100, 640), (1070, 720),
                (900, 720), (812, 607), (792, 557), (842, 538), (871, 484))
    cv2.fillPoly(protected, [np.array(shoulder, np.int32)], 1)
    cv2.rectangle(protected, (450, 650), (680, 690), 1, -1)
    protected = np.maximum(protected, cv2.GaussianBlur(protected, (0, 0), 13))
    edge = (editable * (1 - protected) * ease(xx / 100) * ease((WIDTH - xx) / 130)
            * ease((740 - yy) / 85) * ease(yy / 32))
    # One continuous wind field replaces independently animated Gaussian
    # patches. The same gust travels down and across both sides of the hair.
    length = np.clip(yy / 640, 0, 1)
    tip_weight = ease((xx - 780) / 350)
    delay = length * .95 + (xx - 500) / 900 * .28 + tip_weight * .35
    flexibility = 2.5 + 21 * length ** 1.25 + 12 * tip_weight
    start_wave = np.sin(-delay)
    start_detail = np.sin(-delay * 1.7)
    start_lift = np.sin(-delay - .55)
    args = ['ffmpeg', '-hide_banner', '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pixel_format', 'bgr24',
            '-video_size', f'{WIDTH}x{HEIGHT}', '-framerate', str(FPS), '-i', 'pipe:0', '-an',
            '-c:v', 'libx264', '-preset', 'fast', '-crf', '19', '-threads', '2', '-pix_fmt', 'yuv420p',
            '-g', '60', '-keyint_min', '60', '-sc_threshold', '0',
            '-movflags', '+faststart', str(OUTPUT)]
    encoder = subprocess.Popen(args, stdin=subprocess.PIPE)
    try:
        for index in range(FPS * SECONDS):
            t = index / FPS
            phase = t * math.tau / SECONDS
            # Every location follows the same smooth gust, with increasing
            # flexibility and travel delay toward the ends. Integer harmonics
            # preserve position and velocity at the 12-second loop boundary.
            wave = np.sin(phase * 2 - delay) - start_wave
            detail = np.sin(phase * 4 - delay * 1.7) - start_detail
            lift = np.sin(phase * 2 - delay - .55) - start_lift
            dx = edge * flexibility * (wave * .74 + detail * .045)
            dy = edge * flexibility * (lift * .18 + wave * tip_weight * .23)
            result = cv2.remap(image, xx - dx, yy - dy, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT)
            # Raw pixels of the face/body must remain unchanged in every frame.
            for region in (np.s_[258:290, 405:465], np.s_[258:290, 620:675],
                           np.s_[330:440, 480:610], np.s_[650:690, 450:680]):
                if not np.array_equal(result[region], image[region]):
                    raise RuntimeError('Hair animation moved a protected region')
            encoder.stdin.write(result.tobytes())
            if index in (0, 159, 240):
                cv2.imwrite(str(scratch / f'frame-{index:03d}.png'), result)
        encoder.stdin.close()
        if encoder.wait() != 0:
            raise RuntimeError('Portrait video encoding failed')
    except BaseException:
        encoder.kill()
        encoder.wait()
        raise
    print(f'Created {OUTPUT} ({OUTPUT.stat().st_size:,} bytes)')
    print(f'Authoring contact frames: {scratch}')


if __name__ == '__main__':
    main()
