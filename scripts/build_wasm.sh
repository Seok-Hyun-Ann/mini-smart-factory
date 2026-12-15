#!/usr/bin/env bash
# build_wasm.sh - compile src/*.st with MATIEC (iec2c -> C) and build the
# generated C plus plc/harness.c to WebAssembly with emcc.
#
#   bash scripts/build_wasm.sh
#
# Output: build/wasm/plc.mjs (ES module, wasm embedded, works in browser and Node)
#
# Environment:
#   MATIEC_HOME  where matiec is cloned/built (default: ~/.cache/matiec)
#   EMSDK        emsdk folder, used only if emcc is not on PATH (default: ~/emsdk)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MATIEC_REPO="https://github.com/beremiz/matiec.git"
MATIEC_COMMIT="dd35fae5004b5c678a8e31d0afe96fd504f7166b"
MATIEC_HOME="${MATIEC_HOME:-$HOME/.cache/matiec}"
GEN="$ROOT/build/gen"
OUT="$ROOT/build/wasm"

# ---------------------------------------------------------------- matiec
matiec_ok() {
    [ -x "$MATIEC_HOME/iec2c" ] && [ -d "$MATIEC_HOME/lib/C" ] &&
        [ "$(git -C "$MATIEC_HOME" rev-parse HEAD 2>/dev/null)" = "$MATIEC_COMMIT" ]
}

if matiec_ok; then
    echo "matiec: cached at $MATIEC_HOME (${MATIEC_COMMIT:0:7})"
else
    echo "matiec: building ${MATIEC_COMMIT:0:7} in $MATIEC_HOME"
    for tool in git flex bison autoreconf make g++ gcc; do
        command -v "$tool" >/dev/null || { echo "ERROR: '$tool' not found (need: git flex bison autoconf automake build-essential)"; exit 1; }
    done
    if [ -d "$MATIEC_HOME" ] && [ ! -d "$MATIEC_HOME/.git" ]; then
        echo "ERROR: $MATIEC_HOME exists but is not a matiec git checkout; remove it or set MATIEC_HOME"
        exit 1
    fi
    mkdir -p "$MATIEC_HOME" "$ROOT/build"
    (
        set -e
        cd "$MATIEC_HOME"
        [ -d .git ] || git init -q
        git remote get-url origin >/dev/null 2>&1 || git remote add origin "$MATIEC_REPO"
        git fetch -q --depth 1 origin "$MATIEC_COMMIT"
        git checkout -q --force FETCH_HEAD
        git clean -qfdx
        autoreconf -i >/dev/null 2>&1
        ./configure >/dev/null
        make -j"$(nproc 2>/dev/null || echo 2)" >/dev/null 2>&1 || make
    ) > "$ROOT/build/matiec_build.log" 2>&1 || {
        echo "ERROR: matiec build failed, see build/matiec_build.log"
        tail -30 "$ROOT/build/matiec_build.log"
        exit 1
    }
    matiec_ok || { echo "ERROR: matiec build finished but iec2c/commit check failed"; exit 1; }
    echo "matiec: built OK"
fi

# ---------------------------------------------------------------- emcc
if ! command -v emcc >/dev/null; then
    EMSDK="${EMSDK:-$HOME/emsdk}"
    [ -f "$EMSDK/emsdk_env.sh" ] || { echo "ERROR: emcc not on PATH and $EMSDK/emsdk_env.sh not found"; exit 1; }
    # shellcheck disable=SC1091
    EMSDK_QUIET=1 source "$EMSDK/emsdk_env.sh"
fi

# ---------------------------------------------------------------- ST -> C
# Combine src/*.st (byte-order sorted, the file with CONFIGURATION last),
# stripping UTF-8 BOM and CR - same as the original repository's test script.
rm -rf "$GEN"; mkdir -p "$GEN/c" "$OUT"
st="$GEN/all.st"; : > "$st"
shopt -s nullglob
mapfile -t all_src < <(printf '%s\n' "$ROOT"/src/*.st | LC_ALL=C sort)
pous=(); config=()
for f in "${all_src[@]}"; do
    if sed 's/\r$//' "$f" | grep -qiE '^[[:space:]]*CONFIGURATION[[:space:]]'; then config+=("$f"); else pous+=("$f"); fi
done
[ ${#pous[@]} -gt 0 ] && [ ${#config[@]} -eq 1 ] || { echo "ERROR: need src/*.st POUs and exactly one CONFIGURATION file"; exit 1; }
for f in "${pous[@]}" "${config[@]}"; do
    printf '(* ---- %s ---- *)\n' "${f#$ROOT/}" >> "$st"
    sed -e '1s/^\xEF\xBB\xBF//' -e 's/\r$//' "$f" >> "$st"
    printf '\n' >> "$st"
done
"$MATIEC_HOME/iec2c" -I "$MATIEC_HOME/lib" -T "$GEN/c" "$st"
echo "iec2c: OK"

# ---------------------------------------------------------------- C -> wasm
# POUS.c is #included by the resource file, so compile the rest.
cfiles=()
for f in "$GEN"/c/*.c; do
    [ "$(basename "$f")" = "POUS.c" ] || cfiles+=("$f")
done
emcc -std=gnu99 -O2 -Wno-unused -Wno-parentheses-equality \
    -I "$GEN/c" -I "$MATIEC_HOME/lib/C" \
    "$ROOT/plc/harness.c" "${cfiles[@]}" \
    -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createPlcModule \
    -sENVIRONMENT=web,node -sSINGLE_FILE=1 -sFILESYSTEM=0 \
    -o "$OUT/plc.mjs"
echo "emcc: OK -> build/wasm/plc.mjs ($(wc -c < "$OUT/plc.mjs") bytes)"
