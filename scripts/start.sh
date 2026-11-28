#!/usr/bin/env bash
# Railway start command (§3: "api + worker as one Node service"; see railway.json). Runs both
# processes; if either exits, the other is stopped and the service exits, so Railway restarts it.
# Env comes from the Railway service variables (no .env on the server). Run from the repo root.
set -u
cd "$(dirname "$0")/.."

(cd api && exec node --import tsx src/index.ts) &
API=$!
(cd worker && exec node --import tsx src/index.ts) &
WORKER=$!

stop() { kill -TERM "$API" "$WORKER" 2>/dev/null; }
trap stop TERM INT

wait -n
code=$?
stop
wait
exit "$code"
