# Booking History Tab

**Date:** 2026-04-10
**Status:** Draft

## Problem

The History tab loads all bookings in one unfiltered, unpaginated list. No search, no filtering, no way to find a specific booking or export data.

## Solution

### Backend: `GET /api/booking/history`

New endpoint for paginated, filterable booking history.

**Query params:**

| Param | Type | Default | Description |
|-------|------|---------|-------------|
| `status` | comma-separated | all | Filter by status(es): CONFIRMED, COMPLETED, CANCELLED, NO_SHOW, PENDING |
| `search` | string | none | ILIKE match on customer name + service name |
| `provider` | string | all | Filter by provider: BUILT_IN, CALENDLY, GOOGLE_CALENDAR, SQUARE, APPLE_CALENDAR |
| `from` | ISO date | 1 year ago | Start of date range |
| `to` | ISO date | now + 90 days | End of date range |
| `sort` | asc/desc | desc | Sort by start_time |
| `limit` | number | 20 | Page size |
| `cursor` | UUID | none | Last booking ID from previous page |
| `sandbox` | boolean | false | Include sandbox bookings |

**Response:**

```json
{
  "data": {
    "bookings": [BookingRecord],
    "total": 47,
    "nextCursor": "uuid" | null
  }
}
```

**Cursor pagination:** Uses `(start_time, id)` composite cursor for stable ordering. When `sort=desc`, the next page starts at bookings older than the cursor. When `sort=asc`, newer than the cursor.

### Backend: `GET /api/booking/history/export`

Same filter params as history (no limit/cursor). Returns `text/csv` with headers:

```
Service,Customer,Date,Time,Duration,Status,Provider,Notes
```

Content-Disposition header triggers browser download.

### Frontend: History tab UI

**Layout** (top to bottom):

1. **Search bar** — Editorial input, placeholder "Search by customer or service...", debounced 300ms
2. **Filter bar** — Horizontal scroll on mobile, wraps on desktop:
   - Status pills (multi-toggle): All · Confirmed · Completed · Cancelled · No-show
   - Date presets (single-select): 7d · 30d · 90d · All
   - Sort toggle: Newest / Oldest
   - Export link: "Export CSV" — small uppercase text link, right-aligned
3. **Provider filter** — Only shown if the salon has bookings from multiple providers. Horizontal pills.
4. **Results count** — "47 bookings" or "3 results for 'jane'"
5. **Booking list** — `HistoryRows` component with existing row design
6. **Load more** — Button at bottom when `nextCursor !== null`, shows "Load more (27 remaining)"
7. **Sandbox toggle** — Small "Show playground bookings" toggle at the very bottom, off by default. When on, sandbox bookings appear in a separate section below production bookings.

**State management:** All filters stored in URL search params so the page is shareable/bookmarkable. TanStack Query with `keepPreviousData` for smooth pagination.

**Mobile considerations:**
- Filter pills scroll horizontally (overflow-x-auto)
- Search bar full width
- Load more button full width
- No table layout — same list/card pattern as current

## Files affected

| File | Change |
|------|--------|
| `services/api/src/modules/booking/booking.controller.ts` | Add `GET /history` and `GET /history/export` endpoints |
| `services/api/src/modules/booking/booking.service.ts` | Add `getHistory` and `exportHistory` methods |
| `apps/web/src/lib/api-client.ts` | Add `bookingApi.getHistory()` and `bookingApi.exportHistory()` |
| `apps/web/src/pages/dashboard/bookings.tsx` | Replace `HistoryList` with full filterable/paginated version |

## Out of scope

- Advanced analytics/reporting (separate feature)
- Bulk actions (bulk cancel, bulk export selected)
- Inline editing from the list
