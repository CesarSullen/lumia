#!/usr/bin/env bash
# Builds every icon size from assets/opengraph/icon-1254.png. Usage: bash tools/make-icons.sh
set -euo pipefail
cd "$(dirname "$0")/../assets/opengraph"
IM="$(command -v magick || command -v convert)"
BG="$("$IM" icon-1254.png -format '%[pixel:p{5,5}]' info:)"
for size in 512 192 64; do
  case "$size" in
    512) targets="icon-512.png logo.png icon-512-maskable.png" ;;
    192) targets="icon-192.png" ;;
    64) targets="favicon.png" ;;
  esac
  for target in $targets; do "$IM" icon-1254.png -resize "${size}x${size}" "$target"; done
done
"$IM" icon-1254.png -resize 630x630 -background "$BG" -gravity center -extent 1200x630 opengraph.png
echo "Iconos generados"
