#!/bin/zsh
# Folio: one-step start. Double-click in Finder, or run `zsh start.command`.
# First run installs everything; later runs just start the servers.

cd "$(dirname "$0")" || exit 1
ROOT="$PWD"
LOGS="$ROOT/.logs"
mkdir -p "$LOGS"

# Optional settings (e.g. FOLIO_GOOGLE_CLIENT_ID) go in folio.env next to this file.
if [[ -f "$ROOT/folio.env" ]]; then
  set -a; source "$ROOT/folio.env"; set +a
fi

say() { print -P "%F{180}folio%f  $1"; }
fail() { print -P "%F{red}folio  $1%f"; echo; read -k1 "?Press any key to close."; exit 1; }

# Homebrew may not be on PATH when launched from Finder.
for p in /opt/homebrew/bin /usr/local/bin; do [[ -d $p ]] && PATH="$p:$PATH"; done
export PATH

# ---- Python 3.10+ ----------------------------------------------------------
PY=""
for c in python3.13 python3.12 python3.11 python3.10 python3; do
  if command -v $c >/dev/null 2>&1 && $c -c 'import sys; sys.exit(sys.version_info < (3,10))' 2>/dev/null; then
    PY=$(command -v $c); break
  fi
done
if [[ -z $PY ]]; then
  if command -v brew >/dev/null; then say "Installing Python…"; brew install python || fail "Python install failed."
    PY=$(command -v python3)
  else fail "Python 3.10+ is needed. Install Homebrew (https://brew.sh), then run this again."; fi
fi

# ---- Node 20+ --------------------------------------------------------------
if ! command -v node >/dev/null || ! node -e 'process.exit(+process.versions.node.split(".")[0] < 20 ? 1 : 0)'; then
  if command -v brew >/dev/null; then say "Installing Node…"; brew install node || fail "Node install failed."
  else fail "Node 20+ is needed. Install Homebrew (https://brew.sh), then run this again."; fi
fi

# ---- Stop any previous run, then make sure its ports are really free --------
PIDFILE="$LOGS/pids"
if [[ -f $PIDFILE ]]; then
  for pid in $(cat "$PIDFILE"); do
    pkill -TERM -P "$pid" 2>/dev/null
    kill -TERM "$pid" 2>/dev/null
  done
  rm -f "$PIDFILE"
fi
for port in 8000 3000; do
  for i in {1..24}; do
    pids=$(lsof -nP -iTCP:$port -sTCP:LISTEN -t 2>/dev/null)
    [[ -z $pids ]] && break
    if (( i < 12 )); then kill $pids 2>/dev/null; else kill -9 $pids 2>/dev/null; fi
    sleep 0.25
  done
  if lsof -nP -iTCP:$port -sTCP:LISTEN -t >/dev/null 2>&1; then
    fail "Port $port is still in use by another program. Close it and try again."
  fi
done

# ---- Backend ----------------------------------------------------------------
cd "$ROOT/backend" || fail "backend folder missing."
if [[ ! -x .venv/bin/python ]]; then
  say "Setting up the backend (first run)…"
  "$PY" -m venv .venv || fail "Couldn't create the Python environment."
fi
REQ_HASH=$(cat requirements.txt requirements-voice.txt 2>/dev/null | shasum | cut -d' ' -f1)
if [[ ! -f .venv/.req-hash || $(cat .venv/.req-hash) != $REQ_HASH ]]; then
  say "Installing backend packages…"
  .venv/bin/pip install -q --upgrade pip >/dev/null
  .venv/bin/pip install -q -r requirements.txt -r requirements-voice.txt || fail "Backend install failed."
  echo $REQ_HASH > .venv/.req-hash
fi
.venv/bin/python manage.py migrate --noinput -v 0 || fail "Database setup failed."
# Read-aloud voices: a one-time ~350 MB download, checked before use.
MODELS="$ROOT/backend/models"
mkdir -p "$MODELS"
VOICE_URL="https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0"
for entry in \
  "kokoro-v1.0.onnx 7d5df8ecf7d4b1878015a32686053fd0eebe2bc377234608764cc0ef3636a6c5" \
  "voices-v1.0.bin bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d"; do
  name=${entry%% *}; sum=${entry##* }
  [[ -s "$MODELS/$name" ]] && continue
  say "Downloading read-aloud voices ($name, one time)…"
  if curl -fL --progress-bar -o "$MODELS/$name.part" "$VOICE_URL/$name" \
     && [[ $(shasum -a 256 "$MODELS/$name.part" | cut -d' ' -f1) == $sum ]]; then
    mv "$MODELS/$name.part" "$MODELS/$name"
  else
    rm -f "$MODELS/$name.part"
    say "Voice download didn't finish. Reading aloud stays off until the next start."
  fi
done

# Free classics: a weekly copy of Gutenberg's catalogue, fetched in the background.
.venv/bin/python manage.py load_classics >"$LOGS/classics.log" 2>&1 &
.venv/bin/python manage.py runserver 127.0.0.1:8000 >"$LOGS/backend.log" 2>&1 &
BACKEND=$!

# ---- Frontend ---------------------------------------------------------------
cd "$ROOT/frontend" || fail "frontend folder missing."
LOCK_HASH=$(shasum package-lock.json | cut -d' ' -f1)
if [[ ! -d node_modules || ! -f node_modules/.lock-hash || $(cat node_modules/.lock-hash) != $LOCK_HASH ]]; then
  say "Installing frontend packages (first run takes a minute)…"
  npm install --no-audit --no-fund --loglevel=error || fail "Frontend install failed."
  echo $LOCK_HASH > node_modules/.lock-hash
fi
[[ -f public/pdf.worker.min.mjs ]] || node scripts/copy-pdf-worker.mjs >/dev/null
NEXT_TELEMETRY_DISABLED=1 npm run dev -- -p 3000 >"$LOGS/frontend.log" 2>&1 &
FRONTEND=$!

echo "$$ $BACKEND $FRONTEND" > "$PIDFILE"

cleanup() {
  say "Closing Folio…"
  pkill -TERM -P $BACKEND 2>/dev/null; pkill -TERM -P $FRONTEND 2>/dev/null
  kill $BACKEND $FRONTEND 2>/dev/null
  wait 2>/dev/null
  rm -f "$PIDFILE"
  exit 0
}
trap cleanup INT TERM HUP

# ---- Wait, then open --------------------------------------------------------
say "Starting…"
for i in {1..90}; do
  curl -s -o /dev/null http://127.0.0.1:8000/api/books && curl -s -o /dev/null http://localhost:3000 && break
  kill -0 $BACKEND 2>/dev/null || fail "Backend stopped. See .logs/backend.log"
  kill -0 $FRONTEND 2>/dev/null || fail "Frontend stopped. See .logs/frontend.log"
  sleep 1
done
open "http://localhost:3000"
say "Running at http://localhost:3000  ·  close this window or press Ctrl+C to stop."
wait
