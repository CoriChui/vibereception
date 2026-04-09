#!/usr/bin/env bash
# fake-dm.sh — simulate an Instagram DM hitting /api/instagram/webhook.
#
# Meta does not deliver `messages` webhooks to apps in Development mode
# (requires Live mode + Advanced Access on instagram_business_manage_messages,
# which requires full App Review). This script bypasses Meta entirely by
# POSTing a byte-identical payload to our own webhook endpoint.
#
# The full downstream pipeline runs as in production:
#   - webhook handler parses the payload
#   - conversation row is created (or existing thread found)
#   - user message stored
#   - Anthropic Claude generates a real AI reply with salon context
#   - assistant message stored
#   - booking tools dispatch through BookingService (real booking rows
#     may be created if the AI decides to call book_appointment)
#
# The only mocked step is the outbound `sendMessage` call at the end —
# it will fail for fake senders because there's no real IG thread. Everything
# else works identically to a real Meta-delivered webhook.
#
# USAGE
#   ./scripts/fake-dm.sh "I want to book a haircut tomorrow at 3pm"
#   ./scripts/fake-dm.sh --sender alice "do you have Sunday slots?"
#   API_URL=https://staging.example.com ./scripts/fake-dm.sh "hello"
#
# FLAGS
#   --sender <id>   override the fake sender id (default: test_sender_<timestamp>)
#   --help          show this help
#
# ENVIRONMENT
#   API_URL         base URL of the API (default: http://localhost:4730)
#   DB_CONTAINER    Postgres docker container name (default: receptionist-postgres-1)
#
# REQUIREMENTS
#   - docker must be running with the postgres container up
#   - the target salon must have an instagram_connections row (i.e. the
#     user has connected Instagram via onboarding)
#   - the API server must be running and reachable at API_URL

set -euo pipefail

API_URL="${API_URL:-http://localhost:4730}"
DB_CONTAINER="${DB_CONTAINER:-receptionist-postgres-1}"
SENDER_ID=""

# ── Arg parsing ───────────────────────────────────────────────────────
while [ $# -gt 0 ]; do
  case "$1" in
    --help|-h)
      sed -n '2,35p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    --sender)
      SENDER_ID="$2"
      shift 2
      ;;
    *)
      break
      ;;
  esac
done

MESSAGE="${*:-Hi, I would like to book a haircut}"
: "${SENDER_ID:=test_sender_$(date +%s)}"

# ── Look up the IG account id from the DB ────────────────────────────
# We use the first instagram_connections row. If multiple salons ever
# exist in dev, set the target via SALON_ID env var instead.
IG_ID=$(docker exec "$DB_CONTAINER" psql -U receptionist -d receptionist_db -tAc \
  "SELECT instagram_account_id FROM instagram_connections ${SALON_ID:+WHERE salon_id = '$SALON_ID'} LIMIT 1" \
  2>/dev/null || true)

if [ -z "$IG_ID" ]; then
  echo "✗ No instagram_connections row found in the DB." >&2
  echo "  Connect an Instagram account via the onboarding flow first, or check:" >&2
  echo "    docker exec $DB_CONTAINER psql -U receptionist -d receptionist_db -c 'SELECT * FROM instagram_connections;'" >&2
  exit 1
fi

NOW=$(date +%s)
MID="fake_mid_${NOW}$(printf '%04d' $RANDOM)"

# ── Build the Meta-shaped payload ────────────────────────────────────
# Matches the schema Meta actually POSTs. See:
# https://developers.facebook.com/docs/instagram-platform/webhooks/#messages
PAYLOAD=$(cat <<JSON
{
  "object": "instagram",
  "entry": [
    {
      "id": "$IG_ID",
      "time": $NOW,
      "messaging": [
        {
          "sender": { "id": "$SENDER_ID" },
          "recipient": { "id": "$IG_ID" },
          "timestamp": $NOW,
          "message": {
            "mid": "$MID",
            "text": "$MESSAGE"
          }
        }
      ]
    }
  ]
}
JSON
)

echo "→ POST $API_URL/api/instagram/webhook"
echo "  recipient (salon IG): $IG_ID"
echo "  sender (fake):        $SENDER_ID"
echo "  message:              $MESSAGE"
echo

HTTP_CODE=$(curl -s -o /tmp/fake-dm-resp.txt -w "%{http_code}" \
  -X POST "$API_URL/api/instagram/webhook" \
  -H "Content-Type: application/json" \
  -d "$PAYLOAD")

echo "HTTP $HTTP_CODE"
if [ -s /tmp/fake-dm-resp.txt ]; then
  echo -n "Body: "
  cat /tmp/fake-dm-resp.txt
  echo
fi

if [ "$HTTP_CODE" = "200" ]; then
  echo
  echo "✓ Webhook accepted. The handler runs async — check the DB in ~3 seconds:"
  echo "  docker exec $DB_CONTAINER psql -U receptionist -d receptionist_db -c \\"
  echo "    \"SELECT role, left(content, 100) FROM messages ORDER BY created_at DESC LIMIT 4;\""
  echo
  echo "Or view the conversation in the dashboard at:"
  echo "  ${API_URL%/api}/dashboard/conversations"
fi
