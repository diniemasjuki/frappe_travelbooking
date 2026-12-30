import frappe
from frappe import _
from frappe.utils import getdate, nowdate
import json
from datetime import datetime, timedelta
from dateutil.parser import parse
from dateutil.relativedelta import relativedelta


@frappe.whitelist()
def get_gantt_data(filters: str | None = None) -> list:
    """
    Get data for Gantt chart view.
    Returns list of slots with crew assignments formatted for Gantt.

    Args:
        filters: dict with optional filters:
            - start_date: str (YYYY-MM-DD)
            - end_date: str (YYYY-MM-DD)
            - crew: str (crew name)
            - status: str (Planned/Confirmed/Cancelled/Completed)
            - travel_date: str

    Returns:
        list of dict with Gantt task data
    """
    try:
        filters = json.loads(filters) if isinstance(filters, str) else (filters or {})

        # Build base filters
        base_filters = {}

        if filters.get("start_date"):
            base_filters["start_date"] = [">=", filters["start_date"]]
        if filters.get("end_date"):
            base_filters["end_date"] = ["<=", filters["end_date"]]
        if filters.get("status"):
            base_filters["status"] = filters["status"]
        if filters.get("travel_date"):
            base_filters["travel_date"] = filters["travel_date"]
        if filters.get("batch"):
            base_filters["batch"] = filters["batch"]

        # Fetch slots
        slots = frappe.get_all(
            "Crew Slot",
            filters=base_filters,
            fields=[
                "name",
                "start_date",
                "end_date",
                "status",
                "max_crew",
                "current_crew",
                "trip_name",
                "travel_date",
                "batch",
            ],
            order_by="start_date asc",
        )

        # Batch labels (no. + nama) untuk paparan — satu query, elak N+1.
        batch_names = {}
        batch_refs = {s.batch for s in slots if s.batch}
        if batch_refs:
            for b in frappe.get_all(
                    "Travel Batch",
                    filters={"name": ["in", list(batch_refs)]},
                    fields=["name", "batch_name"]):
                batch_names[b.name] = (
                    f"{b.name} · {b.batch_name}" if b.batch_name else b.name)

        gantt_data = []
        for slot in slots:
            # Get crew allocations for this slot
            allocations = frappe.get_all(
                "Crew Allocation",
                filters={"parent": slot.name, "parenttype": "Crew Slot"},
                fields=["crew", "crew_name", "role_in_slot", "allocation_status"],
            )

            crew_list = ", ".join([
                a.crew_name or a.crew
                for a in allocations
                if a.allocation_status != "Replaced"
            ])

            # Format for Gantt chart
            batch_label = batch_names.get(slot.batch or "", "")
            gantt_task = {
                "id": slot.name,
                "name": f"{slot.name}: {batch_label or slot.trip_name or 'Unlinked Slot'}",
                "start": str(slot.start_date),
                "end": str(slot.end_date),
                "progress": 100 if slot.status == "Completed" else (50 if slot.status == "Confirmed" else 0),
                "status": slot.status,
                "trip_name": slot.trip_name,
                "travel_date": slot.travel_date,
                "batch": slot.batch or "",
                "batch_label": batch_label,
                "max_crew": slot.max_crew or 1,
                "current_crew": slot.current_crew or 0,
                "crew_assigned": crew_list,
                "dependencies": "",
                "custom_class": f"gantt-{(slot.status or 'planned').lower()}",
            }

            gantt_data.append(gantt_task)

        return gantt_data

    except Exception as e:
        frappe.throw(f"Error fetching Gantt data: {str(e)}")


