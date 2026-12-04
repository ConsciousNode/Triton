#!/bin/sh
# Reproducibly rebuild NetBSD 11 kernel for Triton 5 from clean upstream bd093258 tree.
# Usage: ./build-kernel.sh <path-to-clean-netbsd-src> [output-build-dir]
set -eu
SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
SRC_IN="${1:?Usage: $0 <path-to-netbsd-src> [build-dir]}"
BUILD_DIR="${2:-$SCRIPT_DIR/kern-build-repro}"
PATCH="$SCRIPT_DIR/netbsd-triton5.patch"

WORK_SRC="$BUILD_DIR/src"
OBJ_DIR="$BUILD_DIR/obj"
rm -rf "$BUILD_DIR"
mkdir -p "$WORK_SRC" "$OBJ_DIR"
cp -R "$SRC_IN"/. "$WORK_SRC"/
(cd "$WORK_SRC" && patch -p1 < "$PATCH")

"$SCRIPT_DIR/tools/bin/nbconfig" -s "$WORK_SRC/sys" -b "$OBJ_DIR" "$WORK_SRC/sys/arch/triton5/conf/TRITON5"
NETBSDSRCDIR="$WORK_SRC" MKREPRO=yes "$SCRIPT_DIR/tools/bin/nbmake-triton5" -C "$OBJ_DIR" netbsd
echo "Built kernel: $OBJ_DIR/netbsd"
sha256sum "$OBJ_DIR/netbsd"
