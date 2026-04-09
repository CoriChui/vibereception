#!/usr/bin/env bash
#
# simulate-webhooks.sh — Send realistic webhook payloads to local API endpoints.
#
# Usage:
#   ./scripts/simulate-webhooks.sh              # uses default http://localhost:4730
#   API_URL=http://localhost:3000 ./scripts/simulate-webhooks.sh
#
# Prerequisites:
#   - The API server must be running (pnpm --filter @receptionist/api dev)
#   - curl must be available
#
# Note on signatures:
#   These payloads use dummy/skip signatures. The local dev server should
#   either have CALENDLY_WEBHOOK_SIGNING_KEY unset (so verification is
#   skipped) or you should replace the signature values with real HMAC
#   computations for end-to-end testing.
#
# What this tests:
#   1. Calendly invitee.created  — should create a CONFIRMED booking
#   2. Calendly invitee.canceled — should set booking to CANCELLED
#   3. Google Calendar push (exists) — should trigger event sync
#   4. Google Calendar push (sync)   — should return 200 immediately
#   5. Square booking.created    — should upsert a booking
#   6. Square booking.updated    — should update booking times
#   7. Square booking.cancelled  — should set booking to CANCELLED

set -euo pipefail

API_URL="${API_URL:-http://localhost:4730}"
TIMESTAMP=$(date +%s)

echo "=========================================="
echo "Webhook Simulation Suite"
echo "Target: $API_URL"
echo "=========================================="
echo ""

# ── 1. Calendly: invitee.created ────────────────────────────────────

echo "=== 1. Calendly: invitee.created ==="
RESPONSE=$(curl -s -w "\n%{http_code}" -X POST "$API_URL/api/booking/webhooks/calendly" \
  -H "Content-Type: application/json" \
  -H "Calendly-Webhook-Signature: t=${TIMESTAMP},v1=0000000000000000000000000000000000000000000000000000000000000000" \
  -d '{
    "event": "invitee.created",
    "created_at": "2026-04-11T14:55:00.000000Z",
    "payload": {
      "uri": "https://api.calendly.com/scheduled_events/test-event-1/invitees/test-inv-1",
      "name": "Test Customer",
      "email": "test@example.com",
      "status": "active",
      "cancel_url": "https://calendly.com/cancellations/test-event-1",
      "reschedule_url": "https://calendly.com/reschedulings/test-event-1",
      "scheduled_event": {
        "uri": "https://api.calendly.com/scheduled_events/test-event-1",
        "name": "Men haircut",
        "start_time": "2026-04-11T15:00:00.000000Z",
        "end_time": "2026-04-11T16:00:00.000000Z",
        "status": "active",
        "event_memberships": [
          {
            "user": "https://api.calendly.com/users/test-user-001",
            "user_email": "salon@example.com"
          }
        ]
      }
    }
  }')
HTTP_CODE=$(echo "$RESPONSE" | tail -1)
BODY=$(echo "$RESPONSE" | sed '$d')
echo "Status: $HTTP_CODE"
echo "Body: $BODY"
echo ""

# ── 2. Calendly: invitee.canceled ───────────────────────────────────

echo "=== 2. Calendly: invitee.canceled ==="
RESPONSE=$(curl -s -w "\n%{http_code}" -X POST "$API_URL/api/booking/webhooks/calendly" \
  -H "Content-Type: application/json" \
  -H "Calendly-Webhook-Signature: t=${TIMESTAMP},v1=0000000000000000000000000000000000000000000000000000000000000000" \
  -d '{
    "event": "invitee.canceled",
    "created_at": "2026-04-11T15:30:00.000000Z",
    "payload": {
      "uri": "https://api.calendly.com/scheduled_events/test-event-1/invitees/test-inv-1",
      "name": "Test Customer",
      "email": "test@example.com",
      "status": "canceled",
      "cancellation": {
        "reason": "Changed my mind",
        "canceled_by": "invitee"
      },
      "scheduled_event": {
        "uri": "https://api.calendly.com/scheduled_events/test-event-1",
        "name": "Men haircut",
        "start_time": "2026-04-11T15:00:00.000000Z",
        "end_time": "2026-04-11T16:00:00.000000Z",
        "status": "canceled",
        "event_memberships": [
          {
            "user": "https://api.calendly.com/users/test-user-001",
            "user_email": "salon@example.com"
          }
        ]
      }
    }
  }')
HTTP_CODE=$(echo "$RESPONSE" | tail -1)
BODY=$(echo "$RESPONSE" | sed '$d')
echo "Status: $HTTP_CODE"
echo "Body: $BODY"
echo ""

# ── 3. Google Calendar: push notification (exists) ──────────────────