@frappe.whitelist()
def get_calendar_events(start: str, end: str, filters: str | None = None) -> list:
    """
    Get events for calendar view.
    Used by Frappe's calendar configuration.

    Args:
        start: start date string
        end: end date string
        filters: optional dict of additional filters

    Returns:
        list of event dicts for FullCalendar
    """
    try:
        filters = json.loads(filters) if isinstance(filters, str) else (filters or {})

        # Build filters — overlap logic: slot starts before/on end AND ends after/on start
        event_filters = {
            "start_date": ["<=", end],
            "end_date": [">=", start],
        }

        if filters.get("status"):
            event_filters["status"] = filters["status"]
        if filters.get("batch"):
            event_filters["batch"] = filters["batch"]
        if filters.get("crew"):
            # Filter by crew via child table
            crew_slots = frappe.get_all(
                "Crew Allocation",
                filters={"crew": filters["crew"], "parenttype": "Crew Slot"},
                fields=["parent"],
                distinct=True,
            )
            slot_names = [s.parent for s in crew_slots]
            if slot_names:
                event_filters["name"] = ["in", slot_names]
            else:
                # No slots found for this crew, return empty
                return []

        # Fetch slots
        slots = frappe.get_all(
            "Crew Slot",
            filters=event_filters,
            fields=[
                "name",
                "start_date",
                "end_date",
                "status",
                "trip_name",
                "batch",
                "max_crew",
                "current_crew",
            ],
            order_by="start_date asc",
        )

        # Format for FullCalendar
        events = []
        for slot in slots:
            event = {
                "id": slot.name,
                "title": f"{slot.name}: {slot.trip_name or 'Slot'} ({slot.current_crew or 0}/{slot.max_crew or 1} crew)",
                "start": str(slot.start_date),
                "end": str(slot.end_date),  # FullCalendar uses exclusive end
                "allDay": True,
                "className": f"event-status-{(slot.status or 'planned').lower()}",
                "extendedProps": {
                    "status": slot.status,
                    "trip_name": slot.trip_name,
                    "batch": slot.batch or "",
                    "max_crew": slot.max_crew,
                    "current_crew": slot.current_crew,
                },
            }
            events.append(event)

        return events

    except Exception as e:
        frappe.log_error(f"Error fetching calendar events: {str(e)}", "Resources Management API")
        return []


@frappe.whitelist()
def get_slot_detail(slot_name: str) -> dict:
    """
    Get detailed information about a specific slot including all allocations.

    Args:
        slot_name: name of the Crew Slot document

    Returns:
        dict with slot details and crew list
    """
    try:
        if not frappe.has_permission("Crew Slot", doc=slot_name):
            frappe.throw(_("Not permitted"), frappe.PermissionError)

        slot = frappe.get_doc("Crew Slot", slot_name)

        # Get allocations with crew details
        allocations = []
        for alloc in slot.crew_allocations:
            if alloc.allocation_status == "Replaced":
                continue

            crew_info = None
            if alloc.crew:
                try:
                    crew_doc = frappe.get_doc("Crew", alloc.crew)
                    crew_info = {
                        "name": crew_doc.name,
                        "crew_name": crew_doc.crew_name,
                        "email": crew_doc.email,
                        "phone": crew_doc.phone,
                        "role_position": crew_doc.role_position,
                        "grade": crew_doc.grade,
                        "status": crew_doc.status,
                        "photo": crew_doc.photo,
                    }
                except Exception:
                    crew_info = {"name": alloc.crew, "crew_name": alloc.crew_name}

            allocations.append({
                "allocation_name": alloc.name,
                "crew": alloc.crew,
                "crew_name": alloc.crew_name,
                "role_in_slot": alloc.role_in_slot,
                "allocation_status": alloc.allocation_status,
                "remarks": alloc.remarks,
                "crew_info": crew_info,
            })

        return {
            "slot": {
                "name": slot.name,
                "start_date": str(slot.start_date),
                "end_date": str(slot.end_date),
                "status": slot.status,
                "max_crew": slot.max_crew or 1,
                "current_crew": slot.current_crew or 0,
                "travel_date": slot.travel_date,
                "trip_name": slot.trip_name,
                "notes": slot.notes,
            },
            "allocations": allocations,
        }

    except frappe.PermissionError:
        raise
    except Exception as e:
        frappe.throw(f"Error fetching slot detail: {str(e)}")


@frappe.whitelist()
def check_crew_availability(
    crew_id: str,
    start_date: str,
    end_date: str,
    exclude_slot: str | None = None,
) -> dict:
    """
    Public API endpoint to check crew availability.
    Wraps the utility function from crew_slot.py

    Args:
        crew_id: Crew document name
        start_date: Start date (YYYY-MM-DD)
        end_date: End date (YYYY-MM-DD)
        exclude_slot: Optional slot name to exclude

    Returns:
        dict with availability status and conflicts
    """
    try:
        from travel_booking.resources_management.doctype.crew_slot.crew_slot import (
            check_crew_availability as _check_availability,
        )

        return _check_availability(crew_id, start_date, end_date, exclude_slot)

    except Exception as e:
        frappe.throw(f"Error checking crew availability: {str(e)}")


