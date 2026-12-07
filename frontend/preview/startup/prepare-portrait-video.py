"""Prepare a user-provided clip for the isolated startup preview, offline only.

Usage: python frontend/preview/startup/prepare-portrait-video.py <source.mp4>
Requires ffmpeg/ffprobe on the authoring machine; neither is used at runtime.
The source remains untouched. Discard audio and interpolate before encoding,
then overlap matching end poses so native looping has no hard cut.
"""
import json
import math
from pathlib import Path
import subprocess
import sys


def main():
    source = Path(sys.argv[1]).resolve()
    metadata = json.loads(subprocess.check_output([
        'ffprobe', '-v', 'error', '-select_streams', 'v:0',
        '-show_entries', 'stream=width,height,duration', '-of', 'json', str(source),
    ]))['streams'][0]
    duration = math.floor(float(metadata['duration']) * 60) / 60
    if (metadata['width'], metadata['height']) != (1920, 1080) or duration < 2:
        raise ValueError('Expected a landscape 1920 x 1080 portrait clip of at least two seconds')
    overlap = .4
    # Pad for the interpolation filter's lookahead, then trim back to source
    # duration. All flow estimation happens once here, never in the renderer.
    filters = (
        'setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=0.2,'
        'minterpolate=fps=60:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1,'
        f'trim=duration={duration},format=yuv420p,split[body][head];'
        f'[body]trim=start={overlap},setpts=PTS-STARTPTS[main];'
        f'[head]trim=duration={overlap},setpts=PTS-STARTPTS[start];'
        f'[main][start]xfade=transition=fade:duration={overlap}:offset={duration - 2 * overlap}[loop]'
    )
    output = Path(__file__).resolve().parent / 'assets' / 'portrait-seedance.mp4'
    output.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run([
        'ffmpeg', '-hide_banner', '-loglevel', 'warning', '-y', '-i', str(source),
        '-filter_complex_threads', '2', '-filter_complex', filters,
        '-map', '[loop]', '-an', '-map_metadata', '-1', '-c:v', 'libx264',
        '-preset', 'fast', '-crf', '19', '-threads', '2', '-pix_fmt', 'yuv420p',
        '-g', '60', '-keyint_min', '60', '-sc_threshold', '0',
        '-movflags', '+faststart', str(output),
    ], check=True)
    print(f'Created {output} ({output.stat().st_size:,} bytes)')


if __name__ == '__main__':
    main()