echo "=== 3. Google Calendar: push notification (exists) ==="
RESPONSE=$(curl -s -w "\n%{http_code}" -X POST "$API_URL/api/booking/webhooks/google" \
  -H "Content-Type: application/json" \
  -H "X-Goog-Channel-Id: test-channel-001" \
  -H "X-Goog-Resource-Id: test-resource-001" \
  -H "X-Goog-Resource-State: exists" \
  -H "X-Goog-Message-Number: 1" \
  -d '')
HTTP_CODE=$(echo "$RESPONSE" | tail -1)
BODY=$(echo "$RESPONSE" | sed '$d')
echo "Status: $HTTP_CODE"
echo "Body: $BODY"
echo ""

# ── 4. Google Calendar: push notification (sync handshake) ──────────

echo "=== 4. Google Calendar: push notification (sync) ==="
RESPONSE=$(curl -s -w "\n%{http_code}" -X POST "$API_URL/api/booking/webhooks/google" \
  -H "Content-Type: application/json" \
  -H "X-Goog-Channel-Id: test-channel-001" \
  -H "X-Goog-Resource-Id: test-resource-001" \
  -H "X-Goog-Resource-State: sync" \
  -d '')
HTTP_CODE=$(echo "$RESPONSE" | tail -1)
BODY=$(echo "$RESPONSE" | sed '$d')
echo "Status: $HTTP_CODE"
echo "Body: $BODY"
echo ""

# ── 5. Square: booking.created ──────────────────────────────────────

echo "=== 5. Square: booking.created ==="
RESPONSE=$(curl -s -w "\n%{http_code}" -X POST "$API_URL/api/booking/webhooks/square" \
  -H "Content-Type: application/json" \
  -d '{
    "merchant_id": "test-merchant-001",
    "type": "booking.created",
    "event_id": "sq-evt-001",
    "created_at": "2026-04-11T18:55:00Z",
    "data": {
      "type": "booking",
      "id": "test-booking-001",
      "object": {
        "booking": {
          "id": "test-booking-001",
          "status": "ACCEPTED",
          "start_at": "2026-04-11T19:00:00Z",
          "appointment_segments": [
            {
              "duration_minutes": 60,
              "service_variation_id": "svc-var-001",
              "team_member_id": "team-001"
            }
          ],
          "customer_id": "sq-cust-001",
          "customer_note": "First visit"
        }
      }
    }
  }')
HTTP_CODE=$(echo "$RESPONSE" | tail -1)
BODY=$(echo "$RESPONSE" | sed '$d')
echo "Status: $HTTP_CODE"
echo "Body: $BODY"
echo ""

# ── 6. Square: booking.updated ──────────────────────────────────────

echo "=== 6. Square: booking.updated ==="
RESPONSE=$(curl -s -w "\n%{http_code}" -X POST "$API_URL/api/booking/webhooks/square" \
  -H "Content-Type: application/json" \
  -d '{
    "merchant_id": "test-merchant-001",
    "type": "booking.updated",
    "event_id": "sq-evt-002",
    "created_at": "2026-04-11T19:10:00Z",
    "data": {
      "type": "booking",
      "id": "test-booking-001",
      "object": {
        "booking": {
          "id": "test-booking-001",
          "status": "ACCEPTED",
          "start_at": "2026-04-12T10:00:00Z",
          "appointment_segments": [
            {
              "duration_minutes": 45,
              "service_variation_id": "svc-var-001",
              "team_member_id": "team-001"
            }
          ],
          "customer_id": "sq-cust-001",
          "customer_note": "Rescheduled to morning"
        }
      }
    }
  }')
HTTP_CODE=$(echo "$RESPONSE" | tail -1)
BODY=$(echo "$RESPONSE" | sed '$d')
echo "Status: $HTTP_CODE"
echo "Body: $BODY"
echo ""

# ── 7. Square: booking.cancelled ────────────────────────────────────

echo "=== 7. Square: booking.cancelled ==="
RESPONSE=$(curl -s -w "\n%{http_code}" -X POST "$API_URL/api/booking/webhooks/square" \
  -H "Content-Type: application/json" \
  -d '{
    "merchant_id": "test-merchant-001",
    "type": "booking.cancelled",
    "event_id": "sq-evt-003",
    "created_at": "2026-04-11T20:00:00Z",
    "data": {
      "type": "booking",
      "id": "test-booking-001",
      "object": {
        "booking": {
          "id": "test-booking-001",
          "status": "CANCELLED_BY_CUSTOMER",
          "start_at": "2026-04-12T10:00:00Z",
          "appointment_segments": [
            {
              "duration_minutes": 45,
              "service_variation_id": "svc-var-001"
            }
          ],
          "customer_id": "sq-cust-001"
        }
      }
    }
  }')
HTTP_CODE=$(echo "$RESPONSE" | tail -1)
BODY=$(echo "$RESPONSE" | sed '$d')
echo "Status: $HTTP_CODE"
echo "Body: $BODY"
echo ""

echo "=========================================="
echo "Simulation complete."
echo "=========================================="