@frappe.whitelist()
def get_resources_summary() -> dict:
    """
    Get summary statistics for Resources Management dashboard.

    Returns:
        dict with KPIs and summary data
    """
    try:
        today = getdate()  # site-TZ (P2/W2 — bukan server clock)

        # Total counts
        total_crew = frappe.db.count("Crew", filters={"status": "Active"})
        total_slots = frappe.db.count("Crew Slot")
        active_slots = frappe.db.count(
            "Crew Slot",
            filters={
                "status": ["in", ["Planned", "Confirmed"]],
                "start_date": ["<=", today],
                "end_date": [">=", today],
            },
        )

        # Status breakdown
        status_breakdown = frappe.db.sql(
            """
            SELECT status, COUNT(*) as count
            FROM `tabCrew Slot`
            GROUP BY status
            """,
            as_dict=True,
        )

        # Upcoming slots (next 30 days)
        next_month = today + timedelta(days=30)
        upcoming_slots = frappe.get_all(
            "Crew Slot",
            filters={
                "status": ["in", ["Planned", "Confirmed"]],
                "start_date": [">=", today],
                "start_date": ["<=", next_month],
            },
            fields=["name", "start_date", "end_date", "trip_name", "current_crew", "max_crew", "status"],
            limit=10,
            order_by="start_date asc",
        )

        # Crew utilization (crew with active assignments)
        utilized_crew = frappe.db.sql(
            """
            SELECT DISTINCT ca.crew
            FROM `tabCrew Allocation` ca
            JOIN `tabCrew Slot` cs ON ca.parent = cs.name
            WHERE cs.status IN ('Planned', 'Confirmed')
            AND cs.start_date <= %s
            AND cs.end_date >= %s
            AND ca.allocation_status != 'Replaced'
            """,
            (today, today),
            as_dict=True,
        )

        return {
            "kpi": {
                "total_active_crew": total_crew,
                "total_slots": total_slots,
                "active_slots_now": active_slots,
                "crew_utilized_today": len(utilized_crew),
                "utilization_percent": round(
                    (len(utilized_crew) / total_crew * 100) if total_crew > 0 else 0, 1
                ),
            },
            "status_breakdown": status_breakdown,
            "upcoming_slots": upcoming_slots,
        }

    except Exception as e:
        frappe.throw(f"Error fetching resources summary: {str(e)}")


@frappe.whitelist()
def get_crew_schedule(crew_id: str, months_ahead: int = 3) -> list:
    """
    Get schedule for a specific crew member.

    Args:
        crew_id: Crew document name
        months_ahead: Number of months ahead to fetch

    Returns:
        list of assigned slots
    """
    try:
        future_date = frappe.utils.now_datetime() + relativedelta(months=months_ahead)  # site-TZ (P2/W2)

        # Find all slots where this crew is assigned
        allocations = frappe.get_all(
            "Crew Allocation",
            filters={
                "crew": crew_id,
                "parenttype": "Crew Slot",
                "allocation_status": ["!=", "Replaced"],
            },
            fields=["parent", "role_in_slot", "allocation_status"],
        )

        # PERF (P2/W3): fetch SEMUA slot dalam SATU query (dulu get_doc
        # per allocation — N+1 untuk crew dengan banyak slot).
        slot_names = list({a.parent for a in allocations})
        slots_map = {}
        if slot_names:
            for s in frappe.get_all(
                "Crew Slot",
                filters={"name": ["in", slot_names]},
                fields=["name", "start_date", "end_date", "status", "trip_name"],
            ):
                slots_map[s.name] = s

        schedule = []
        seen_slots = set()

        for alloc in allocations:
            if alloc.parent in seen_slots:
                continue
            seen_slots.add(alloc.parent)

            slot = slots_map.get(alloc.parent)
            if not slot:
                continue

            # Only include future or active slots
            if slot.end_date and getdate(slot.end_date) >= getdate(nowdate()):
                schedule.append({
                    "slot_name": slot.name,
                    "start_date": str(slot.start_date),
                    "end_date": str(slot.end_date),
                    "status": slot.status,
                    "trip_name": slot.trip_name,
                    "role_in_slot": alloc.role_in_slot,
                    "allocation_status": alloc.allocation_status,
                })

        # Sort by start date
        schedule.sort(key=lambda x: x["start_date"])

        return schedule

    except Exception as e:
        frappe.throw(f"Error fetching crew schedule: {str(e)}")


