#!/usr/bin/env bash
# Manual F03 check: official Grok session worktrees, resume, removal guards,
# registry DB, and the Grove clone gate/prepare-only path.
#
# Uses a throwaway HOME, seed repo and a local Responses stub. Never touches
# the caller's ~/.grok, existing mounts or repositories.
#
#   bash scripts/check-grok-worktrees.sh
#   GROVE_BIN=/path/to/grove bash scripts/check-grok-worktrees.sh
#
# Exit 0 when every assertion passes; non-zero otherwise. The temp directory
# is kept on failure for inspection.
set -uo pipefail

GROK_BIN=${GROK_BIN:-$(command -v grok || true)}
GROVE_BIN=${GROVE_BIN:-$(command -v grove || true)}
if [ -z "$GROK_BIN" ]; then
  echo "grok not found on PATH" >&2
  exit 1
fi

BASE=$(mktemp -d /tmp/grok-worktree-check.XXXXXX)
export HOME="$BASE/home"
export GROK_DISABLE_AUTOUPDATER=1
export LANG=C.UTF-8
mkdir -p "$HOME/.grok" "$BASE/seed" "$BASE/run"
chmod 700 "$BASE/run"
export XDG_RUNTIME_DIR="$BASE/run"
FAIL=0
MODEL_PID=

cleanup() {
  [ -n "$MODEL_PID" ] && kill "$MODEL_PID" 2>/dev/null
  "$GROK_BIN" worktree rm -f $(cd "$BASE/seed" && "$GROK_BIN" worktree list --json 2>/dev/null \
    | python3 -c 'import json,sys; print(" ".join(r["path"] for r in json.load(sys.stdin)))' 2>/dev/null) \
    >/dev/null 2>&1 || true
  if [ "$FAIL" -eq 0 ]; then rm -rf "$BASE"; else echo "kept for inspection: $BASE" >&2; fi
}
trap cleanup EXIT

pass() { echo "PASS $1"; }
fail() { echo "FAIL $1: $2"; FAIL=1; }
assert_contains() {
  if printf '%s' "$2" | grep -q -- "$3"; then pass "$1"; else fail "$1" "missing '$3' in: $2"; fi
}
assert_empty() {
  if [ -z "$2" ]; then pass "$1"; else fail "$1" "unexpected: $2"; fi
}

# ---- seed repository -------------------------------------------------------
(
  cd "$BASE/seed"
  git init -q -b main
  git config user.email f03@example.invalid
  git config user.name "F03 check"
  printf 'main\n' > shared.txt
  git add . && git commit -qm init
  printf 'v2\n' >> shared.txt
  git add . && git commit -qm second
  git tag v1
  git checkout -qb feat && printf 'feat\n' > feat.txt
  git add . && git commit -qm feat
  git checkout -q main
  git init -q --bare "$BASE/origin.git"
  git remote add origin "$BASE/origin.git"
  git push -q origin main feat v1
) || { echo "seed repo setup failed" >&2; exit 1; }

# ---- local Responses stub --------------------------------------------------
PORT=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()')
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
PORT=$PORT python3 "$BASE/model.py" & MODEL_PID=$!
sleep 0.5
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

# ---- worktree create by ref, list, show ------------------------------------
cd "$BASE/seed"
OUT=$("$GROK_BIN" worktree create alpha 2>&1) || fail "create default" "$OUT"
WT=$(dirname "$OUT")
OUT=$("$GROK_BIN" worktree create beta --ref feat 2>&1) || fail "create --ref feat" "$OUT"
OUT=$("$GROK_BIN" worktree create gamma --ref v1 2>&1) || fail "create --ref v1" "$OUT"
OUT=$("$GROK_BIN" worktree create delta --ref "$(git rev-list --max-parents=0 HEAD)" 2>&1) || fail "create --ref commit" "$OUT"
[ -f "$WT/beta/feat.txt" ] && pass "ref branch content" || fail "ref branch content" "feat.txt missing"
[ ! -e "$WT/gamma/feat.txt" ] && pass "tag content" || fail "tag content" "unexpected feat.txt"
LIST=$("$GROK_BIN" worktree list 2>&1) || fail "worktree list" "$LIST"
assert_contains "list names the worktrees" "$LIST" "alpha"
SHOW=$("$GROK_BIN" worktree show alpha 2>&1) || fail "worktree show" "$SHOW"
assert_contains "show reports the source repo" "$SHOW" "$BASE/seed"

# ---- independent files -----------------------------------------------------
echo alpha > "$WT/alpha/alpha-only.txt"
echo beta > "$WT/beta/beta-only.txt"
[ -f "$WT/alpha/alpha-only.txt" ] && [ ! -e "$WT/beta/alpha-only.txt" ] && pass "independent files" \
  || fail "independent files" "alpha/beta overlap"

