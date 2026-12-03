#!/usr/bin/env bash
# Self-test for scripts/check-grok-worktrees.sh.
#
# The self-test owns one temp root. It gives that root to the public check as
# TMPDIR, so every check base is created underneath it. It never parses a
# "kept" path from output and never deletes a directory it did not create.
#
# Cases:
#  1. normal portable run: exit 0, its own check base is removed.
#  2. mount-capability run (when a grove binary is available): exit 0; a real
#     mount succeeds and is cleaned up, or the host FUSE policy is a SKIP.
#  3. ordinary failure: `grok -r ... -p` fails; exit non-zero, FAIL propagated,
#     and one check base is kept under this root.
#  4. a normal run after the failure: exit 0, the kept base is untouched, and
#     the new check base is removed (no interference).
#  5. an early non-zero exit (git shim fails before checks start): exit
#     non-zero, a second check base is kept, and the first kept base survives.
set -uo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
CHECK="$HERE/check-grok-worktrees.sh"
BASH_BIN=${BASH_BIN:-$(command -v bash || true)}
REAL_GROK=${GROK_BIN:-$(command -v grok || true)}
if [ -z "$BASH_BIN" ] || [ -z "$REAL_GROK" ]; then
  echo "bash or grok not found" >&2
  exit 1
fi
REAL_GROK=$(cd "$(dirname "$REAL_GROK")" && printf '%s/%s\n' "$(pwd)" "$(basename "$REAL_GROK")")

FAIL=0
pass() { echo "PASS $1"; }
fail() { echo "FAIL $1: $2"; FAIL=1; }

TMP=$(mktemp -d "${TMPDIR:-/tmp}/f03-check-selftest.XXXXXX") || exit 1
cleanup() {
  [ -n "${TMP:-}" ] && rm -rf -- "$TMP"
}
trap cleanup EXIT
mkdir -p "$TMP/run" "$TMP/shim"

bases() {
  find "$TMP/run" -mindepth 1 -maxdepth 1 -type d -name 'grok-worktree-check.*' -print | sort
}
count_bases() {
  bases | wc -l | tr -d ' '
}

# ---- 1. normal portable run ------------------------------------------------
OUT=$(TMPDIR="$TMP/run" F03_TRY_MOUNT=0 "$BASH_BIN" "$CHECK" 2>&1)
RC=$?
if [ "$RC" -eq 0 ] && printf '%s' "$OUT" | grep -q "F03 check: PASS"; then
  pass "normal run exits 0"
else
  fail "normal run exits 0" "rc=$RC tail=$(printf '%s' "$OUT" | tail -3)"
fi
if [ "$(count_bases)" -eq 0 ]; then
  pass "normal run removed its own base"
else
  fail "normal run removed its own base" "kept: $(bases | tr '\n' ' ')"
fi

# ---- 2. mount-capability / blocked run ------------------------------------
if [ -n "${GROVE_BIN:-}" ] || command -v grove >/dev/null 2>&1; then
  OUT=$(TMPDIR="$TMP/run" F03_TRY_MOUNT=1 "$BASH_BIN" "$CHECK" 2>&1)
  RC=$?
  if [ "$RC" -eq 0 ] && printf '%s' "$OUT" | grep -q "F03 check: PASS" && \
     { printf '%s' "$OUT" | grep -q "grove clone mounted" || printf '%s' "$OUT" | grep -q "SKIP grove mount"; }; then
    pass "mount path is safe with or without FUSE permission"
  else
    fail "mount path is safe with or without FUSE permission" "rc=$RC tail=$(printf '%s' "$OUT" | tail -3)"
  fi
  if [ "$(count_bases)" -eq 0 ]; then
    pass "mount-path run removed its own base"
  else
    fail "mount-path run removed its own base" "kept: $(bases | tr '\n' ' ')"
  fi
else
  echo "SKIP mount path: no grove binary"
fi

# ---- 3. ordinary failure: resume command fails ---------------------------
cat > "$TMP/shim/grok" <<EOF
#!/usr/bin/env bash
if [ "\${1:-}" = "-r" ] && [ "\${3:-}" = "-p" ]; then
  echo "injected resume failure" >&2
  exit 7
fi
exec $(printf '%q' "$REAL_GROK") "\$@"
EOF
chmod +x "$TMP/shim/grok"
OUT=$(TMPDIR="$TMP/run" GROK_BIN="$TMP/shim/grok" F03_TRY_MOUNT=0 "$BASH_BIN" "$CHECK" 2>&1)
RC=$?
if [ "$RC" -ne 0 ] && printf '%s' "$OUT" | grep -q "FAIL resume same session" && \
   printf '%s' "$OUT" | grep -q "F03 check: FAIL"; then
  pass "resume failure reaches the exit code"
else
  fail "resume failure reaches the exit code" "rc=$RC tail=$(printf '%s' "$OUT" | tail -3)"
fi
if [ "$(count_bases)" -eq 1 ]; then
  pass "failed run keeps exactly its own base"
else
  fail "failed run keeps exactly its own base" "bases: $(bases | tr '\n' ' ')"
fi
FIRST_BASE=$(bases | head -1)
if [ -n "$FIRST_BASE" ] && [ -d "$FIRST_BASE/seed" ] && [ -d "$FIRST_BASE/home" ]; then
  pass "kept base contains the failed run's resources"
else
  fail "kept base contains the failed run's resources" "$FIRST_BASE"
fi

# ---- 4. a normal run after the failure must not interfere ----------------
OUT=$(TMPDIR="$TMP/run" F03_TRY_MOUNT=0 "$BASH_BIN" "$CHECK" 2>&1)
RC=$?
if [ "$RC" -eq 0 ] && printf '%s' "$OUT" | grep -q "F03 check: PASS"; then
  pass "normal run after failure exits 0"
else
  fail "normal run after failure exits 0" "rc=$RC tail=$(printf '%s' "$OUT" | tail -3)"
fi
if [ "$(count_bases)" -eq 1 ] && [ -n "$FIRST_BASE" ] && [ -d "$FIRST_BASE/seed" ]; then
  pass "normal run after failure leaves the kept base untouched"
else
  fail "normal run after failure leaves the kept base untouched" "bases: $(bases | tr '\n' ' ')"
fi

# ---- 5. early non-zero exit before checks start --------------------------
cat > "$TMP/shim/git" <<'EOF'
#!/usr/bin/env bash
exit 1
EOF
chmod +x "$TMP/shim/git"
OUT=$(TMPDIR="$TMP/run" GIT_BIN="$TMP/shim/git" F03_TRY_MOUNT=0 "$BASH_BIN" "$CHECK" 2>&1)
RC=$?
if [ "$RC" -ne 0 ] && printf '%s' "$OUT" | grep -q "FAIL seed repo setup"; then
  pass "early setup failure exits non-zero"
else
  fail "early setup failure exits non-zero" "rc=$RC tail=$(printf '%s' "$OUT" | tail -3)"
fi
if [ "$(count_bases)" -eq 2 ] && [ -n "$FIRST_BASE" ] && [ -d "$FIRST_BASE/seed" ]; then
  pass "early failure keeps its own base and the earlier one survives"
else
  fail "early failure keeps its own base and the earlier one survives" "bases: $(bases | tr '\n' ' ')"
fi

echo
if [ "$FAIL" -eq 0 ]; then
  echo "check self-test: PASS"
else
  echo "check self-test: FAIL"
fi
exit "$FAIL"