@frappe.whitelist()
def get_gantt_data_by_crew(filters: str | None = None) -> list:
    """Get Gantt data grouped by crew member.

    Each crew member is a row; their assigned slots appear as bars.
    A slot appears once per crew member assigned to it.

    Returns:
        list of crew dicts, each with ``slots`` list
    """
    try:
        filters = json.loads(filters) if isinstance(filters, str) else (filters or {})

        crew_filters = {"status": ["in", ["Active", "On Leave"]]}
        if filters.get("crew"):
            crew_filters["name"] = filters["crew"]

        crew_members = frappe.get_all(
            "Crew",
            filters=crew_filters,
            fields=["name", "crew_name", "grade", "role_position", "department", "status"],
            order_by="grade desc, crew_name asc",
        )

        # PERF (P2/W3): batch SEMUA allocation (semua crew) + SEMUA slot
        # dalam 2 query — dulu per-crew allocation query + per-allocation
        # get_doc (N+1 besar untuk ~30 crew × ~10 allocation).
        crew_names = [c.name for c in crew_members]
        all_allocations = frappe.get_all(
            "Crew Allocation",
            filters={
                "crew": ["in", crew_names],
                "parenttype": "Crew Slot",
                "allocation_status": ["!=", "Replaced"],
            },
            fields=["parent", "crew", "role_in_slot", "allocation_status"],
        ) if crew_names else []

        slot_names = list({a.parent for a in all_allocations})
        slots_map = {}
        if slot_names:
            for s in frappe.get_all(
                "Crew Slot",
                filters={"name": ["in", slot_names]},
                fields=["name", "start_date", "end_date", "status",
                        "trip_name", "max_crew", "current_crew", "notes"],
            ):
                slots_map[s.name] = s

        allocs_by_crew = {}
        for a in all_allocations:
            allocs_by_crew.setdefault(a.crew, []).append(a)

        status_filter = filters.get("status")

        result = []
        for crew in crew_members:
            slots = []
            for alloc in allocs_by_crew.get(crew.name, []):
                slot = slots_map.get(alloc.parent)
                if not slot:
                    continue
                if status_filter and slot.status != status_filter:
                    continue
                slots.append({
                    "slot_name": slot.name,
                    "start": str(slot.start_date),
                    "end": str(slot.end_date),
                    "status": slot.status,
                    "role_in_slot": alloc.role_in_slot,
                    "allocation_status": alloc.allocation_status,
                    "trip_name": slot.trip_name,
                    "max_crew": slot.max_crew or 1,
                    "current_crew": slot.current_crew or 0,
                    "notes": slot.notes or "",
                })

            result.append({
                "crew_id": crew.name,
                "crew_name": crew.crew_name,
                "grade": crew.grade or "",
                "role_position": crew.role_position or "",
                "department": crew.department or "",
                "status": crew.status,
                "slots": slots,
            })

        return result

    except Exception as e:
        frappe.throw(f"Error fetching crew Gantt data: {str(e)}")


