#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${BASE_URL:-http://127.0.0.1:3080}"
API_KEY="${DEMO_API_KEY:-demo-tenant-key}"

echo "[1/3] Checking /health..."
curl -fsS "${BASE_URL}/health" && echo ""

echo "[2/3] Creating idempotent multi-agent DAG task..."
RESP=$(curl -fsS -X POST "${BASE_URL}/api/v1/tasks" \
  -H "content-type: application/json" \
  -H "x-api-key: ${API_KEY}" \
  -H "idempotency-key: smoke-$(date +%s)" \
  -d '{"input":"Smoke test: review order module architecture"}')
echo "${RESP}"

TASK_ID=$(echo "${RESP}" | node -e "const d = JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.taskId)")
sleep 1

echo "[3/3] Querying task ${TASK_ID} status & Trace Spans..."
curl -fsS "${BASE_URL}/api/v1/tasks/${TASK_ID}" -H "x-api-key: ${API_KEY}" && echo ""
echo "Smoke test passed!"
