#!/usr/bin/env bash
# Smoke test a deployed stack: health, readiness, and (with an API key) the main flow end to end without a model key:
# ingest a motor submission by email (with a redelivery), wait for the worker to read it, correct a field, approve it,
# map an insurer's quote form (with an idempotent retry) and check the prefill values.
# Usage: scripts/smoke.sh <base-url> [api-key]
set -euo pipefail
BASE="${1:?usage: smoke.sh <base-url> [api-key]}"
KEY="${2:-}"
fail() { echo "SMOKE FAIL: $*" >&2; exit 1; }
status() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
field() { sed -n "s/.*\"$1\":\([0-9][0-9]*\).*/\1/p" | head -1; }

[ "$(status "$BASE/healthz")" = 200 ] || fail "healthz"
[ "$(status "$BASE/readyz")" = 200 ] || fail "readyz"

if [ -n "$KEY" ]; then
  AUTH=(-H "authorization: Bearer $KEY" -H "content-type: application/json")
  post() { curl -sf -X POST "$BASE$1" "${AUTH[@]}" "${@:3}" -d "$2"; }
  get() { curl -sf "$BASE$1" "${AUTH[@]}"; }
  TAG="$RANDOM$RANDOM"
  TEXT='Insured Name: Smoke Test\nMobile: 98765 43210\nPincode: 411038\nReg No: MH 12 AB 1234\nMake: Maruti Suzuki\nModel: Baleno\nMfg Year: 2021\nIDV: 5.4 lakh\nNCB: 25%\nPolicy Expiry: 15/01/2027'
  MAIL="{\"messageId\":\"<$TAG@smoke>\",\"from\":\"rm@broker.example\",\"subject\":\"Renewal $TAG\",\"text\":\"$TEXT\"}"
  ID=$(post /v1/submissions/email "$MAIL" | field id)
  [ -n "$ID" ] || fail "ingest"
  post /v1/submissions/email "$MAIL" | grep -q '"duplicate":true' || fail "a redelivered email was not deduplicated"
  for _ in $(seq 1 60); do
    get "/v1/submissions/$ID" | grep -q '"status":"review"' && break
    sleep 1
  done
  S=$(get "/v1/submissions/$ID")
  echo "$S" | grep -q '"registrationNumber":"MH12AB1234"' || fail "extraction: $S"
  echo "$S" | grep -q '"idv":"540000"' || fail "IDV not normalised: $S"
  [ "$(status -X POST "$BASE/v1/submissions/$ID/fields" "${AUTH[@]}" -d '{"fields":{"variant":"Zeta"},"by":"smoke"}')" = 204 ] || fail "correct a field"
  [ "$(status -X POST "$BASE/v1/submissions/$ID/approve" "${AUTH[@]}" -d '{"by":"smoke"}')" = 204 ] || fail "approve"
  INS='{"name":"Smoke General '"$TAG"'","line":"motor","mapping":[{"target":"VehicleRegNo","field":"registrationNumber","required":true},{"target":"PrevPolicyEndDate","field":"previousPolicyExpiry","format":"dd/mm/yyyy"},{"target":"Variant","field":"variant","required":true}]}'
  INSURER=$(post /v1/insurers "$INS" -H "idempotency-key: smoke-insurer-$TAG" | field id)
  [ -n "$INSURER" ] || fail "create insurer"
  [ "$(post /v1/insurers "$INS" -H "idempotency-key: smoke-insurer-$TAG" | field id)" = "$INSURER" ] || fail "idempotent retry created a second insurer"
  PRE=$(get "/v1/submissions/$ID/prefill/$INSURER")
  echo "$PRE" | grep -q '"target":"PrevPolicyEndDate","value":"15/01/2027"' || fail "prefill: $PRE"
  echo "$PRE" | grep -q '"missing":\[\]' || fail "prefill reported missing fields: $PRE"
fi
echo "smoke ok: $BASE"