@frappe.whitelist()
def update_slot_dates(slot_name: str, start_date: str, end_date: str) -> dict:
    """Update a Crew Slot's start/end dates after Gantt drag-to-resize.

    Args:
        slot_name: Crew Slot document name
        start_date: new start date (YYYY-MM-DD)
        end_date: new end date (YYYY-MM-DD)

    Returns:
        dict with updated dates
    """
    try:
        if not frappe.has_permission("Crew Slot", "write"):
            frappe.throw(_("Not permitted to modify Crew Slot"), frappe.PermissionError)

        slot = frappe.get_doc("Crew Slot", slot_name)
        new_start = frappe.utils.getdate(start_date)
        new_end = frappe.utils.getdate(end_date)

        if new_end < new_start:
            frappe.throw(_("End date cannot be before start date"))

        slot.start_date = new_start
        slot.end_date = new_end
        slot.save()

        frappe.db.commit()

        return {
            "slot_name": slot.name,
            "start_date": str(slot.start_date),
            "end_date": str(slot.end_date),
            "status": slot.status,
            "current_crew": slot.current_crew,
            "max_crew": slot.max_crew,
        }

    except frappe.PermissionError:
        raise
    except Exception as e:
        frappe.log_error(f"Error updating slot dates: {str(e)}", "Resources Management API")
        frappe.throw(f"Error updating slot dates: {str(e)}")


@frappe.whitelist()
def create_slot(
    start_date: str,
    end_date: str,
    crew_id: str,
    role_in_slot: str | None = None,
    max_crew: str | None = None,
    slot_name: str | None = None,
    notes: str | None = None,
    batch: str | None = None,
) -> dict:
    """Create a new Crew Slot with an initial crew allocation.

    Called when the user clicks an empty area in the Gantt chart.

    Args:
        start_date: slot start date (YYYY-MM-DD)
        end_date: slot end date (YYYY-MM-DD)
        crew_id: Crew document name to assign
        role_in_slot: role for this crew in the slot
        max_crew: maximum crew capacity (default "1")
        slot_name: explicit name for the slot (prompt autoname)
        notes: optional notes
        batch: optional Travel Batch anchor — slot krew untuk keseluruhan
            batch (tarikh kosong mewarisi julat batch melalui controller)

    Returns:
        dict with created slot details
    """
    try:
        if not frappe.has_permission("Crew Slot", "create"):
            frappe.throw(_("Not permitted to create Crew Slot"), frappe.PermissionError)

        if not crew_id or not frappe.db.exists("Crew", crew_id):
            frappe.throw(_("Invalid crew member"))

        if batch and not frappe.db.exists("Travel Batch", batch):
            frappe.throw(_("Travel Batch {0} not found").format(batch))

        crew_doc = frappe.get_doc("Crew", crew_id)
        role = role_in_slot or crew_doc.role_position or "Staff"
        capacity = int(max_crew) if max_crew else 1

        # Auto-generate slot name if not provided (base = start date, append counter)
        name = slot_name or start_date
        base = name
        counter = 1
        while frappe.db.exists("Crew Slot", name):
            name = f"{base}-{counter}"
            counter += 1

        slot_doc = {
            "doctype": "Crew Slot",
            "__newname": name,
            "start_date": frappe.utils.getdate(start_date),
            "end_date": frappe.utils.getdate(end_date),
            "max_crew": capacity,
            "status": "Planned",
            "crew_allocations": [{
                "crew": crew_id,
                "crew_name": crew_doc.crew_name,
                "role_in_slot": role,
                "allocation_status": "Assigned",
            }],
        }
        if batch:
            slot_doc["batch"] = batch

        slot = frappe.get_doc(slot_doc)

        # notes wajib pada doctype — default ikut konteks anchor bila
        # pemanggil tidak menulis apa-apa.
        slot.notes = notes or (
            f"Travel Batch {batch}" if batch else "Crew slot"
        )

        slot.insert()
        frappe.db.commit()

        return {
            "slot_name": slot.name,
            "start_date": str(slot.start_date),
            "end_date": str(slot.end_date),
            "status": slot.status,
            "crew_id": crew_id,
            "crew_name": crew_doc.crew_name,
            "batch": slot.batch or "",
            "max_crew": slot.max_crew,
            "current_crew": slot.current_crew,
        }

    except frappe.PermissionError:
        raise
    except Exception as e:
        frappe.db.rollback()
        frappe.log_error(f"Error creating slot: {str(e)}", "Resources Management API")
        frappe.throw(str(e))


