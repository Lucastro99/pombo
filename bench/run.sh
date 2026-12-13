#!/usr/bin/env bash
# Ingests events with k6 while no worker runs, then times how long the workers
# take to drain the queue. With CHAOS=1 a random worker is SIGKILLed every few
# seconds during the drain, and the result shows what was lost or duplicated.
#
#   bench/run.sh            one worker
#   WORKERS=4 bench/run.sh  four workers
#   CHAOS=1 WORKERS=4 bench/run.sh
set -euo pipefail
cd "$(dirname "$0")/.."

WORKERS=${WORKERS:-1}
export API_PORT=4600 POSTGRES_PORT=4643

dc() { docker compose -p pombo-bench -f docker-compose.yml -f bench/compose.yml "$@"; }
sql() { dc exec -T postgres psql -U pombo -tAc "$1"; }
trap 'dc down -v >/dev/null 2>&1' EXIT

dc down -v >/dev/null 2>&1
dc up -d --build --wait postgres api receiver

curl -sf -o /dev/null --retry 10 --retry-all-errors --retry-delay 1 localhost:$API_PORT/endpoints \
  -H 'authorization: Bearer dev-key' -H 'content-type: application/json' \
  -d '{"url":"http://receiver:8080/","eventTypes":["order.paid"]}'

dc run --rm -e VUS -e DURATION k6 run /bench/ingest.js
events=$(sql "select count(*) from events")

if [ -n "${CHAOS:-}" ]; then
  # docker kill bypasses the restart policy, so bring the worker back by hand.
  while sleep 3; do
    victim=$(dc ps -q worker | shuf -n1)
    docker kill "$victim" >/dev/null && docker start "$victim" >/dev/null
  done &
  killer=$!
fi

start=$(date +%s.%N)
dc up -d --no-deps --scale worker="$WORKERS" worker
until [ "$(sql "select count(*) from deliveries where status = 'pending'")" = 0 ]; do
  sleep 1
done
elapsed=$(echo "$(date +%s.%N) - $start" | bc)
[ -n "${killer:-}" ] && kill "$killer"

echo
echo "events ingested:     $events"
echo "deliveries by status: $(sql "select string_agg(status || '=' || n, ' ') from (select status, count(*) n from deliveries group by 1) s")"
echo "receiver saw:        $(dc exec -T receiver node -e 'fetch("http://localhost:8080/stats").then(r=>r.text()).then(console.log)')"
echo "drain:               ${elapsed}s with $WORKERS worker(s), $(echo "$events / $elapsed" | bc) deliveries/s"
