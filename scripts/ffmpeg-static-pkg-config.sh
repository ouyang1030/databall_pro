#!/usr/bin/env bash

set -euo pipefail

if [[ " ${*} " == *" --version "* ]] ||
  [[ " ${*} " == *" --atleast-pkgconfig-version "* ]]; then
  printf '%s\n' '1.9.0-databallpro'
  exit 0
fi

mode=exists
variable=""
package=""
constraints=()

# FFmpeg's test_pkg_config passes the whole module spec as a single argument,
# for example `--exists --print-errors "openssl >= 3.0.0"`, so split the package
# name from any version constraint that travels with it.
for argument in "$@"; do
  case "$argument" in
    --cflags) mode=cflags ;;
    --libs) mode=libs ;;
    --modversion) mode=modversion ;;
    --variable=*)
      mode=variable
      variable="${argument#--variable=}"
      ;;
    --exists|--print-errors|--static) ;;
    --*) ;;
    *)
      read -r -a spec <<<"$argument"
      case "${spec[0]}" in
        x264|openssl|ffnvcodec|vpl) package="${spec[0]}" ;;
        *) continue ;;
      esac
      # There may be several, as in "ffnvcodec >= 11.1.5.3 ffnvcodec < 12.0".
      for ((index = 0; index + 2 < ${#spec[@]}; index += 3)); do
        constraints+=("${spec[index + 1]} ${spec[index + 2]}")
      done
      ;;
  esac
done

case "$package" in
  x264)
    prefix="${FFMPEG_X264_PREFIX:?FFMPEG_X264_PREFIX is required}"
    version=0.165
    if [[ "${FFMPEG_RELEASE_HOST:-}" == "win32-x64" ]]; then
      libs="-L$prefix/lib -lx264"
    else
      libs="-L$prefix/lib -lx264 -lpthread -lm"
    fi
    ;;
  openssl)
    prefix="${FFMPEG_OPENSSL_PREFIX:?FFMPEG_OPENSSL_PREFIX is required}"
    version="${FFMPEG_OPENSSL_VERSION:?FFMPEG_OPENSSL_VERSION is required}"
    libdir="$prefix/lib64"
    if [[ ! -d "$libdir" ]]; then
      libdir="$prefix/lib"
    fi
    libs="-L$libdir -lssl -lcrypto -lpthread -ldl"
    ;;
  ffnvcodec)
    prefix="${FFMPEG_NVENC_PREFIX:?FFMPEG_NVENC_PREFIX is required}"
    version="${FFMPEG_NVENC_VERSION:?FFMPEG_NVENC_VERSION is required}"
    libs=""
    ;;
  vpl)
    prefix="${FFMPEG_VPL_PREFIX:?FFMPEG_VPL_PREFIX is required}"
    version="${FFMPEG_VPL_VERSION:?FFMPEG_VPL_VERSION is required}"
    libs="-L$prefix/lib -lvpl -lole32 -lgdi32 -luuid -lstdc++"
    ;;
  *)
    exit 1
    ;;
esac

if [[ ! -d "$prefix/include" ]]; then
  exit 1
fi

# Prints -1, 0 or 1 when "$1" is older than, equal to, or newer than "$2".
compare_versions() {
  local left="${1//-/.}"
  local right="${2//-/.}"
  local -a left_parts right_parts
  IFS=. read -r -a left_parts <<<"$left"
  IFS=. read -r -a right_parts <<<"$right"
  local count=${#left_parts[@]}
  ((${#right_parts[@]} > count)) && count=${#right_parts[@]}
  local index
  for ((index = 0; index < count; index++)); do
    local a="${left_parts[index]:-0}"
    local b="${right_parts[index]:-0}"
    a="${a//[^0-9]/}"
    b="${b//[^0-9]/}"
    if ((10#${a:-0} > 10#${b:-0})); then
      printf '1\n'
      return
    elif ((10#${a:-0} < 10#${b:-0})); then
      printf -- '-1\n'
      return
    fi
  done
  printf '0\n'
}

for constraint in ${constraints[@]+"${constraints[@]}"}; do
  operator="${constraint%% *}"
  required="${constraint#* }"
  result="$(compare_versions "$version" "$required")"
  case "$operator" in
    '>=') [[ "$result" != "-1" ]] || exit 1 ;;
    '>') [[ "$result" == "1" ]] || exit 1 ;;
    '<=') [[ "$result" != "1" ]] || exit 1 ;;
    '<') [[ "$result" == "-1" ]] || exit 1 ;;
    '='|'==') [[ "$result" == "0" ]] || exit 1 ;;
    '!=') [[ "$result" != "0" ]] || exit 1 ;;
    *) exit 1 ;;
  esac
done

case "$mode" in
  exists) ;;
  cflags) printf '%s\n' "-I$prefix/include" ;;
  libs) printf '%s\n' "$libs" ;;
  modversion) printf '%s\n' "$version" ;;
  variable)
    case "$variable" in
      prefix) printf '%s\n' "$prefix" ;;
      includedir) printf '%s\n' "$prefix/include" ;;
      libdir) printf '%s\n' "${libdir:-$prefix/lib}" ;;
      *) exit 1 ;;
    esac
    ;;
esac
