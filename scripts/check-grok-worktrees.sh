#!/usr/bin/env bash
# Manual F03 check: official Grok session worktrees, resume, removal guards,
# registry DB, and the Grove clone gate / prepare-only path.
#
# One owner: this script creates a single mktemp root, then runs the check body
# as an `env -i` subprocess. Callers cannot supply a base directory. A real
# Grove mount is attempted only when a grove binary is available; a host that
# blocks FUSE `allow_other` is reported as SKIP and prepare-only still runs.
#
#   bash scripts/check-grok-worktrees.sh
#   GROVE_BIN=/path/to/grove bash scripts/check-grok-worktrees.sh
#   F03_TRY_MOUNT=0 bash scripts/check-grok-worktrees.sh   # skip a real mount
#
# Exit 0 only when every assertion passes *and* cleanup succeeds. A failed or
# interrupted run keeps its own temp root for inspection and preserves its
# status; its own model/daemon/mount are stopped first.
set -uo pipefail

abspath() {
  case "$1" in
    /*) printf '%s\n' "$1" ;;
    *) printf '%s/%s\n' "$(cd "$(dirname "$1")" && pwd)" "$(basename "$1")" ;;
  esac
}

resolve_bin() {
  local value=$1 found
  [ -n "$value" ] || return 1
  case "$value" in
    */*) found=$value ;;
    *) found=$(command -v "$value" 2>/dev/null) || return 1 ;;
  esac
  [ -x "$found" ] || return 1
  abspath "$found"
}