@frappe.whitelist()
def add_crew_to_slot(
    slot_name: str,
    crew_id: str,
    role_in_slot: str | None = None,
    max_crew: str | None = None,
) -> dict:
    """Add a crew member to an existing Crew Slot.

    Args:
        slot_name: Crew Slot document name
        crew_id: Crew document name to add
        role_in_slot: role for this crew in the slot
        max_crew: new max capacity (increase if adding beyond current limit)

    Returns:
        dict with updated slot info
    """
    try:
        if not frappe.has_permission("Crew Slot", "write"):
            frappe.throw(_("Not permitted to modify Crew Slot"), frappe.PermissionError)

        slot = frappe.get_doc("Crew Slot", slot_name)

        if slot.status in ("Cancelled", "Completed"):
            frappe.throw(_("Cannot add crew to a {0} slot").format(slot.status))

        if not frappe.db.exists("Crew", crew_id):
            frappe.throw(_("Invalid crew member"))

        # Check if crew already in slot
        existing = [
            a.crew for a in slot.crew_allocations
            if a.allocation_status != "Replaced"
        ]
        if crew_id in existing:
            crew_name = frappe.get_value("Crew", crew_id, "crew_name")
            frappe.throw(_("{0} is already assigned to this slot").format(crew_name))

        # Update max_crew if provided
        if max_crew:
            slot.max_crew = int(max_crew)

        crew_doc = frappe.get_doc("Crew", crew_id)
        role = role_in_slot or crew_doc.role_position or "Staff"

        slot.append("crew_allocations", {
            "crew": crew_id,
            "crew_name": crew_doc.crew_name,
            "role_in_slot": role,
            "allocation_status": "Assigned",
        })

        slot.save()
        frappe.db.commit()

        return {
            "slot_name": slot.name,
            "current_crew": slot.current_crew,
            "max_crew": slot.max_crew,
            "added_crew": crew_doc.crew_name,
        }

    except frappe.PermissionError:
        raise
    except Exception as e:
        frappe.db.rollback()
        frappe.log_error(f"Error adding crew to slot: {str(e)}", "Resources Management API")
        frappe.throw(str(e))


@frappe.whitelist()
def remove_crew_from_slot(slot_name: str, crew_id: str) -> dict:
    """Remove a crew member from a Crew Slot.

    Args:
        slot_name: Crew Slot document name
        crew_id: Crew document name to remove

    Returns:
        dict with updated slot info
    """
    try:
        if not frappe.has_permission("Crew Slot", "write"):
            frappe.throw(_("Not permitted to modify Crew Slot"), frappe.PermissionError)

        slot = frappe.get_doc("Crew Slot", slot_name)

        if slot.status == "Cancelled":
            frappe.throw(_("Cannot modify a Cancelled slot"))

        removed = False
        for i, alloc in enumerate(slot.crew_allocations):
            if alloc.crew == crew_id:
                slot.crew_allocations.pop(i)
                removed = True
                break

        if not removed:
            frappe.throw(_("Crew not found in this slot"))

        slot.save()
        frappe.db.commit()

        return {
            "slot_name": slot.name,
            "current_crew": slot.current_crew,
            "max_crew": slot.max_crew,
        }

    except frappe.PermissionError:
        raise
    except Exception as e:
        frappe.db.rollback()
        frappe.log_error(f"Error removing crew from slot: {str(e)}", "Resources Management API")
        frappe.throw(str(e))



# ══════════════════════════════════════════════
# DIREKTORI CREW (Travel Manager > Individuals > Crew — Dec 2026)
# ══════════════════════════════════════════════

# Bacaan direktori crew = 4 role desk Travel Manager (corak
# MANAGE_TRIP_ROLES api/manage_trip_booking.py) — halaman memaparkan
# kontak crew (emel/akaun user).
CREW_DIRECTORY_ROLES = ["System Manager", "Tour Manager", "Tour Operator",
                        "Accounts User"]


def _require_crew_directory_access():
    if not frappe.session.user or frappe.session.user == "Guest":
        frappe.throw(_("Please login to access this page"),
                     frappe.PermissionError)
    user_roles = frappe.get_roles()
    if not any(role in CREW_DIRECTORY_ROLES for role in user_roles):
        frappe.throw(
            _("You do not have permission to access this page. Required roles: {0}")
            .format(", ".join(CREW_DIRECTORY_ROLES)),
            frappe.PermissionError,
        )


