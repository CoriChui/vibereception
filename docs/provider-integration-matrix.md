# Provider Integration Matrix

Comprehensive overview of all salon booking platforms, their API capabilities, and our integration strategy.

## Current Coverage

| Provider | Status | Integration Type | Capabilities |
|---|---|---|---|
| **Built-in** | Live | Native scheduler | Full CRUD, availability, conflict detection, staff (planned) |
| **Google Calendar** | Live | OAuth + API | Full CRUD, availability via freebusy, webhooks via push notifications |
| **Square Appointments** | Live | OAuth + API | Full CRUD, availability, webhooks, native staff support |
| **Calendly** | Live | OAuth + API | Link generation, webhooks, event types |
| **Apple Calendar** | Live | CalDAV | Full CRUD, availability (computed), no webhooks |
| **Fresha** | Live | Google Calendar bridge | Onboarding captures Fresha booking URL, redirects to Google Calendar OAuth. We get webhooks from Google Calendar when Fresha syncs events. |

## How the Google Calendar Bridge Works

Several platforms without APIs sync their bookings to Google Calendar. We leverage this:

1. Salon owner selects platform (e.g. Fresha) during onboarding
2. We show platform-specific instructions to enable Google Calendar sync
3. Owner pastes their platform's booking link (for AI hand-off)
4. Owner connects their Google Calendar via OAuth
5. **We get Google Calendar webhooks** when the platform syncs booking events
6. We read availability from Google Calendar (freebusy API)
7. We can write bookings to Google Calendar (visible to the salon)
8. For platforms with **two-way sync** (Vagaro, GlossGenius), our bookings flow back into the platform

| Platform | Google Cal Sync Direction | Our Bookings Flow Back? | Webhook Coverage |
|---|---|---|---|
| **Fresha** | One-way (Fresha → Google) | No — salon must add manually | Fresha bookings arrive via Google Calendar push notifications |
| **Vagaro** | Two-way | **Yes** — full round-trip | Vagaro bookings arrive via Google Calendar push notifications |
| **GlossGenius** | Two-way (Google, Outlook, Apple) | **Yes** — full round-trip | GlossGenius bookings arrive via Google Calendar push notifications |

**Onboarding UX per platform** (same code pattern as existing Fresha flow):

| Platform | Tile Label | Inline Instructions | Then |
|---|---|---|---|
| Fresha | "Fresha" | "Open Fresha → Settings → Integrations → Google Calendar → Enable sync" | → Google Calendar OAuth |
| Vagaro | "Vagaro" | "Open Vagaro → Settings → Calendar Sync → Google → Enable two-way sync" | → Google Calendar OAuth |
| GlossGenius | "GlossGenius" | "Open GlossGenius → Settings → My Preferences → Two-Way Calendar Sync → Google" | → Google Calendar OAuth |

## Full Platform Comparison

