#!/usr/bin/env bash

set -euo pipefail

if [[ $# -ne 3 ]]; then
  echo "Usage: scripts/build-ffmpeg-release.sh <host> <build-root> <artifact-root>" >&2
  exit 2
fi

host="$1"
build_root="$2"
artifact_root="$3"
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
  curl --fail --location --retry 4 --retry-all-errors --output "$destination" "$url"
}

download_if_missing() {
  local url="$1"
  local destination="$2"
  if [[ ! -s "$destination" ]]; then
    download "$url" "$destination"
  fi
}

verify_sha256() {
  local path="$1"
  local expected="$2"
  local actual
  if command -v sha256sum >/dev/null 2>&1; then
    actual="$(sha256sum "$path" | awk '{print $1}')"
  else
    actual="$(shasum -a 256 "$path" | awk '{print $1}')"
  fi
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
    if command -v sha256sum >/dev/null 2>&1; then
      actual="$(sha256sum "$destination" | awk '{print $1}')"
    else
      actual="$(shasum -a 256 "$destination" | awk '{print $1}')"
    fi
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
ffmpeg_public_key="$build_root/downloads/ffmpeg-devel.asc"
x264_archive="$build_root/downloads/x264-$x264_commit.tar.gz"

download_verified "$ffmpeg_url" "$ffmpeg_archive" "$ffmpeg_sha"
download_if_missing "$ffmpeg_url.asc" "$ffmpeg_signature"
download_if_missing "https://ffmpeg.org/ffmpeg-devel.asc" "$ffmpeg_public_key"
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
  x264_options+=(
    --host=x86_64-w64-mingw32
    --cross-prefix=x86_64-w64-mingw32-
  )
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
    --cross-prefix=x86_64-w64-mingw32-
    --enable-schannel
    --enable-indev=dshow
    --extra-ldflags=-static-libgcc
  )
else
  ffmpeg_options+=(
    --arch=x86_64
    --enable-openssl
    --enable-indev=v4l2
    "--extra-cflags=-I$x264_prefix/include -I$openssl_prefix/include"
    "--extra-ldflags=-L$x264_prefix/lib -L$openssl_prefix/lib64 -L$openssl_prefix/lib"
  )
fi

pushd "$ffmpeg_source" >/dev/null
FFMPEG_X264_PREFIX="$x264_prefix" \
FFMPEG_OPENSSL_PREFIX="$openssl_prefix" \
FFMPEG_OPENSSL_VERSION="$openssl_version" \
FFMPEG_RELEASE_HOST="$host" \
  ./configure "${ffmpeg_options[@]}"
make -j"$jobs" ffmpeg
popd >/dev/null

binary_name=ffmpeg
if [[ "$host" == "win32-x64" ]]; then
  binary_name=ffmpeg.exe
fi
cp "$ffmpeg_source/$binary_name" "$package_dir/$binary_name"
strip "$package_dir/$binary_name"
chmod +x "$package_dir/$binary_name"

cp "$ffmpeg_source/COPYING.GPLv3" "$license_dir/FFmpeg-COPYING.GPLv3"
cp "$x264_source/COPYING" "$license_dir/x264-COPYING"
cp "$repo_root/config/FFMPEG_THIRD_PARTY_NOTICES.md" "$license_dir/THIRD_PARTY_NOTICES.md"
cp "$ffmpeg_archive" "$ffmpeg_signature" "$ffmpeg_public_key" "$source_artifact_dir/"
cp "$x264_archive" "$source_artifact_dir/"

node "$repo_root/scripts/verify-ffmpeg.mjs" --path "$package_dir/$binary_name"