run_checks() {
  set -uo pipefail
  BASE=${F03_BASE:?}
  [ -d "$BASE" ] || { echo "missing owned base: $BASE" >&2; exit 1; }
  HOME="$BASE/home"
  TMPDIR="$BASE/tmp"
  export HOME TMPDIR
  export XDG_RUNTIME_DIR="$BASE/run"
  export XDG_CONFIG_HOME="$BASE/home/.config"
  export XDG_DATA_HOME="$BASE/home/.local/share"
  export XDG_CACHE_HOME="$BASE/home/.cache"
  export XDG_STATE_HOME="$BASE/home/.local/state"
  export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
  export GROK_DISABLE_AUTOUPDATER=1
  GIT=$GIT_BIN
  FAIL=0
  PASS_COUNT=0
  FAIL_COUNT=0
  MODEL_PID=
  MOUNT_PATH=
  GROVE_ATTEMPTED=0

  pass() {
    PASS_COUNT=$((PASS_COUNT + 1))
    echo "PASS $1"
  }

  fail() {
    FAIL=1
    FAIL_COUNT=$((FAIL_COUNT + 1))
    echo "FAIL $1: $2"
  }

  die() {
    fail "$1" "$2"
    exit 1
  }

  assert_contains() {
    if printf '%s' "$2" | grep -q -- "$3"; then
      pass "$1"
    else
      fail "$1" "missing '$3' in: $2"
    fi
  }

  is_mounted() {
    local p=${1:-} real
    [ -n "$p" ] || return 1
    real=$(cd "$p" 2>/dev/null && pwd -P) || real=$p
    if [ -r /proc/mounts ]; then
      grep -qF " $p " /proc/mounts || grep -qF " $real " /proc/mounts
    else
      mount 2>/dev/null | grep -qF " on $real "
    fi
  }

  cleanup() {
    local status=$? cleanup_status=0
    trap - EXIT INT TERM HUP
    if [ -n "$MODEL_PID" ]; then
      kill "$MODEL_PID" 2>/dev/null || true
    fi
    if [ "$GROVE_ATTEMPTED" -eq 1 ] && [ -n "${GROVE_BIN:-}" ]; then
      if ! "$GROVE_BIN" daemon stop >/dev/null 2>&1; then
        if "$GROVE_BIN" daemon status >/dev/null 2>&1; then
          echo "grove daemon stop failed" >&2
          cleanup_status=1
        fi
      fi
    fi
    if is_mounted "$MOUNT_PATH"; then
      echo "mount still active at $MOUNT_PATH" >&2
      cleanup_status=1
    fi
    if [ "$status" -eq 0 ] && [ "$cleanup_status" -eq 0 ]; then
      if ! rm -rf -- "$BASE"; then
        echo "could not remove $BASE" >&2
        cleanup_status=1
      fi
    fi
    if [ "$status" -ne 0 ] || [ "$cleanup_status" -ne 0 ]; then
      echo "kept for inspection: $BASE" >&2
    fi
    if [ "$status" -eq 0 ] && [ "$cleanup_status" -ne 0 ]; then
      exit "$cleanup_status"
    fi
    exit "$status"
  }
  trap cleanup EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  trap 'exit 129' HUP

  [ -d "$BASE/home/.grok" ] || mkdir -p "$BASE/home/.grok"
  [ -d "$BASE/seed" ] || mkdir -p "$BASE/seed"

  # ---- seed repository -----------------------------------------------------
  if ! (
    cd "$BASE/seed" &&
    "$GIT" init -q -b main &&
    "$GIT" config user.email f03@example.invalid &&
    "$GIT" config user.name "F03 check" &&
    printf 'main\n' > shared.txt &&
    "$GIT" add . && "$GIT" commit -qm init &&
    printf 'v2\n' >> shared.txt &&
    "$GIT" add . && "$GIT" commit -qm second &&
    "$GIT" tag v1 &&
    "$GIT" checkout -qb feat && printf 'feat\n' > feat.txt &&
    "$GIT" add . && "$GIT" commit -qm feat &&
    "$GIT" checkout -q main &&
    "$GIT" init -q --bare "$BASE/origin.git" &&
    "$GIT" remote add origin "$BASE/origin.git" &&
    "$GIT" push -q origin main feat v1
  ); then
    die "seed repo setup" "git commands failed"
  fi

  # ---- local Responses stub ------------------------------------------------
  PORT=$("$PYTHON_BIN" -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()') \
    || die "model port" "could not reserve a loopback port"
  cat > "$BASE/model.py" <<'PY'
import http.server, json, os, threading
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_POST(self):
        self.rfile.read(int(self.headers.get('content-length', 0)))
        text = 'F03-ACK'
        frames = []
        def emit(kind, **extra):
            frames.append('event: ' + kind + '\ndata: ' + json.dumps({'type': kind, 'sequence_number': len(frames), **extra}) + '\n\n')
        item = {'id': 'm1', 'type': 'message', 'role': 'assistant', 'status': 'completed',
                'content': [{'type': 'output_text', 'text': text, 'annotations': []}]}
        emit('response.created', response={'id': 'r1', 'object': 'response', 'created_at': 1, 'status': 'in_progress', 'model': 'f03', 'output': []})
        emit('response.output_item.added', output_index=0, item={'id': 'm1', 'type': 'message', 'role': 'assistant', 'status': 'in_progress', 'content': []})
        emit('response.output_text.delta', output_index=0, content_index=0, item_id='m1', delta=text)
        emit('response.output_item.done', output_index=0, item=item)
        emit('response.completed', response={'id': 'r1', 'object': 'response', 'created_at': 1, 'status': 'completed', 'model': 'f03', 'output': [item],
             'usage': {'input_tokens': 1, 'output_tokens': 1, 'total_tokens': 2, 'input_tokens_details': {'cached_tokens': 0}, 'output_tokens_details': {'reasoning_tokens': 0}}})
        data = ''.join(frames).encode()
        self.send_response(200); self.send_header('Content-Type', 'text/event-stream')
        self.send_header('Content-Length', str(len(data))); self.end_headers(); self.wfile.write(data)
threading.Thread(target=http.server.ThreadingHTTPServer(('127.0.0.1', int(os.environ['PORT'])), H).serve_forever, daemon=True).start()
threading.Event().wait()
PY
  PORT=$PORT "$PYTHON_BIN" "$BASE/model.py" &
  MODEL_PID=$!
  i=0
  while [ "$i" -lt 50 ]; do
    if "$PYTHON_BIN" -c "import socket; s=socket.create_connection(('127.0.0.1',$PORT),0.2); s.close()" 2>/dev/null; then
      break
    fi
    i=$((i + 1))
    sleep 0.1
  done
  [ "$i" -lt 50 ] || die "model stub" "did not listen on 127.0.0.1:$PORT"
  cat > "$HOME/.grok/config.toml" <<EOF
[cli]
auto_update = false
[models]
default = "f03"
[model.f03]
model = "f03"
name = "F03 check"
base_url = "http://127.0.0.1:$PORT/v1"
api_key = "offline-placeholder"
api_backend = "responses"
context_window = 131072
EOF

  # ---- worktree create by ref, list, show --------------------------------
  cd "$BASE/seed" || die "seed cwd" "missing"
  if OUT=$("$GROK_BIN" worktree create alpha 2>&1); then
    WT=$(dirname "$OUT")
    case "$WT" in
      "$BASE"/home/.grok/worktrees/*) pass "create default" ;;
      *) fail "worktree path" "outside the isolated HOME: $WT"; WT= ;;
    esac
  else
    WT=
    fail "create default" "$OUT"
  fi
  if OUT=$("$GROK_BIN" worktree create beta --ref feat 2>&1); then
    pass "create --ref feat"
  else
    fail "create --ref feat" "$OUT"
  fi
  if OUT=$("$GROK_BIN" worktree create gamma --ref v1 2>&1); then
    pass "create --ref v1"
  else
    fail "create --ref v1" "$OUT"
  fi
  if OUT=$("$GROK_BIN" worktree create delta --ref "$("$GIT" rev-list --max-parents=0 HEAD)" 2>&1); then
    pass "create --ref commit"
  else
    fail "create --ref commit" "$OUT"
  fi
  if [ -n "$WT" ] && [ -f "$WT/beta/feat.txt" ]; then
    pass "ref branch content"
  else
    fail "ref branch content" "feat.txt missing"
  fi
  if [ -n "$WT" ] && [ ! -e "$WT/gamma/feat.txt" ]; then
    pass "tag content"
  else
    fail "tag content" "unexpected feat.txt"
  fi
  if LIST=$("$GROK_BIN" worktree list 2>&1); then
    assert_contains "list names the worktrees" "$LIST" "alpha"
  else
    fail "worktree list" "$LIST"
  fi
  if SHOW=$("$GROK_BIN" worktree show alpha 2>&1); then
    assert_contains "show reports the source repo" "$SHOW" "$BASE/seed"
  else
    fail "worktree show" "$SHOW"
  fi

  # ---- independent files ---------------------------------------------------
  if [ -n "$WT" ] && [ -d "$WT/alpha" ] && [ -d "$WT/beta" ]; then
    echo alpha > "$WT/alpha/alpha-only.txt"
    echo beta > "$WT/beta/beta-only.txt"
    if [ -f "$WT/alpha/alpha-only.txt" ] && [ ! -e "$WT/beta/alpha-only.txt" ]; then
      pass "independent files"
    else
      fail "independent files" "alpha/beta overlap"
    fi
  else
    fail "independent files" "worktrees missing"
  fi

  # ---- session, resume association, fork -----------------------------------
  SID=
  if OUT=$("$GROK_BIN" -w sessionwt -p "F03 first" 2>&1); then
    pass "session in worktree"
  else
    fail "session in worktree" "$OUT"
  fi
  HIST=$(find "$HOME/.grok/sessions" -path "*sessionwt*" -name chat_history.jsonl -print 2>/dev/null | head -1)
  if [ -n "$HIST" ]; then
    SID=$(basename "$(dirname "$HIST")")
    pass "session id found"
  else
    fail "session id found" "no session store"
  fi
  if [ -n "$SID" ]; then
    if OUT=$("$GROK_BIN" -r "$SID" -p "F03 second" 2>&1); then
      assert_contains "resume same session" "$OUT" "originally in"
    else
      fail "resume same session" "$OUT"
    fi
    if OUT=$("$GROK_BIN" -w resumedwt -r "$SID" -p "F03 third" 2>&1); then
      pass "resume in new worktree"
    else
      fail "resume in new worktree" "$OUT"
    fi
  else
    fail "resume same session" "no session id"
    fail "resume in new worktree" "no session id"
  fi
  HIST=$(find "$HOME/.grok/sessions" -path "*resumedwt*" -name chat_history.jsonl -print 2>/dev/null | head -1)
  if [ -n "$HIST" ] && grep -q "F03 first" "$HIST" && grep -q "F03 third" "$HIST"; then
    pass "fork inherits conversation"
  else
    fail "fork inherits conversation" "history not inherited"
  fi

  # ---- removal guard, gc, db -----------------------------------------------
  if OUT=$("$GROK_BIN" worktree rm beta 2>&1); then
    fail "dirty rm refused" "removed a dirty worktree"
  else
    assert_contains "dirty rm refused" "$OUT" "unsaved work: dirty"
  fi
  if "$GROK_BIN" worktree rm -f beta >/dev/null 2>&1; then
    pass "force rm"
  else
    fail "force rm" "failed"
  fi
  if "$GROK_BIN" worktree rm gamma >/dev/null 2>&1; then
    pass "clean rm"
  else
    fail "clean rm" "failed"
  fi
  sleep 2
  if GC=$("$GROK_BIN" worktree gc --max-age 1s 2>&1); then
    assert_contains "gc keeps dirty worktree" "$GC" "dirty"
  else
    fail "gc" "$GC"
  fi
  if [ -n "$WT" ] && [ -d "$WT/alpha" ]; then
    pass "dirty worktree remains"
  else
    fail "dirty worktree remains" "alpha removed"
  fi
  mkdir -p "$BASE/plain-dir"
  if OUT=$("$GROK_BIN" worktree rm "$BASE/plain-dir" 2>&1); then
    fail "plain dir refused" "removed a plain directory"
  else
    assert_contains "plain dir refusal reason" "$OUT" "not a grok worktree"
  fi
  if PATH_DB=$("$GROK_BIN" worktree db path 2>&1); then
    assert_contains "db path" "$PATH_DB" "worktrees.db"
  else
    fail "db path" "$PATH_DB"
  fi
  if REBUILD=$("$GROK_BIN" worktree db rebuild 2>&1); then
    assert_contains "db rebuild scans" "$REBUILD" "Discovered:"
  else
    fail "db rebuild scans" "$REBUILD"
  fi

  # ---- Grove gate, optional mount, prepare-only history --------------------
  if OUT=$("$GROK_BIN" clone "file://$BASE/origin.git" "$BASE/clone-off" 2>&1); then
    fail "clone gate off" "clone unexpectedly succeeded"
  else
    assert_contains "clone gate off" "$OUT" "grok clone is disabled"
  fi

  if [ -z "${GROVE_BIN:-}" ]; then
    echo "SKIP Grove checks: grove binary not found (set GROVE_BIN)"
  else
    mkdir -p "$BASE/grove-bin"
    ln -sf "$GROVE_BIN" "$BASE/grove-bin/grove"
    export PATH="$BASE/grove-bin:$PATH"
    if [ "${F03_TRY_MOUNT:-1}" = "1" ]; then
      GROVE_ATTEMPTED=1
      MOUNT_PATH="$BASE/clone-mount"
      if OUT=$(GROK_CLONE=1 "$GROK_BIN" clone "file://$BASE/origin.git" "$MOUNT_PATH" 2>&1) && is_mounted "$MOUNT_PATH"; then
        pass "grove clone mounted"
        if CLONE_LIST=$("$GROK_BIN" worktree list --type clone --json 2>&1) && printf '%s' "$CLONE_LIST" | grep -qF "$MOUNT_PATH"; then
          pass "grove clone listed"
        else
          fail "grove clone listed" "$CLONE_LIST"
        fi
        if "$GROK_BIN" worktree rm -f "$MOUNT_PATH" >/dev/null 2>&1; then
          if is_mounted "$MOUNT_PATH"; then
            fail "grove clone unmounted" "still mounted after rm"
          else
            pass "grove clone unmounted"
            MOUNT_PATH=
          fi
        else
          fail "grove clone unmounted" "worktree rm failed"
        fi
      elif printf '%s' "$OUT" | grep -q "FUSE mount failed" && printf '%s' "$OUT" | grep -q "allow_other"; then
        echo "SKIP grove mount: host FUSE policy blocks allow_other; prepare-only checks still run"
        printf '%s\n' "$OUT" | sed 's/^/  /'
      else
        fail "grove clone" "$OUT"
      fi
    else
      echo "SKIP grove mount: F03_TRY_MOUNT=0"
    fi
    if PREP=$("$GROVE_BIN" clone --prepare-only -b main "file://$BASE/origin.git" "$BASE/prepare" 2>&1); then
      pass "prepare-only clone"
    else
      fail "prepare-only clone" "$PREP"
    fi
    if [ -f "$BASE/prepare/.git/shallow" ] && \
       [ "$("$GIT" -C "$BASE/prepare" config --get remote.origin.partialclonefilter)" = "blob:none" ]; then
      pass "depth-1 blob:none bootstrap"
    else
      fail "depth-1 blob:none bootstrap" "not shallow/partial"
    fi
    if ( cd "$BASE/prepare" && "$GIT" fetch --unshallow origin >/dev/null 2>&1 ); then
      if [ ! -f "$BASE/prepare/.git/shallow" ]; then
        pass "history deepen"
      else
        fail "history deepen" "still shallow"
      fi
    else
      fail "history deepen" "fetch --unshallow failed"
    fi
  fi

  if is_mounted "$MOUNT_PATH"; then
    fail "grove mount cleanup" "still mounted"
  fi
  echo
  if [ "$FAIL" -eq 0 ]; then
    echo "F03 check: PASS ($PASS_COUNT checks)"
  else
    echo "F03 check: FAIL ($PASS_COUNT passed, $FAIL_COUNT failed)"
  fi
  exit "$FAIL"
}

# ---- single owner: create the one base, run the body under env -i ----------
GROK_BIN=$(resolve_bin "${GROK_BIN:-grok}") || {
  echo "grok not found (set GROK_BIN)" >&2
  exit 1
}
REQUESTED_GROVE=${GROVE_BIN:-}
GROVE_BIN=
if [ -n "$REQUESTED_GROVE" ] || command -v grove >/dev/null 2>&1; then
  GROVE_BIN=$(resolve_bin "${REQUESTED_GROVE:-grove}") || {
    echo "GROVE_BIN is not executable" >&2
    exit 1
  }
fi
GIT_BIN=$(resolve_bin "${GIT_BIN:-git}") || {
  echo "git not found" >&2
  exit 1
}
PYTHON_BIN=$(resolve_bin "${PYTHON_BIN:-python3}") || {
  echo "python3 not found" >&2
  exit 1
}
BASH_BIN=$(resolve_bin "${BASH_BIN:-bash}") || {
  echo "bash not found" >&2
  exit 1
}
BASE_PARENT=${TMPDIR:-/tmp}
case "$BASE_PARENT" in
  /*) ;;
  *) BASE_PARENT=$(cd "$BASE_PARENT" && pwd) || exit 1 ;;
esac
BASE=$(mktemp -d "$BASE_PARENT/grok-worktree-check.XXXXXX") || exit 1
BASE=$(abspath "$BASE")
mkdir -p "$BASE/home" "$BASE/tmp" "$BASE/run" "$BASE/seed"
chmod 700 "$BASE/home" "$BASE/tmp" "$BASE/run"
SAFE_PATH=$(dirname "$GIT_BIN"):$(dirname "$PYTHON_BIN"):$(dirname "$GROK_BIN"):/usr/bin:/bin
[ -n "$GROVE_BIN" ] && SAFE_PATH="$BASE/grove-bin:$SAFE_PATH"
exec env -i \
  HOME="$BASE/home" \
  PATH="$SAFE_PATH" \
  TMPDIR="$BASE/tmp" \
  LANG=C LC_ALL=C TZ=UTC \
  XDG_RUNTIME_DIR="$BASE/run" \
  XDG_CONFIG_HOME="$BASE/home/.config" \
  XDG_DATA_HOME="$BASE/home/.local/share" \
  XDG_CACHE_HOME="$BASE/home/.cache" \
  XDG_STATE_HOME="$BASE/home/.local/state" \
  GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null \
  GROK_DISABLE_AUTOUPDATER=1 \
  F03_BASE="$BASE" \
  GROK_BIN="$GROK_BIN" GROVE_BIN="$GROVE_BIN" \
  GIT_BIN="$GIT_BIN" PYTHON_BIN="$PYTHON_BIN" BASH_BIN="$BASH_BIN" \
  F03_TRY_MOUNT="${F03_TRY_MOUNT:-1}" \
  "$BASH_BIN" -c "set -uo pipefail
$(declare -f run_checks)
run_checks"
