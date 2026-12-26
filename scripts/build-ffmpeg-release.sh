#!/usr/bin/env bash

set -euo pipefail

if [[ $# -ne 3 ]]; then
  echo "Usage: scripts/build-ffmpeg-release.sh <host> <build-root> <artifact-root>" >&2
  exit 2
fi

host="$1"

# GitHub Actions hands Windows runners paths such as `D:\a\_temp/ffmpeg-build`.
# Backslashes confuse MSYS2 tooling and make GNU coreutils escape file names in
# checksum output, so normalise every incoming path to a POSIX-style one.
normalize_path() {
  local path="$1"
  if command -v cygpath >/dev/null 2>&1; then
    cygpath -u "$path"
  else
    printf '%s\n' "${path//\\//}"
  fi
}

build_root="$(normalize_path "$2")"
artifact_root="$(normalize_path "$3")"
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
policy_path="$repo_root/config/ffmpeg-release-policy.json"
package_dir="$artifact_root/package"
source_artifact_dir="$artifact_root/sources"
license_dir="$package_dir/licenses"

policy_value() {
  node -e "const p=require(process.argv[1]); const keys=process.argv[2].split('.'); console.log(keys.reduce((v,k)=>v[k],p))" "$policy_path" "$1"
}

ffmpeg_version="$(policy_value version)"
ffmpeg_url="$(policy_value sourceUrl)"
ffmpeg_sha="$(policy_value sourceSha256)"
ffmpeg_key_fingerprint="$(policy_value signingKeyFingerprint)"
x264_commit="$(policy_value dependencies.x264.commit)"
x264_url="$(policy_value dependencies.x264.sourceUrl)"
x264_sha="$(policy_value dependencies.x264.sourceSha256)"
openssl_version="$(policy_value dependencies.openssl.version)"
openssl_url="$(policy_value dependencies.openssl.sourceUrl)"
openssl_sha="$(policy_value dependencies.openssl.sourceSha256)"
zlib_version="$(policy_value dependencies.zlib.version)"
zlib_url="$(policy_value dependencies.zlib.sourceUrl)"
zlib_sha="$(policy_value dependencies.zlib.sourceSha256)"
nvenc_version="$(policy_value dependencies.nv-codec-headers.version)"
nvenc_url="$(policy_value dependencies.nv-codec-headers.sourceUrl)"
nvenc_sha="$(policy_value dependencies.nv-codec-headers.sourceSha256)"
vpl_version="$(policy_value dependencies.libvpl.version)"
vpl_url="$(policy_value dependencies.libvpl.sourceUrl)"
vpl_sha="$(policy_value dependencies.libvpl.sourceSha256)"
macos_minimum="$(node -e "console.log(require(process.argv[1]).bundle.macOS.minimumSystemVersion)" "$repo_root/src-tauri/tauri.conf.json")"

case "$host" in
  darwin-arm64|win32-x64|linux-x64) ;;
  *)
    echo "Unsupported release host: $host" >&2
    exit 2
    ;;
esac

mkdir -p "$build_root/downloads" "$build_root/src" "$build_root/prefix" \
  "$package_dir" "$license_dir" "$source_artifact_dir"

download() {
  local url="$1"
  local destination="$2"
  # ffmpeg.org intermittently resets connections, so ride out a longer backoff
  # rather than failing the whole release build on a transient TLS error.
  curl --fail --location --retry 6 --retry-all-errors --connect-timeout 30 \
    --output "$destination" "$url"
}

download_if_missing() {
  local url="$1"
  local destination="$2"
  if [[ ! -s "$destination" ]]; then
    download "$url" "$destination"
  fi
}

sha256_of() {
  # Read through stdin so the digest never carries an escaped file name.
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum <"$1" | awk '{print $1}'
  else
    shasum -a 256 <"$1" | awk '{print $1}'
  fi
}

verify_sha256() {
  local path="$1"
  local expected="$2"
  local actual
  actual="$(sha256_of "$path")"
  if [[ "$actual" != "$expected" ]]; then
    echo "SHA-256 mismatch for $path: expected $expected, found $actual" >&2
    exit 1
  fi
}

download_verified() {
  local url="$1"
  local destination="$2"
  local expected="$3"
  if [[ -f "$destination" ]]; then
    local actual
    actual="$(sha256_of "$destination")"
    if [[ "$actual" == "$expected" ]]; then
      return
    fi
  fi
  download "$url" "$destination"
  verify_sha256 "$destination" "$expected"
}

