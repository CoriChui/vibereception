# Staff Management

Staff members as internal profiles assigned to services and bookings across all providers.

## Problem

Salons have individual workers (stylists, barbers, etc.) but the system has no concept of staff. Bookings can't be attributed to a person, the AI can't recommend specific staff, and clients can't discover who will serve them. Conflict detection is salon-wide, meaning a 3-stylist salon can only have one appointment per time slot.

## Scope

- Staff CRUD with service assignments
- Staff assignment on bookings (all providers, including AI-created)
- Per-staff conflict detection (replaces salon-wide)
- Staff list page in dashboard sidebar
- AI conversation context includes staff data; AI can assign staff to bookings
- **Out of scope:** per-staff availability/scheduling (individual working hours, days off), staff login accounts, external provider sync, commissions/payroll

## Data Model

### StaffMember

| Field           | Type     | Notes                                |
| --------------- | -------- | ------------------------------------ |
| id              | UUID     | PK                                   |
| salonId         | UUID     | FK -> Salon                          |
| name            | String   | Required, max 100 chars              |
| role            | String?  | e.g. "Senior Stylist", max 100 chars |
| instagramHandle | String?  | Without @, e.g. "maria_styles"       |
| isActive        | Boolean  | Default true, soft-disable           |
| createdAt       | DateTime |                                      |
| updatedAt       | DateTime |                                      |

- `@@map("staff_members")` (snake_case DB convention)
- Deduplicate names: normalize via `lower(trim(name))` — use a Postgres expression index or normalize before insert to prevent "Maria" vs "maria" vs "Maria " duplicates
- Index: `@@index([salonId])` for listing queries

### StaffServiceAssignment

| Field          | Type | Notes              |
| -------------- | ---- | ------------------ |
| id             | UUID | PK                 |
| staffMemberId  | UUID | FK -> StaffMember  |
| salonServiceId | UUID | FK -> SalonService |

- `@@map("staff_service_assignments")`
- `@@unique([staffMemberId, salonServiceId])`
- Cascade delete when StaffMember row is hard-deleted
- Soft-delete (isActive=false) preserves assignments so reactivation is seamless

### Booking (modified)

| Field           | Type    | Notes                                    |
| --------------- | ------- | ---------------------------------------- |
| staffMemberId   | UUID?   | FK -> StaffMember, nullable              |
| staffMemberName | String? | Snapshot of name at booking time         |

- Nullable — staff assignment is opt-in
- On StaffMember hard-delete: set FK to null (SET NULL). `staffMemberName` snapshot preserves attribution.
- `staffMemberName` is set when staff is assigned, like `serviceName` pattern already in use
- Index: `@@index([salonId, staffMemberId])` for filtered booking queries

## Conflict Detection

**Replace salon-wide with per-staff conflict detection.**

Current behavior: no two bookings can overlap in the same salon, period. This prevents parallel appointments even with multiple staff.

New behavior:
- If a booking has a `staffMemberId`: conflict check scopes to that staff member (same staff + overlapping time = conflict)
- If a booking has no `staffMemberId`: conflict check remains salon-wide (backward compatible)
- This applies to both create and reschedule operations
- The existing `double_booking_guard` partial unique index needs updating to include `staffMemberId`

This unlocks the core multi-staff scenario: Maria and Anna can both have 2pm appointments.

## API

### New module: `services/api/src/modules/staff/`

All endpoints require authentication. Staff is scoped to the user's salon.

```
GET    /api/salons/:salonId/staff              — List staff members
  Query: ?isActive=true|false (default: all)
  Response: { data: StaffMember[] }

POST   /api/salons/:salonId/staff              — Create staff member
  Body: { name, role?, instagramHandle? }
  Response: { data: StaffMember }

GET    /api/salons/:salonId/staff/:id          — Get staff member with services
  Response: { data: StaffMember & { services: SalonService[] } }

PATCH  /api/salons/:salonId/staff/:id          — Update staff member
  Body: { name?, role?, instagramHandle?, isActive? }
  Response: { data: StaffMember }

DELETE /api/salons/:salonId/staff/:id          — Soft-delete (sets isActive: false)
  Response: { data: StaffMember }

PUT    /api/salons/:salonId/staff/:id/services — Replace service assignments
  Body: { serviceIds: string[] }
  Response: { data: StaffMember & { services: SalonService[] } }
```

### Booking endpoint changes

- `POST /api/bookings` — accept optional `staffMemberId` in body
- `PATCH /api/bookings/:id` — accept optional `staffMemberId` in body
- `GET /api/bookings` — support `?staffMemberId=` query filter
- Booking response DTOs include `staffMember: { id, name }` when assigned
- All booking queries that return lists/details add `staffMember` to Prisma includes

### CreateBookingParams changes

Add `staffMemberId?: string` to `CreateBookingParams` in `types.ts`. This flows through to all providers so the AI and manual booking creation can assign staff.

## Frontend

### New page: `/dashboard/staff`

**List view:**
- Shows all staff members (active by default, toggle to show inactive)
- Each row: name, role, assigned services (tags), Instagram handle
- Add button for creating new staff
- Click row to edit
- Ordered alphabetically by name

**Create/Edit form:**
- Fields: name (required), role, Instagram handle
- Service assignments: checkboxes for all active salon services
- Active/inactive toggle (edit mode only)

**Sidebar placement:** Position 7, between Customers and Settings.

### Booking integration

- Booking detail/edit views: staff member dropdown (optional), filtered to staff who handle that service (fall back to all active staff if no service assignments exist yet)
- Bookings list: staff member filter dropdown
- Booking cards/rows: show staff member name when assigned

## AI Conversation Context

Staff data is included in the AI's salon context so it can:

- Recommend staff by name when a client asks about services ("Maria specializes in balayage")
- Share Instagram handles ("Check out her work @maria_styles")
- Mention staff in booking confirmations ("Your appointment is with Maria")
- Answer "who does X?" questions using service assignments
- **Actually assign staff to bookings** via `staffMemberId` in the `book_appointment` tool

The staff context payload sent to the AI:
```
staffMembers: [
  { id, name, role, instagramHandle, services: [serviceName, ...] }
]
```

Only active staff members with at least one service assignment are included.

### AI behavior rules

- Client requests a specific staff member → AI assigns them if they handle that service
- Client requests staff who doesn't do that service → AI explains and suggests alternatives
- Client doesn't request anyone → AI does not assign staff (leaves null, salon owner assigns later)
- No staff exist for the salon → AI behaves as before, no staff mentioned

## Validation Rules

- Staff member name: required, max 100 characters, trimmed
- Role: optional, max 100 characters
- Instagram handle: optional, alphanumeric + underscores + dots, max 30 characters
- Service assignment: serviceId must belong to the same salon
- Booking staffMemberId: must belong to the same salon as the booking, must be active
- Name uniqueness: case-insensitive within a salon
