# Staff Management

Staff members as internal profiles assigned to services and bookings across all providers.

## Problem

Salons have individual workers (stylists, barbers, etc.) but the system has no concept of staff. Bookings can't be attributed to a person, the AI can't recommend specific staff, and clients can't discover who will serve them.

## Scope

- Staff CRUD with service assignments
- Staff assignment on bookings (all providers)
- Staff list page in dashboard sidebar
- AI conversation context includes staff data
- **Out of scope:** per-staff availability/scheduling (future BUILT_IN-only enhancement), staff login accounts, external provider sync

## Data Model

### StaffMember

| Field           | Type     | Notes                                |
| --------------- | -------- | ------------------------------------ |
| id              | UUID     | PK                                   |
| salonId         | UUID     | FK -> Salon                          |
| name            | String   | Required                             |
| role            | String?  | e.g. "Senior Stylist"                |
| phone           | String?  |                                      |
| email           | String?  |                                      |
| instagramHandle | String?  | Without @, e.g. "maria_styles"       |
| isActive        | Boolean  | Default true, soft-disable           |
| sortOrder       | Int      | Default 0, controls display ordering |
| createdAt       | DateTime |                                      |
| updatedAt       | DateTime |                                      |

- `@@map("staff_members")` (snake_case DB convention)
- Unique constraint: `@@unique([salonId, name])` to prevent duplicates within a salon

### StaffServiceAssignment

| Field          | Type | Notes              |
| -------------- | ---- | ------------------ |
| id             | UUID | PK                 |
| staffMemberId  | UUID | FK -> StaffMember  |
| salonServiceId | UUID | FK -> SalonService |

- `@@map("staff_service_assignments")`
- `@@unique([staffMemberId, salonServiceId])`
- Cascade delete when StaffMember is deleted

### Booking (modified)

| Field         | Type  | Notes                          |
| ------------- | ----- | ------------------------------ |
| staffMemberId | UUID? | FK -> StaffMember, nullable    |

- Nullable — staff assignment is opt-in
- On StaffMember deletion: set to null (SET NULL)

## API

### New module: `services/api/src/modules/staff/`

All endpoints require authentication. Staff is scoped to the user's salon.

```
GET    /api/salons/:salonId/staff              — List staff members
  Query: ?isActive=true|false (default: all)
  Response: { data: StaffMember[] }

POST   /api/salons/:salonId/staff              — Create staff member
  Body: { name, role?, phone?, email?, instagramHandle? }
  Response: { data: StaffMember }

GET    /api/salons/:salonId/staff/:id          — Get staff member with services
  Response: { data: StaffMember & { services: SalonService[] } }

PATCH  /api/salons/:salonId/staff/:id          — Update staff member
  Body: { name?, role?, phone?, email?, instagramHandle?, isActive?, sortOrder? }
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

## Frontend

### New page: `/dashboard/staff`

**List view:**
- Shows all staff members (active by default, toggle to show inactive)
- Each row: name, role, assigned services (count or tags), phone, email, Instagram handle
- Add button for creating new staff
- Click row to edit
- Drag or arrows for reordering (sortOrder)

**Create/Edit form:**
- Fields: name (required), role, phone, email, Instagram handle
- Service assignments: checkboxes for all active salon services
- Active/inactive toggle (edit mode only)

**Sidebar placement:** Position 7, between Customers and Settings.

### Booking integration

- Booking detail/edit views: staff member dropdown (optional), filtered to staff who handle that service (fall back to all staff if none assigned)
- Bookings list: staff member filter dropdown
- Booking cards/rows: show staff member name when assigned

## AI Conversation Context

Staff data is included in the AI's salon context so it can:

- Recommend staff by name when a client asks about services ("Maria specializes in balayage")
- Share Instagram handles ("Check out her work @maria_styles")
- Mention staff in booking confirmations ("Your appointment is with Maria")
- Answer "who does X?" questions using service assignments

The staff context payload sent to the AI:
```
staffMembers: [
  { name, role, instagramHandle, services: [serviceName, ...] }
]
```

Only active staff members with at least one service assignment are included.

## Validation Rules

- Staff member name is required, max 100 characters
- Role is optional, max 100 characters
- Phone: optional, basic format validation
- Email: optional, email format validation
- Instagram handle: optional, alphanumeric + underscores + dots, max 30 characters
- A salon can have unlimited staff members
- Service assignment: serviceId must belong to the same salon
- Booking staffMemberId: must belong to the same salon as the booking