if command -v nproc >/dev/null 2>&1; then
  jobs="$(nproc)"
elif command -v getconf >/dev/null 2>&1; then
  jobs="$(getconf _NPROCESSORS_ONLN)"
else
  jobs=2
fi

ffmpeg_archive="$build_root/downloads/ffmpeg-$ffmpeg_version.tar.xz"
ffmpeg_signature="$ffmpeg_archive.asc"
# The release key is vendored rather than downloaded. Fetching it from the same
# host that serves the signature would add no trust, and its fingerprint is
# asserted against the release policy below either way.
ffmpeg_public_key="$repo_root/config/ffmpeg-devel.asc"
x264_archive="$build_root/downloads/x264-$x264_commit.tar.gz"

download_verified "$ffmpeg_url" "$ffmpeg_archive" "$ffmpeg_sha"
download_if_missing "$ffmpeg_url.asc" "$ffmpeg_signature"
download_verified "$x264_url" "$x264_archive" "$x264_sha"

gpg_home="$build_root/gnupg"
mkdir -p "$gpg_home"
chmod 700 "$gpg_home"
GNUPGHOME="$gpg_home" gpg --batch --import "$ffmpeg_public_key"
imported_fingerprint="$(GNUPGHOME="$gpg_home" gpg --batch --with-colons --fingerprint | awk -F: '$1 == "fpr" { print $10; exit }')"
if [[ "$imported_fingerprint" != "$ffmpeg_key_fingerprint" ]]; then
  echo "Unexpected FFmpeg signing key: $imported_fingerprint" >&2
  exit 1
fi
GNUPGHOME="$gpg_home" gpg --batch --verify "$ffmpeg_signature" "$ffmpeg_archive"

ffmpeg_source="$build_root/src/ffmpeg"
x264_source="$build_root/src/x264"
x264_prefix="$build_root/prefix/x264"
mkdir -p "$ffmpeg_source" "$x264_source" "$x264_prefix"
tar -xf "$ffmpeg_archive" --strip-components=1 -C "$ffmpeg_source"
tar -xf "$x264_archive" --strip-components=1 -C "$x264_source"

x264_options=(
  "--prefix=$x264_prefix"
  --enable-static
  --disable-cli
  --disable-opencl
  --chroma-format=all
)

if [[ "$host" == "darwin-arm64" ]]; then
  x264_options+=(
    --host=aarch64-apple-darwin
    "--extra-cflags=-mmacosx-version-min=$macos_minimum"
    "--extra-asflags=-mmacosx-version-min=$macos_minimum"
    "--extra-ldflags=-mmacosx-version-min=$macos_minimum"
  )
elif [[ "$host" == "win32-x64" ]]; then
  # The MSYS2 UCRT64 toolchain is native, so it only ships unprefixed binutils.
  # Naming a cross prefix here makes configure look for tools such as
  # x86_64-w64-mingw32-strings, which do not exist in that environment.
  x264_options+=(--host=x86_64-w64-mingw32)
fi

if [[ ! -f "$x264_prefix/lib/libx264.a" ]]; then
  pushd "$x264_source" >/dev/null
  if [[ "$host" == "darwin-arm64" ]]; then
    MACOSX_DEPLOYMENT_TARGET="$macos_minimum" ./configure "${x264_options[@]}"
  else
    ./configure "${x264_options[@]}"
  fi
  make -j"$jobs"
  make install
  popd >/dev/null
fi

# macOS resolves -lz to the system libz in /usr/lib, which the dependency audit
# accepts. Linux and Windows would otherwise pick up a distribution libz.so.1 or
# zlib1.dll, so both link the pinned source statically instead.
zlib_prefix=""
if [[ "$host" == "linux-x64" || "$host" == "win32-x64" ]]; then
  zlib_archive="$build_root/downloads/zlib-$zlib_version.tar.gz"
  zlib_source="$build_root/src/zlib"
  zlib_prefix="$build_root/prefix/zlib"
  download_verified "$zlib_url" "$zlib_archive" "$zlib_sha"
  mkdir -p "$zlib_source" "$zlib_prefix/include" "$zlib_prefix/lib"
  tar -xf "$zlib_archive" --strip-components=1 -C "$zlib_source"
  pushd "$zlib_source" >/dev/null
  if [[ "$host" == "win32-x64" ]]; then
    # zlib's own configure is unsupported on mingw; build only the archive so no
    # import library is produced for the linker to prefer.
    make -f win32/Makefile.gcc -j"$jobs" libz.a
    cp zlib.h zconf.h "$zlib_prefix/include/"
    cp libz.a "$zlib_prefix/lib/"
  else
    CFLAGS="-O3 -fPIC" ./configure --static "--prefix=$zlib_prefix"
    make -j"$jobs"
    make install
  fi
  popd >/dev/null
  cp "$zlib_archive" "$source_artifact_dir/"
  cp "$zlib_source/LICENSE" "$license_dir/zlib-LICENSE"
