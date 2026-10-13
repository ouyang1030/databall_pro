# Frame-index media fixtures

These tiny lossless Matroska clips exercise the same FFmpeg `showinfo` path as
the application. Each CFR clip contains eight 64×64 black frames. `vfr.mkv`
contains six frames selected from a 30 fps source while retaining their
irregular presentation timestamps.

`no-duration.webm` is eight 64×64 black VP8 frames at 25 fps with **no
duration in its header** — the shape a browser `MediaRecorder` writes. It is
muxed through a pipe on purpose: the muxer cannot seek back to fill the
duration in, so `ffmpeg -i` reports `Duration: N/A`. Writing it straight to a
file would produce an ordinary WebM and the fixture would test nothing.

Regenerate from the repository root with FFmpeg:

```sh
ffmpeg -loglevel error -y -f lavfi -i color=c=black:s=64x64:r=24 -frames:v 8 -c:v ffv1 src-tauri/tests/fixtures/frame_index/cfr-24.mkv
ffmpeg -loglevel error -y -f lavfi -i color=c=black:s=64x64:r=25 -frames:v 8 -c:v ffv1 src-tauri/tests/fixtures/frame_index/cfr-25.mkv
ffmpeg -loglevel error -y -f lavfi -i color=c=black:s=64x64:r=30000/1001 -frames:v 8 -c:v ffv1 src-tauri/tests/fixtures/frame_index/cfr-2997.mkv
ffmpeg -loglevel error -y -f lavfi -i color=c=black:s=64x64:r=60 -frames:v 8 -c:v ffv1 src-tauri/tests/fixtures/frame_index/cfr-60.mkv
ffmpeg -loglevel error -y -f lavfi -i color=c=black:s=64x64:r=30 -vf 'select=eq(n\,0)+eq(n\,1)+eq(n\,3)+eq(n\,7)+eq(n\,8)+eq(n\,14)' -fps_mode vfr -frames:v 6 -c:v ffv1 src-tauri/tests/fixtures/frame_index/vfr.mkv
ffmpeg -loglevel error -y -f lavfi -i color=c=black:s=64x64:r=25 -frames:v 8 -c:v libvpx -f webm pipe:1 > src-tauri/tests/fixtures/frame_index/no-duration.webm
```
