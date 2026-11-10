#!/bin/zsh
# Folio: one-step start. Double-click in Finder, or run `zsh start.command`.
# First run installs everything; later runs just start the servers.

cd "$(dirname "$0")" || exit 1
ROOT="$PWD"
LOGS="$ROOT/.logs"
mkdir -p "$LOGS"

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

# ---- Free the ports if an old run is still around ---------------------------
for port in 8000 3000; do
  pids=$(lsof -ti tcp:$port 2>/dev/null)
  [[ -n $pids ]] && kill $pids 2>/dev/null
done

# ---- Backend ----------------------------------------------------------------
cd "$ROOT/backend" || fail "backend folder missing."
if [[ ! -x .venv/bin/python ]]; then
  say "Setting up the backend (first run)…"
  "$PY" -m venv .venv || fail "Couldn't create the Python environment."
fi
REQ_HASH=$(shasum requirements.txt | cut -d' ' -f1)
if [[ ! -f .venv/.req-hash || $(cat .venv/.req-hash) != $REQ_HASH ]]; then
  say "Installing backend packages…"
  .venv/bin/pip install -q --upgrade pip >/dev/null
  .venv/bin/pip install -q -r requirements.txt || fail "Backend install failed."
  echo $REQ_HASH > .venv/.req-hash
fi
.venv/bin/python manage.py migrate --noinput -v 0 || fail "Database setup failed."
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

cleanup() { say "Closing Folio…"; kill $BACKEND $FRONTEND 2>/dev/null; wait 2>/dev/null; exit 0; }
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
