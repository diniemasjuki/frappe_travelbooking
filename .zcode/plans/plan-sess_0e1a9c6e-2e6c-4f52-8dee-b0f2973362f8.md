# Batch Management for Bookings, Room Pairing & Crew Assignment

## Context

The tour operator groups several travel dates into one **batch** — sometimes merged into a single physical departure, sometimes just administered jointly — with one crew/guide team serving the group. Today this exists only as a free-text label `Trip Group Date.group_batch` that the Booking Group page merges by name. There is no batch identity, no lifecycle, no batch number, no crew linkage, and roommate matching is restricted to bookings on the *same* date. The goal: a first-class, numbered **Travel Batch** that all booking features scope to, that recommends room pairings across its members, and that anchors crew assignment.

**Confirmed decisions:** promote batch to a doctype (auto number); reuse the existing isolated `resources_management` Crew module; capacity stays **display-only** (no new booking-time gate); backfill existing `group_batch` values.

**Key architectural fact (drives the design):** every Booking carries `trip_date` (Trip Group Date / TGD) — the new offer-mode stamps it via `Travel Date.legacy_tgd` provenance (`booking_engine.py:384-449`). All existing batch-scoped endpoints (`get_group_dashboard/bookings/travellers/rooming/flights/addons` via `_parse_groups`) key off a *list of TGDs*. So batch membership lives on the **TGD** (universal anchor) and mirrors to **Travel Date** via `legacy_tgd` for new-structure UIs.

---

## 1. Data model

**New DocType `Travel Batch`** — `travel_booking/module_trip_management/doctype/travel_batch/` (alongside Travel Date):
- `naming_series` `BT-.YYYY.-.####` (matches Travel Date style), title `batch_name` (Data, optional human label)
- `status` Select: Planned / Active / Completed / Cancelled
- `batch_mode` Select: Merged Departure / Admin Grouping (informational — pairing semantics derive from shared `cruise_schedule`, not this field)
- `start_date`, `end_date` (Date, maintained from member departures/returns on every membership change)
- `notes` (Small Text); child table **`travel_batch_member`**: `trip_group_date` (Link, reqd) + fetched trip/date/cruise_schedule/occupancy display fields — the authoritative member list (drives aggregate queries; TGD also gets a reverse Link for direct filters)
- Controller: `validate()` — members must be unique, same-trip warning only (no hard block); recompute `start_date/end_date`; auto-status helper `update_batch_status()` called from the existing daily scheduler pattern (Completed when all members Completed/Cancelled)
- Permissions: System Manager, Tour Manager, Tour Operator (read/write), Accounts User (read) — matching `MANAGE_TRIP_ROLES`

**Link fields:**
- `Trip Group Date.batch` — Link Travel Batch (primary anchor; replaces free-text `group_batch`, which stays as dead echo for one release)
- `Travel Date.batch` — Link Travel Batch, kept in sync from member TGDs via `legacy_tgd` lookup (pattern already used at `addon_manager.py:114`)
- `Crew Slot.batch` — Link Travel Batch (alternative anchor to `trip_group_date`; controller validates at least one anchor is set)

**Backfill patch `patches/v69_travel_batch.py`** (+ `patches.txt`): for each distinct non-empty `group_batch` value on TGDs → create one Travel Batch (`batch_name` = old text), build member child rows, stamp both Link fields. Idempotent.

## 2. API layer

**New `travel_booking/api/batch_manager.py`:**
- `get_batches(search, status, view)` — L1 list: batch rows + aggregates by reusing the `_trip_groups` SQL subqueries with `tgd.batch IN members` scope
- `create_batch / update_batch` (rename, status, notes)
- `assign_batch(trip_groups, batch)` — replaces `assign_group_batch` (`manage_trip_booking.py:96`): same per-doc permission gate, stamps `TGD.batch` + member rows + `Travel Date.batch` mirror + recomputed date range. Keep old function as deprecated wrapper
- `get_batch_detail(batch)` — members, aggregates, crew summary, pairing summary
- `get_batch_pairing(batch)` — room pairing recommendations: run `_solo_match_context` (booking_edit.py:1663) over all non-cancelled bookings of member TGDs, group candidates by `(cruise_schedule, room_category, gender)` — cruise — or `(trip, room_category, gender)` — land; greedy-pair suggestions. **Read-only**; application goes through the existing money-safe `apply_roommate_match`

