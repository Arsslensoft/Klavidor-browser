#!/usr/bin/env bash
# A release is made, and the stores are given, only the files the two builds agreed on. They come to
# a job as an artifact, found by its name; their sums come from the Compare job's output, which only
# that job writes. The folder must hold those files, as they were, and nothing else.
#
#   SUMS="<the lines of SHA256SUMS>" check-zips.sh <folder>
set -euo pipefail

folder="${1:?usage: check-zips.sh <folder>}"
: "${SUMS:?SUMS is not set}"
fail() { echo "::error title=Release::$1"; exit 1; }

expected="$(mktemp)"
trap 'rm -f "$expected"' EXIT
printf '%s\n' "$SUMS" > "$expected"
cd "$folder"
sha256sum --strict -c "$expected" || fail "A file is not the one the two builds agreed on"
cmp SHA256SUMS "$expected" || fail "SHA256SUMS is not the one the Compare job wrote"
names="$({ cut -c67- "$expected"; echo SHA256SUMS; } | LC_ALL=C sort)"
[ "$(ls -A | LC_ALL=C sort)" = "$names" ] || fail "There are other files than the two builds agreed on"