@frappe.whitelist()
def get_crew_directory(search: str = "", status: str = "", grade: str = "",
                       role_position: str = "", limit: int = 500) -> dict:
    """Direktori SEMUA crew (orang — master doctype Crew) untuk halaman
    Crew (Travel Manager, Dec 2026): datatable carian server-side +
    penapis status/grade/posisi. Perancangan SLOT/Gantt kekal di halaman
    /app/travel-resources (sedia ada) — direktori ini merujuknya.

    Setiap baris dibawa bilangan alokasi slot seumur hidup + slot akan
    datang (Crew Allocation → Crew Slot) SEKALI panggilan (GROUP BY)."""
    _require_crew_directory_access()
    limit = max(1, min(int(limit or 500), 1000))

    conds = []
    params = {"limit": limit}
    if (search or "").strip():
        params["search"] = "%{}%".format(search.strip())
        conds.append("""(c.name LIKE %(search)s
            OR IFNULL(c.crew_name, '') LIKE %(search)s
            OR IFNULL(c.email, '') LIKE %(search)s
            OR IFNULL(c.department, '') LIKE %(search)s)""")
    if (status or "").strip():
        params["status"] = status.strip()
        conds.append("c.status = %(status)s")
    if (grade or "").strip():
        params["grade"] = grade.strip()
        conds.append("c.grade = %(grade)s")
    if (role_position or "").strip():
        params["role_position"] = role_position.strip()
        conds.append("c.role_position = %(role_position)s")
    where = ("WHERE " + " AND ".join(conds)) if conds else ""

    rows = frappe.db.sql(
        """
        SELECT
            c.name,
            c.crew_name,
            c.status,
            c.grade,
            c.role_position,
            c.department,
            c.email,
            c.user,
            c.modified,
            (SELECT COUNT(*) FROM `tabCrew Allocation` ca
             WHERE ca.crew = c.name AND ca.parenttype = 'Crew Slot') AS slot_count,
            (SELECT COUNT(*) FROM `tabCrew Allocation` ca2
             JOIN `tabCrew Slot` cs ON cs.name = ca2.parent
             WHERE ca2.crew = c.name AND ca2.parenttype = 'Crew Slot'
               AND IFNULL(cs.end_date, cs.start_date) >= %(today)s
               AND cs.status NOT IN ('Cancelled', 'Completed')) AS upcoming_slots
        FROM `tabCrew` c
        {where}
        ORDER BY c.crew_name asc
        LIMIT %(limit)s
        """.format(where=where),
        dict(params, today=nowdate()),
        as_dict=True,
    )
    total = frappe.db.sql(
        "SELECT COUNT(*) AS c FROM `tabCrew` c {where}".format(where=where),
        params,
        as_dict=True,
    )[0].c

    by_status = {
        r.status: r.c
        for r in frappe.db.sql(
            "SELECT status, COUNT(*) AS c FROM `tabCrew` GROUP BY status",
            as_dict=True,
        )
    }

    return {
        "rows": rows,
        "total": total,
        "truncated": total > len(rows),
        "by_status": {s: by_status.get(s, 0) for s in
                      ("Active", "Inactive", "On Leave")},
    }


# ══════════════════════════════════════════════
# CIPTA / SIMPAN / PADAM — crew master (CRUD penuh direktori)
# ══════════════════════════════════════════════

# Tulis master crew = 3 role (selari DocPerm Crew: Tour Operator ada
# create/write; Accounts User BACA sahaja). Padam = pengurusan sahaja
# (DocPerm Crew: Operator TIADA delete; corak delete_traveller).
CREW_WRITE_ROLES = ["System Manager", "Tour Manager", "Tour Operator"]
CREW_DELETE_ROLES = ["System Manager", "Tour Manager"]

# Medan senarai putih suntingan in-page — medan `user` (Link User) diurus
# borang doctype standard (Link field mencetus 403 DocPerm utk role
# custom; corak komen customer_groups tm_customer.js).
CREW_FIELDS = ("crew_name", "status", "grade", "role_position",
               "department", "email", "phone", "notes")
CREW_SELECT_OPTIONS = {
    "status": ("Active", "Inactive", "On Leave"),
    "grade": ("Captain", "Co-Captain"),
    "role_position": ("Tour Leader", "Chief Journey", "Driver", "Guide",
                      "Staff", "Other"),
    "department": ("Operations", "Transport", "Hospitality"),
}