# ---- session, resume association, fork -------------------------------------
SID=
(
  cd "$BASE/seed"
  OUT=$("$GROK_BIN" -w sessionwt -p "F03 first" 2>&1) || fail "session in worktree" "$OUT"
  SID=$(find "$HOME/.grok/sessions" -path "*sessionwt*" -name chat_history.jsonl -printf '%h\n' | head -1 | xargs -r basename)
  [ -n "$SID" ] || fail "session id found" "no session store"
  OUT=$("$GROK_BIN" -r "$SID" -p "F03 second" 2>&1) || fail "resume same session" "$OUT"
  assert_contains "resume reports original worktree" "$OUT" "originally in"
  OUT2=$("$GROK_BIN" -w resumedwt -r "$SID" -p "F03 third" 2>&1) || fail "resume in new worktree" "$OUT2"
)
HIST=$(find "$HOME/.grok/sessions" -path "*resumedwt*" -name chat_history.jsonl -print -quit)
if [ -n "$HIST" ] && grep -q "F03 first" "$HIST" && grep -q "F03 third" "$HIST"; then
  pass "fork inherits conversation"
else
  fail "fork inherits conversation" "history not inherited"
fi

# ---- removal guard, gc, db -------------------------------------------------
OUT=$("$GROK_BIN" worktree rm beta 2>&1)
[ $? -ne 0 ] && assert_contains "dirty rm refused" "$OUT" "unsaved work: dirty" || fail "dirty rm refused" "$OUT"
"$GROK_BIN" worktree rm -f beta >/dev/null 2>&1 || fail "force rm" "failed"
"$GROK_BIN" worktree rm gamma >/dev/null 2>&1 || fail "clean rm" "failed"
sleep 2
GC=$("$GROK_BIN" worktree gc --max-age 1s 2>&1) || fail "gc" "$GC"
assert_contains "gc keeps dirty worktree" "$GC" "dirty"
[ -d "$WT/alpha" ] && pass "dirty worktree remains" || fail "dirty worktree remains" "alpha removed"
OUT=$("$GROK_BIN" worktree rm "$BASE/plain-dir" 2>&1); [ $? -ne 0 ] && pass "plain dir refused" \
  || fail "plain dir refused" "$OUT"
PATH_DB=$("$GROK_BIN" worktree db path 2>&1); assert_contains "db path" "$PATH_DB" "worktrees.db"
REBUILD=$("$GROK_BIN" worktree db rebuild 2>&1); assert_contains "db rebuild scans" "$REBUILD" "Discovered:"

# ---- Grove gate, mount condition, prepare-only history ---------------------
OUT=$("$GROK_BIN" clone "file://$BASE/origin.git" "$BASE/clone-off" 2>&1); [ $? -ne 0 ] \
  && assert_contains "clone gate off" "$OUT" "grok clone is disabled" || fail "clone gate off" "$OUT"
if [ -n "$GROVE_BIN" ]; then
  mkdir -p "$BASE/grove-bin"; ln -sf "$GROVE_BIN" "$BASE/grove-bin/grove"
  export PATH="$BASE/grove-bin:$PATH"
  OUT=$(GROK_CLONE=1 "$GROK_BIN" clone "file://$BASE/origin.git" "$BASE/clone-mount" 2>&1)
  if [ $? -ne 0 ] && printf '%s' "$OUT" | grep -q "FUSE mount failed"; then
    pass "grove mount condition reported"
    printf '%s\n' "$OUT" | grep -q "user_allow_other" && pass "fuse.conf requirement named" \
      || fail "fuse.conf requirement named" "$OUT"
  else
    fail "grove mount condition reported" "clone outcome: $OUT"
  fi
  PREP=$("$GROVE_BIN" clone --prepare-only -b main "file://$BASE/origin.git" "$BASE/prepare" 2>&1)
  [ $? -eq 0 ] && pass "prepare-only clone" || fail "prepare-only clone" "$PREP"
  if [ -f "$BASE/prepare/.git/shallow" ] && [ "$(git -C "$BASE/prepare" config --get remote.origin.partialclonefilter)" = "blob:none" ]; then
    pass "depth-1 blob:none bootstrap"
  else
    fail "depth-1 blob:none bootstrap" "not shallow/partial"
  fi
  ( cd "$BASE/prepare" && git fetch --unshallow origin >/dev/null 2>&1 )
  [ ! -f "$BASE/prepare/.git/shallow" ] && pass "history deepen" || fail "history deepen" "still shallow"
else
  echo "SKIP Grove checks: set GROVE_BIN to a grove binary"
fi

echo
if [ "$FAIL" -eq 0 ]; then echo "F03 check: PASS"; else echo "F03 check: FAIL"; fi
exit "$FAIL"