**Widened roommate matching** — `booking_edit.py get_roommate_match_state` (line 1805): change candidate filter `{"trip_date": b.trip_date}` to `["in", peer_tgds]` where peers = member TGDs of `b`'s batch **sharing the same `cruise_schedule`** (cruise — physical sailing constraint) or all members (land). All capacity/SO guards in `apply_roommate_match` unchanged.

**Crew wiring** — `resources_management/api/resources_api.py`: `create_slot` accepts optional `batch`; `get_gantt_data`/`get_calendar_events` return batch label; `check_crew_availability` unchanged (dates from batch range). `get_batch_detail` exposes slots where `batch=X` or `trip_group_date IN members`.

**Flat booking list** — `get_all_bookings` / `_bk_list_conditions` (`manage_trip_booking.py:1069`): optional `batch` filter via `b.trip_date IN (SELECT name FROM tabTrip Group Date WHERE batch=...)` join (no denormalized field on Booking — avoids staleness when dates move between batches).

## 3. UI (Booking Group page family — extend, don't rebuild)

- **L1** (`tm_booking.js build_items`, line 1614): group by `g.batch` instead of text `group_batch`; batch row shows `BT-2026-0001 · batch_name` badge. "Assign Group Batch" dialog → create-or-pick Link (reuse existing dialog at line 2007; swap Data field for Autocomplete over batches + "＋ New batch" prompt). Rename dialog → `update_batch`. Route `booking-group/batch/<BT-...>` unchanged (id becomes the docname)
- **L2 batch detail**: existing 6 tabs keep working (already accept member TGD lists). Add **Crew tab**: slot cards (role badges, allocation status, occupancy `current_crew/max_crew`), Add Crew dialog reusing `resources_api.add_crew_to_slot`, conflict badge from `check_crew_availability`, Gantt link. Add **Pairing card** in Rooms tab: candidate groups + suggested pairs from `get_batch_pairing`, each pair with "Apply Match" → existing `apply_roommate_match` flow
- **Flat Booking list** (`public/js/booking_list.js`): Batch filter select + optional column
- Styling: existing `travel_manager.css` token system, violet batch accent already in use
- **Dates directory** (`tm_dates_directory.js`): batch badge on date rows (nice-to-have, last)

## 4. Implementation order

1. Travel Batch doctype + Link fields on TGD/Travel Date/Crew Slot → `bench migrate`
2. Patch v69 backfill → verify batches created from existing text values
3. `batch_manager.py` + `assign_batch` + `get_trip_groups` batch fields; deprecate old wrapper
4. Roommate-match widening + `get_batch_pairing`
5. Crew Slot/API extension
6. UI: L1 dialog/routing → L2 Crew tab + Pairing card → flat-list filter
7. End-to-end verification

## Accounting impact
None — batch and crew are operational only; no GL entries, no posting documents touched.

## Upgrade risk
Low–medium: additive doctype/fields, one idempotent patch, zero `doc_events` changes; the roommate-match change is a contained candidate-query widening; free-text batches keep working through the migration.

## Verification
1. `bench --site <site> migrate` → patch creates Travel Batches from distinct `group_batch` values; TGD/Travel Date links stamped
2. L1: batches render as merged rows with numbers; assign/rename flows work; legacy deep-links `batch/<oldname>` still resolve (compat lookup by `batch_name`)
3. Batch detail: Overview KPIs, Bookings/Travellers/Rooms/Flights/Addons tabs scoped to all member dates
4. Pairing: create two solo "Open Sharing" bookings on *different* member TGDs sharing one cruise schedule → both appear as candidates in each other's Roommate Match and in the batch Pairing card; apply → reservations share `room_id`, cabin pool occupancy drops by 1, credit preview correct
5. Crew: slot on batch, add crew with roles, conflict flagged when dates overlap another slot; Gantt shows batch label
6. Flat Booking list: batch filter returns exactly member-date bookings; E2E desk booking on a member date appears in batch Bookings tab
7. Run existing app tests (`bench --site <site> run-tests --app travel_booking`) plus targeted `frappe.tests` for the patch and `assign_batch`