def _require_crew_write():
    user_roles = set(frappe.get_roles())
    if not any(role in CREW_WRITE_ROLES for role in user_roles):
        frappe.throw(
            _("You do not have permission to modify crew. Required roles: {0}")
            .format(", ".join(CREW_WRITE_ROLES)),
            frappe.PermissionError,
        )


def _require_crew_delete():
    user_roles = set(frappe.get_roles())
    if not any(role in CREW_DELETE_ROLES for role in user_roles):
        frappe.throw(
            _("Only Tour Manager / System Manager can delete crew."),
            frappe.PermissionError,
        )


def _validate_crew_values(values: dict) -> None:
    """Nilai medan Select mesti dalam pilihan doctype (validasi awal —
    doctype validate tetap berjalan pada doc.save())."""
    for field, allowed in CREW_SELECT_OPTIONS.items():
        v = (values.get(field) or "").strip() if values.get(field) else ""
        if v and v not in allowed:
            frappe.throw(_("Invalid {0}: {1}.").format(
                field.replace("_", " "), v))


@frappe.whitelist(methods=["POST"])
def create_crew(values: dict) -> dict:
    """Cipta master Crew baharu daripada dialog halaman Crew (Travel
    Manager). Wajib crew_name (autoname doctype = field:crew_name — nama
    mesti unik); medan pilihan: status/grade/role_position/department/
    email/phone/notes. Akaun User (Link) diurus borang doctype standard.

    doc.insert() penuh — validate_email & auto_fetch_user_email
    controller Crew berjalan."""
    _require_crew_write()
    values = values or {}
    crew_name = str(values.get("crew_name") or "").strip()
    if not crew_name:
        frappe.throw(_("Full Name is required."))
    if frappe.db.exists("Crew", crew_name):
        frappe.throw(_("A crew named {0} already exists.").format(crew_name))
    _validate_crew_values(values)

    doc = frappe.new_doc("Crew")
    doc.crew_name = crew_name
    for field in CREW_FIELDS:
        if field == "crew_name":
            continue
        v = values.get(field)
        if v not in (None, ""):
            doc.set(field, str(v).strip() if isinstance(v, str) else v)
    if not doc.get("status"):
        doc.status = "Active"
    doc.flags.ignore_permissions = True
    doc.insert()
    return {"name": doc.name, "crew_name": doc.crew_name,
        "status": doc.status}


@frappe.whitelist(methods=["POST"])
def save_crew(name: str, values: dict) -> dict:
    """Simpan medan tersenarai SATU crew daripada dialog halaman Crew.
    Medan senarai putih sahaja; doc.save() penuh — validasi & hooks
    doctype berjalan."""
    _require_crew_write()
    if not name or not frappe.db.exists("Crew", name):
        frappe.throw(_("Crew {0} not found.").format(name or ""),
            frappe.DoesNotExistError)
    values = values or {}
    _validate_crew_values(values)

    doc = frappe.get_doc("Crew", name)
    for field in CREW_FIELDS:
        if field in values:
            v = values[field]
            doc.set(field, str(v).strip() if isinstance(v, str) else v)
    doc.flags.ignore_permissions = True
    doc.save()
    return {"name": doc.name, "status": doc.status}


@frappe.whitelist(methods=["POST"])
def delete_crew(name: str) -> dict:
    """Padam SATU crew (pengurusan sahaja). DITOLAK bila Crew Allocation
    masih berpaut (slot seumur hidup) — pengguna diarah reassign /
    buang alokasi di /app/travel-resources dahulu."""
    _require_crew_delete()
    if not name or not frappe.db.exists("Crew", name):
        frappe.throw(_("Crew {0} not found.").format(name or ""),
            frappe.DoesNotExistError)

    linked = frappe.db.count("Crew Allocation", {"crew": name})
    if linked:
        frappe.throw(_("{0} crew slot allocation(s) still link to this "
            "crew — remove them in /app/travel-resources before "
            "deleting.").format(linked))

    frappe.delete_doc("Crew", name, ignore_permissions=True)
    return {"deleted": name}