fi

# NVENC itself is in the NVIDIA driver, which FFmpeg opens when it encodes; only
# headers are needed here. Their version sets the oldest driver that works, so
# this is the oldest one that FFmpeg accepts.
nvenc_prefix=""
if [[ "$host" == "linux-x64" || "$host" == "win32-x64" ]]; then
  nvenc_archive="$build_root/downloads/nv-codec-headers-$nvenc_version.tar.gz"
  nvenc_source="$build_root/src/nv-codec-headers"
  nvenc_prefix="$build_root/prefix/nv-codec-headers"
  download_verified "$nvenc_url" "$nvenc_archive" "$nvenc_sha"
  mkdir -p "$nvenc_source" "$nvenc_prefix/include"
  tar -xf "$nvenc_archive" --strip-components=1 -C "$nvenc_source"
  cp -R "$nvenc_source/include/ffnvcodec" "$nvenc_prefix/include/"
  cp "$nvenc_archive" "$source_artifact_dir/"
  # The licence is only at the top of the headers.
  sed '/\*\//q' "$nvenc_source/include/ffnvcodec/nvEncodeAPI.h" \
    >"$license_dir/nv-codec-headers-LICENSE"
fi

# Quick Sync is in the Intel driver; this library finds it. On Linux it would
# need libva as well, which is not on every computer, and FFmpeg would then not
# start at all.
vpl_prefix=""
if [[ "$host" == "win32-x64" ]]; then
  vpl_archive="$build_root/downloads/libvpl-$vpl_version.tar.gz"
  vpl_source="$build_root/src/libvpl"
  vpl_prefix="$build_root/prefix/libvpl"
  download_verified "$vpl_url" "$vpl_archive" "$vpl_sha"
  mkdir -p "$vpl_source" "$vpl_prefix/include" "$vpl_prefix/lib"
  tar -xf "$vpl_archive" --strip-components=1 -C "$vpl_source"
  # The files and the definitions are those of its CMakeLists.txt.
  pushd "$vpl_source/libvpl" >/dev/null
  # GCC has no _MSC_VER, which counts as 0 here: the header takes it for an old
  # Visual C++ and makes wcscpy_s a macro, and that breaks MinGW's windows.h.
  sed -i 's/^#if _MSC_VER < 1400$/#if defined(_MSC_VER) \&\& _MSC_VER < 1400/' \
    src/windows/mfx_dispatcher_defs.h
  g++ -O2 -DMFX_DEPRECATED_OFF -DONEVPL_EXPERIMENTAL -I. -I../api \
    -c src/*.cpp src/mfx_config_interface/*.cpp src/windows/*.cpp
  ar rcs "$vpl_prefix/lib/libvpl.a" ./*.o
  popd >/dev/null
  cp "$vpl_source"/api/vpl/*.h "$vpl_prefix/include/"
  cp "$vpl_archive" "$source_artifact_dir/"
  cp "$vpl_source/LICENSE" "$license_dir/libvpl-LICENSE"
fi

openssl_prefix=""
if [[ "$host" == "linux-x64" ]]; then
  openssl_archive="$build_root/downloads/openssl-$openssl_version.tar.gz"
  openssl_source="$build_root/src/openssl"
  openssl_prefix="$build_root/prefix/openssl"
  download_verified "$openssl_url" "$openssl_archive" "$openssl_sha"
  mkdir -p "$openssl_source" "$openssl_prefix"
  tar -xf "$openssl_archive" --strip-components=1 -C "$openssl_source"
  pushd "$openssl_source" >/dev/null
  ./Configure linux-x86_64 no-shared no-tests no-module no-dso \
    "--prefix=$openssl_prefix" "--openssldir=/etc/ssl"
  make -j"$jobs"
  make install_sw
  popd >/dev/null
  cp "$openssl_archive" "$source_artifact_dir/"
  cp "$openssl_source/LICENSE.txt" "$license_dir/OpenSSL-LICENSE.txt"
fi

ffmpeg_options=(
  "--prefix=$build_root/prefix/ffmpeg"
  --disable-autodetect
  --disable-debug
  --disable-doc
  --disable-ffplay
  --disable-ffprobe
  --disable-shared
  --enable-static
  --enable-gpl
  --enable-version3
  --enable-libx264
  --enable-zlib
  "--pkg-config=$repo_root/scripts/ffmpeg-static-pkg-config.sh"
  --pkg-config-flags=--static
  "--extra-cflags=-I$x264_prefix/include"
  "--extra-ldflags=-L$x264_prefix/lib"
)

if [[ "$host" == "darwin-arm64" ]]; then
  ffmpeg_options+=(
    --arch=arm64
    --cc=clang
    --enable-audiotoolbox
    --enable-securetransport
    --enable-videotoolbox
    --enable-indev=avfoundation
    "--extra-cflags=-I$x264_prefix/include -mmacosx-version-min=$macos_minimum"
    "--extra-ldflags=-L$x264_prefix/lib -mmacosx-version-min=$macos_minimum"
  )
elif [[ "$host" == "win32-x64" ]]; then
  ffmpeg_options+=(
    --arch=x86_64
    --target-os=mingw32
    --enable-schannel
    --enable-indev=dshow
    --enable-ffnvcodec
    --enable-nvenc
    --enable-libvpl
    # -static-libgcc alone still leaves libwinpthread-1.dll, which x264 pulls in
    # from the MSYS2 winpthreads it detects. Windows system DLLs are linked
    # through import libraries and are unaffected by -static.
    --extra-ldflags=-static
  )
else
  ffmpeg_options+=(
    --arch=x86_64
    --enable-openssl
    --enable-indev=v4l2
    --enable-ffnvcodec
    --enable-nvenc
    "--extra-cflags=-I$x264_prefix/include -I$openssl_prefix/include"
    "--extra-ldflags=-L$x264_prefix/lib -L$openssl_prefix/lib64 -L$openssl_prefix/lib"
  )
fi

# FFmpeg resolves zlib with a plain -lz, so the pinned prefix has to be searched
# before the system directories. Only libz.a lives there.
if [[ -n "$zlib_prefix" ]]; then
  ffmpeg_options+=(
    "--extra-cflags=-I$zlib_prefix/include"
    "--extra-ldflags=-L$zlib_prefix/lib"
  )
fi

binary_name=ffmpeg
if [[ "$host" == "win32-x64" ]]; then
  binary_name=ffmpeg.exe
fi

pushd "$ffmpeg_source" >/dev/null
FFMPEG_X264_PREFIX="$x264_prefix" \
FFMPEG_OPENSSL_PREFIX="$openssl_prefix" \
FFMPEG_OPENSSL_VERSION="$openssl_version" \
FFMPEG_NVENC_PREFIX="$nvenc_prefix" \
FFMPEG_NVENC_VERSION="$nvenc_version" \
FFMPEG_VPL_PREFIX="$vpl_prefix" \
FFMPEG_VPL_VERSION="$vpl_version" \
FFMPEG_RELEASE_HOST="$host" \
  ./configure "${ffmpeg_options[@]}"
# fftools/Makefile names the program %$(PROGSSUF)$(EXESUF), so the only make
# target that exists on Windows is ffmpeg.exe.
make -j"$jobs" "$binary_name"
popd >/dev/null

cp "$ffmpeg_source/$binary_name" "$package_dir/$binary_name"
strip "$package_dir/$binary_name"
chmod +x "$package_dir/$binary_name"

cp "$ffmpeg_source/COPYING.GPLv3" "$license_dir/FFmpeg-COPYING.GPLv3"
cp "$x264_source/COPYING" "$license_dir/x264-COPYING"
cp "$repo_root/config/FFMPEG_THIRD_PARTY_NOTICES.md" "$license_dir/THIRD_PARTY_NOTICES.md"
cp "$ffmpeg_archive" "$ffmpeg_signature" "$ffmpeg_public_key" "$source_artifact_dir/"
cp "$x264_archive" "$source_artifact_dir/"

node "$repo_root/scripts/verify-ffmpeg.mjs" --path "$package_dir/$binary_name"
