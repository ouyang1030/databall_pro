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
    x264|openssl) package="$argument" ;;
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
  *)
    exit 1
    ;;
esac

if [[ ! -d "$prefix/include" ]]; then
  exit 1
fi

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