| | Market Share | Public API | Create Bookings | Availability | Staff/Team | Webhooks (native) | Webhooks (via Google Cal) | Booking Links | Google Cal Sync | Our Strategy |
|---|---|---|---|---|---|---|---|---|---|---|
| **Built-in** | ~25% (no-software) | N/A — we own it | Yes | Yes | Planned | N/A | N/A | Planned | N/A | **Core product. Full control.** |
| **Square** | 10-15% | Yes (full, free) | Yes (`team_member_id` required) | Yes (per-staff filter) | Native (first-class) | Yes | N/A | Yes (via API) | No native sync | **Live. Best external integration.** |
| **Google Calendar** | 5-8% (primary) | Yes (full, free) | Yes | Yes (freebusy, batch 50 cals) | Via secondary calendars | Yes (push notifications) | N/A | N/A | N/A | **Live. Also bridges other platforms.** |
| **Calendly** | <1% in salons | Yes (full) | Yes (Scheduling API) | Via event types | Per-user event types | Yes | N/A | Yes (API generates links) | One-way out | **Live. Link-tier provider.** |
| **Apple Calendar** | <2% | CalDAV standard | Yes | Yes (computed) | Via multiple calendars | No (polling only) | N/A | N/A | No | **Live. CalDAV adapter.** |
| **Fresha** | 15-20% (global #1) | No | No | No | No | No | **Yes** | Yes (Link Builder, per-staff) | One-way out | **Live via Google Calendar bridge.** |
| **Vagaro** | 12-18% (US #1) | Limited ($10/mo, read-only) | No | No | Read employees only | Yes (6 event types) | **Yes** | Yes (per-staff, dashboard) | **Two-way** | **Google Calendar bridge (two-way). Add onboarding tile.** |
| **GlossGenius** | 8-12% | No | No | No | No | No | **Yes** | Yes (single URL, no per-staff) | **Two-way** (all 3 calendars) | **Google Calendar bridge (two-way). Add onboarding tile.** |
| **Mindbody** | 5-8% | Yes (full, self-serve) | Yes | Yes | Yes (full staff API) | Yes (15+ event types) | N/A | Yes (widget URL) | One-way out | **Top priority to build. Full API integration.** |
| **Booksy** | 10-14% | Alpha/partner-only | Likely | Unknown | Yes (resources) | Yes (appointments) | No (no Google Cal sync) | Yes (per-staff, app) | **No** | **Apply for partner API. Link-only + Built-in interim.** |
| **StyleSeat** | 5-8% | No | No | No | No | No | No (inverted sync) | Yes (per-stylist) | Inverted (pulls in only) | **Link-only. Push to Built-in.** |
| **Treatwell** | 5-8% (Europe) | Unknown | Unknown | Unknown | Unknown | Unknown | Unknown | Yes (marketplace page) | Unknown | **Not investigated. European marketplace.** |
| **Phorest** | 2-4% (UK/IE) | Unknown | Unknown | Unknown | Unknown | Unknown | Unknown | Unknown | Unknown | **Not investigated. UK/Ireland focus.** |

## Integration Tiers

### Tier 1: Full API (AI completes booking inside the DM)

| Provider | Status | Staff Support | Notes |
|---|---|---|---|
| Built-in | Live | Planned (this spec) — per-staff conflict detection | We control everything |
| Square Appointments | Live | Native (`team_member_id` required on every booking) | Best external integration; staff managed in Square Dashboard |
| Google Calendar | Live | No native staff — our conflict detection handles it; single calendar allows overlapping events | Also powers bridge tier |
| Calendly | Live | No — single account per salon | Link-tier, scheduling API available |
| Apple Calendar | Live | No — single calendar per salon; allows overlapping events | No webhooks, polling only |
| **Mindbody** | **To build** | Yes — full staff CRUD via API | Self-serve dev portal, free tier, $0.002/call |

### Tier 2: Google Calendar Bridge (AI books via Google Calendar)
Platforms without APIs that sync to Google Calendar. We get webhooks from Google Calendar, read availability, and write bookings. For two-way sync platforms, our bookings flow back into the original platform.

| Provider | Status | Sync Direction | Our Bookings Flow Back? | Staff Support |
|---|---|---|---|---|
| Fresha | Live | One-way out | No | No native staff — our conflict detection handles it |
| **Vagaro** | **Add onboarding tile** | Two-way | **Yes** | No native staff — our conflict detection handles it |
| **GlossGenius** | **Add onboarding tile** | Two-way | **Yes** | No native staff — our conflict detection handles it |

### Tier 3: Link Only (AI shares booking link, client completes externally)
No API and no usable Google Calendar bridge. AI provides conversation intelligence and recommends staff/services, then hands off to the platform's booking page.

| Provider | Link Format | Per-Staff Link? | Per-Service Link? |
|---|---|---|---|
| Booksy | `booksy.com/.../{id}` | Yes (app) | Unknown |
| StyleSeat | `styleseat.com/m/{username}` | Inherently per-stylist | Yes |

### Tier 4: No Integration Path
Recommend migration to Built-in scheduler.

| Provider | Why | Migration Pitch |
|---|---|---|
| StyleSeat | No API, Google Calendar sync is inverted (pulls in only), no bridge | "StyleSeat doesn't allow outbound integrations. Use our Built-in scheduler for Instagram bookings." |
| Booksy (interim) | Partner API gated, no Google Calendar sync | "While we pursue Booksy integration, use Built-in for AI bookings." |

## Recommended Priority

| Priority | Action | Coverage Impact | Effort |
|---|---|---|---|
| 1 | **Staff management** | Enables staff for all existing providers | Medium (~1 week) |
| 2 | **Add Vagaro + GlossGenius onboarding tiles** (Google Calendar bridge, same pattern as Fresha) | +20-30% market with near-zero code | Small (~1-2 days) |
| 3 | **Mindbody integration** (full API) | +5-8% market, full booking CRUD | Medium (~2 weeks) |
| 4 | **Booking link support** (link-only tier for Booksy, StyleSeat) | +15-22% market (AI hand-off only) | Small (~3 days) |
| 5 | **Google Calendar multi-calendar** (per-staff) | Unlocks per-staff for all bridge providers | Medium (~1 week) |
| 6 | **Booksy partner API** (apply + build if approved) | +10-14% market (full integration) | Unknown |

## Coverage Summary

| Tier | Providers | Market Coverage | AI Can Complete Booking? |
|---|---|---|---|
| Full API (live) | Built-in, Square, Google, Calendly, Apple | ~45-55% | Yes |
| Full API (planned) | + Mindbody | +5-8% | Yes |
| Google Calendar bridge (live) | Fresha | +15-20% | Yes (writes to Google Cal; no write-back to Fresha) |
| Google Calendar bridge (to add) | + Vagaro, GlossGenius | +20-30% | Yes (two-way sync — bookings flow back) |
| Link only | Booksy, StyleSeat | +15-22% | No (AI hand-off to external page) |
| **Total addressable** | | **~90-100%** | |

## Key Insights

1. **Google Calendar is our universal adapter.** Five of the top platforms (Fresha, Vagaro, GlossGenius, Mindbody, Calendly) sync to Google Calendar. Our existing Google Calendar integration + webhooks gives us real-time visibility into bookings from all of them.

2. **Two-way sync is the sweet spot.** Vagaro and GlossGenius have two-way Google Calendar sync — bookings we create in Google Calendar flow back into their platform. This gives salon owners a seamless experience without double-entry. Adding these as onboarding tiles is near-zero effort.

3. **Closed platforms are competitors, not partners.** Fresha, GlossGenius, StyleSeat have no APIs. Long-term, the answer is our Built-in scheduler — not waiting for them to open up.

4. **Mindbody is the only high-value native integration left to build.** Full CRUD API, self-serve developer portal, free tier. Every other platform is either already integrated, bridgeable via Google Calendar, or closed.

5. **Booksy is the wildcard.** 10-14% market share, no Google Calendar sync, partner API exists but access is gated. Worth pursuing but can't depend on it.
