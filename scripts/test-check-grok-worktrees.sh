#!/usr/bin/env bash
# Self-test for scripts/check-grok-worktrees.sh.
#
# 1. Positive portable run: F03_TRY_MOUNT=0, expect exit 0 and PASS.
# 2. Positive mount-capability run, when a grove binary is available:
#    expect exit 0; either the mount succeeds and is cleaned up, or the host
#    FUSE policy is reported as a SKIP. Both are safe.
# 3. Targeted controlled failure: a shim makes `grok -r ... -p` fail; expect
#    the check to report FAIL resume same session and a non-zero exit code.
#
# Only /tmp/f03-check-selftest.* and the check's own /tmp tree are used.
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

TMP=$(mktemp -d /tmp/f03-check-selftest.XXXXXX) || exit 1
cleanup() {
  [ -n "${TMP:-}" ] && rm -rf -- "$TMP"
}
trap cleanup EXIT

# ---- 1. positive portable run ---------------------------------------------
OUT=$(F03_TRY_MOUNT=0 "$BASH_BIN" "$CHECK" 2>&1)
RC=$?
if [ "$RC" -eq 0 ] && printf '%s' "$OUT" | grep -q "F03 check: PASS"; then
  pass "positive run exits 0"
else
  fail "positive run exits 0" "rc=$RC tail=$(printf '%s' "$OUT" | tail -3)"
fi

# ---- 2. positive mount-capability / blocked path ---------------------------
if [ -n "${GROVE_BIN:-}" ] || command -v grove >/dev/null 2>&1; then
  OUT=$(F03_TRY_MOUNT=1 "$BASH_BIN" "$CHECK" 2>&1)
  RC=$?
  if [ "$RC" -eq 0 ] && printf '%s' "$OUT" | grep -q "F03 check: PASS" && \
     { printf '%s' "$OUT" | grep -q "grove clone mounted" || printf '%s' "$OUT" | grep -q "SKIP grove mount"; }; then
    pass "mount path is safe with or without FUSE permission"
  else
    fail "mount path is safe with or without FUSE permission" "rc=$RC tail=$(printf '%s' "$OUT" | tail -3)"
  fi
else
  echo "SKIP mount path: no grove binary"
fi

# ---- 3. targeted controlled failure ---------------------------------------
cat > "$TMP/grok" <<EOF
#!/usr/bin/env bash
if [ "\${1:-}" = "-r" ] && [ "\${3:-}" = "-p" ]; then
  echo "injected resume failure" >&2
  exit 7
fi
exec $(printf '%q' "$REAL_GROK") "\$@"
EOF
chmod +x "$TMP/grok"
OUT=$(GROK_BIN="$TMP/grok" F03_TRY_MOUNT=0 "$BASH_BIN" "$CHECK" 2>&1)
RC=$?
if [ "$RC" -ne 0 ] && printf '%s' "$OUT" | grep -q "FAIL resume same session" && \
   printf '%s' "$OUT" | grep -q "F03 check: FAIL"; then
  pass "resume failure reaches the exit code"
else
  fail "resume failure reaches the exit code" "rc=$RC tail=$(printf '%s' "$OUT" | tail -3)"
fi
if printf '%s' "$OUT" | grep -q "kept for inspection: /tmp/grok-worktree-check\."; then
  pass "failed run keeps its worktree for inspection"
else
  fail "failed run keeps its worktree for inspection" "no kept path in output"
fi
KEPT=$(printf '%s\n' "$OUT" | sed -n 's/^kept for inspection: //p' | head -1)
case "$KEPT" in
  /tmp/grok-worktree-check.*) [ -d "$KEPT" ] && rm -rf -- "$KEPT" ;;
esac

echo
if [ "$FAIL" -eq 0 ]; then
  echo "check self-test: PASS"
else
  echo "check self-test: FAIL"
fi
exit "$FAIL"
