#!/bin/sh
# AUDIT-ONLY copy of build-kernel.sh: same steps, minus `depend` (mkdep not shipped),
# with the source at work/netbsd and objects at work/kern-build, matching Neon's paths.
set -eu
SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
SRC_IN="$1"; WORK="$(cd "$SCRIPT_DIR/.." && pwd)"
PATCH="$SCRIPT_DIR/netbsd-triton5.patch"
WORK_SRC="$WORK/netbsd"; OBJ_DIR="$WORK/kern-build"
rm -rf "$WORK_SRC" "$OBJ_DIR"; mkdir -p "$WORK_SRC" "$OBJ_DIR"
cp -R "$SRC_IN"/. "$WORK_SRC"/
(cd "$WORK_SRC" && patch -p1 -s < "$PATCH")
"$SCRIPT_DIR/tools/bin/nbconfig" -s "$WORK_SRC/sys" -b "$OBJ_DIR" "$WORK_SRC/sys/arch/triton5/conf/TRITON5"
NETBSDSRCDIR="$WORK_SRC" MKREPRO=yes "$SCRIPT_DIR/tools/bin/nbmake-triton5" -C "$OBJ_DIR" netbsd
sha256sum "$OBJ_DIR/netbsd"
