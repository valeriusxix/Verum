#!/usr/bin/env bash
# Railway start command (see railway.json). Env comes from the Railway service variables (no .env on
# the server). Run from the repo root.
#
# VERUM_SERVICE picks what this service runs:
#   all     (default) api + worker in one service; if either exits, the other is stopped and the
#           service exits, so Railway restarts it.
#   api     only the public API
#   worker  only the indexer + attester (use railway.worker.json: it has no HTTP health check)
# Two services are safer: the internet-facing API then never shares a machine with ATTESTER_PK.
#
# API_DATABASE_URL (optional): a database login for the API alone; see scripts/api-role.sql.
set -u
cd "$(dirname "$0")/.."

# The API never gets the attester key, in any mode.
run_api() {
  cd api && exec env -u ATTESTER_PK -u API_DATABASE_URL DATABASE_URL="${API_DATABASE_URL:-${DATABASE_URL:-}}" node --import tsx src/index.ts
}
run_worker() { cd worker && exec node --import tsx src/index.ts; }

case "${VERUM_SERVICE:-all}" in
  api) run_api ;;
  worker) run_worker ;;
  all) ;;
  *) echo "VERUM_SERVICE must be all, api or worker (got \"$VERUM_SERVICE\")" >&2; exit 1 ;;
esac

(run_api) &
API=$!
(run_worker) &
WORKER=$!

stop() { kill -TERM "$API" "$WORKER" 2>/dev/null; }
trap stop TERM INT

wait -n
code=$?
stop
wait
exit "$code"
