# FFmpeg runtime third-party notices

Databallpro distributes a separately built FFmpeg command-line runtime. The
runtime is built with `--enable-gpl --enable-version3 --enable-libx264` and is
therefore distributed under the GNU General Public License version 3 or later.
The complete license text is included as `FFmpeg-COPYING.GPLv3`.

## Corresponding source

The release page containing the Databallpro installer also contains the exact
source archives used to build its FFmpeg runtime. Their immutable locations and
SHA-256 values are recorded in `config/ffmpeg-release-policy.json` in the
Databallpro source repository.

- FFmpeg 9.0 “Lei”: `ffmpeg-9.0.tar.xz`, from `https://ffmpeg.org/releases/`
- x264 commit `b35605ace3ddf7c1a5d67a2eb553f034aef41d55`:
  `x264-b35605ace3ddf7c1a5d67a2eb553f034aef41d55.tar.gz`, from VideoLAN
- Linux only: OpenSSL 3.5.7, statically linked for HTTPS support:
  `openssl-3.5.7.tar.gz`, from the OpenSSL project
- Linux and Windows only: zlib 1.3.2, statically linked for PNG and container
  support: `zlib-1.3.2.tar.gz`, from the zlib project. macOS uses the zlib
  provided by the operating system.
- Linux and Windows only: nv-codec-headers 11.1.5.4, the headers for NVIDIA's
  encoder: `nv-codec-headers-11.1.5.4.tar.gz`, from the FFmpeg project
- Windows only: libvpl 2.17.0, statically linked for Intel's encoder:
  `libvpl-2.17.0.tar.gz`, from Intel

The encoders of NVIDIA and Intel themselves are part of their drivers. This
runtime does not contain them.

The FFmpeg archive signature, public release-signing key, release policy and
exact build scripts are supplied beside the source archives. Build instructions
are documented in `docs/developer/ffmpeg-runtime.md`; the executable build is
automated by `build-ffmpeg-release.sh`.

## Component licenses

- FFmpeg: GPL-3.0-or-later for this configured build.
- x264: GPL-2.0-or-later; its `COPYING` file is included as `x264-COPYING`.
- OpenSSL (Linux only): Apache-2.0; its `LICENSE.txt` is included as
  `OpenSSL-LICENSE.txt`.
- zlib (Linux and Windows only): Zlib license; its `LICENSE` file is included as
  `zlib-LICENSE`.
- nv-codec-headers (Linux and Windows only): MIT; the notice in the headers is
  included as `nv-codec-headers-LICENSE`.
- libvpl (Windows only): MIT; its `LICENSE` file is included as
  `libvpl-LICENSE`.

This notice covers the separately bundled FFmpeg runtime. Databallpro's own
license and the notices for its other dependencies remain separate.
