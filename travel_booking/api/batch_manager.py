# travel_booking/api/batch_manager.py
#
# BATCH MANAGER — Travel Batch berangka (BT-YYYY-####).
#
# Satu batch = sekumpulan tarikh pergi (Travel Date) yang diurus bersama:
#   - Merged Departure  — satu pergi fizikal (bilik/krew dikongsi);
#   - Admin Grouping    — tarikh berasingan, krew & pelan dikongsi.
#
# Anchor keahlian = Travel Date (universal — setiap Booking membawa
# travel_date). Semua fitur skop-batch sedia ada (get_group_bookings /
# travellers / rooming / flights / addons — parameter travel_dates)
# terus berfungsi dengan senarai ahli batch.
#
# Cutover F5: anchor legacy Trip Group Date telah dihapuskan.
#
# Endpoints:
#   get_batches        — senarai batch (autocomplete / rujukan)
#   create_batch       — batch baharu (+ ahli awal pilihan)
#   update_batch       — nama / status / mod / nota
#   assign_batch       — masukkan / keluarkan Travel Date daripada batch
#   get_batch_detail   — ahli + agregat + ringkasan krew & padanan bilik
#   get_batch_pairing  — syor padanan roommate merentas ahli batch
#                        (solo "Open Sharing" sama sailing + kategori +
#                        gender; aplikasi melalui apply_roommate_match)

import frappe
from frappe import _

from travel_booking.api.booking_edit import (
	_get_primary_so,
	_load_booking,
	_solo_match_context,
)
from travel_booking.api.manage_trip_booking import (
	EXCLUDED_BOOKING_STATUSES,
	_parse_groups,
	_require_access,
)


# ── Rujukan batch ──────────────────────────────────────────────────

@frappe.whitelist()
def get_batches(search: str = None, status: str = None, limit: int = 0) -> dict:
	"""Senarai Travel Batch + kiraan ahli untuk dialog pilih-batch /
	autocomplete. search padan no. batch / batch_name."""
	_require_access()

	filters = None
	or_filters = None
	if search:
		term = f"%{search}%"
		or_filters = [["name", "like", term], ["batch_name", "like", term]]
	cond = []
	if status and status != "All":
		cond.append(["status", "=", status])
		filters = cond

	try:
		limit = int(limit or 0)
	except (TypeError, ValueError):
		limit = 0

	batches = frappe.get_all(
		"Travel Batch",
		filters=filters,
		or_filters=or_filters,
		fields=["name", "batch_name", "status", "batch_mode",
				"start_date", "end_date", "modified"],
		order_by="start_date desc, modified desc",
		limit_page_length=limit or 0,
	)

	# Kiraan ahli — pluck + kira Python (v17 larang fungsi SQL sebagai
	# string SELECT; senarai ahli kecil, tiada isu prestasi).
	member_counts = {}
	for parent in frappe.get_all(
			"Travel Batch Member",
			filters={"parenttype": "Travel Batch"},
			pluck="parent"):
		member_counts[parent] = member_counts.get(parent, 0) + 1

	return {
		"batches": [{
			"name": b.name,
			"batch_name": b.batch_name or "",
			"status": b.status or "",
			"batch_mode": b.batch_mode or "",
			"start_date": str(b.start_date or ""),
			"end_date": str(b.end_date or ""),
			"member_count": member_counts.get(b.name, 0),
		} for b in batches],
	}


# ── Cipta / kemas kini ─────────────────────────────────────────────

@frappe.whitelist()
def create_batch(batch_name: str = None, batch_mode: str = "Admin Grouping",
				 notes: str = None, travel_dates: list = None) -> dict:
	"""Batch baharu (no. dijana BT-YYYY-####). travel_dates pilihan —
	ahli awal terus dimasukkan (kebenaran tulis setiap Travel Date disemak)."""
	_require_access()

	doc = frappe.get_doc({
		"doctype": "Travel Batch",
		"batch_name": (batch_name or "").strip() or None,
		"batch_mode": batch_mode or "Admin Grouping",
		"notes": notes or None,
	})
	for name in (_parse_groups(None, travel_dates) if travel_dates else []):
		_require_travel_date_write(name)
		doc.append("members", {"travel_date": name})
	doc.insert(ignore_permissions=False)
	return {"name": doc.name, "batch_name": doc.batch_name or ""}


@frappe.whitelist()
def update_batch(batch: str, batch_name: str = None, status: str = None,
				 batch_mode: str = None, notes: str = None) -> dict:
	"""Kemas kini medan batch (nama / status / mod / nota). Simpan
	melalui controller supaya pautan balik ahli kekal konsisten."""
	_require_access()
	if not frappe.has_permission("Travel Batch", "write", doc=batch):
		frappe.throw(_("No permission to write Travel Batch {0}").format(batch),
					 frappe.PermissionError)

	doc = frappe.get_doc("Travel Batch", batch)
	if batch_name is not None:
		doc.batch_name = (batch_name or "").strip()
	if status is not None and status in ("Planned", "Active", "Completed", "Cancelled"):
		doc.status = status
	if batch_mode is not None and batch_mode in ("Merged Departure", "Admin Grouping"):
		doc.batch_mode = batch_mode
	if notes is not None:
		doc.notes = notes
	doc.save(ignore_permissions=True)
	return {"name": doc.name, "batch_name": doc.batch_name or "",
			"status": doc.status, "batch_mode": doc.batch_mode,
			"notes": doc.notes or "", "start_date": str(doc.start_date or ""),
			"end_date": str(doc.end_date or "")}


# ── Keahlian ───────────────────────────────────────────────────────

def _require_travel_date_write(name: str) -> None:
	"""Gate tulis per-Travel Date."""
	if not frappe.has_permission("Travel Date", "write", doc=name):
		frappe.throw(
			_("No permission to write Travel Date {0}").format(name),
			frappe.PermissionError,
		)


@frappe.whitelist()
def assign_batch(travel_dates: list = None, batch: str = None) -> dict:
	"""Assign (atau keluarkan) Travel Date ke Travel Batch — LALUAN TULIS
	TUNGGAL keahlian batch. Controller TravelBatch menyinkron pautan balik
	(Travel Date.batch) + julat tarikh.

	batch       — docname Travel Batch sasaran.
	kosong      — KELUARKAN Travel Date daripada batch masing-masing.
	"""
	_require_access()
	names = _parse_groups(None, travel_dates)

	if batch:
		if not frappe.db.exists("Travel Batch", batch):
			frappe.throw(_("Travel Batch {0} not found").format(batch))
		doc = frappe.get_doc("Travel Batch", batch)
		current = {m.travel_date for m in doc.members}
		for name in names:
			_require_travel_date_write(name)
			if name not in current:
				doc.append("members", {"travel_date": name})
		doc.save(ignore_permissions=True)
		return {"updated": names, "batch": doc.name,
				"batch_name": doc.batch_name or ""}

	# Keluarkan daripada batch masing-masing (ahli dipadam → controller
	# kosongkan pautan balik Travel Date).
	touched = []
	for name in names:
		_require_travel_date_write(name)
		current = frappe.db.get_value("Travel Date", name, "batch")
		if current:
			doc = frappe.get_doc("Travel Batch", current)
			doc.members = [m for m in doc.members
						   if m.travel_date != name]
			doc.save(ignore_permissions=True)
			touched.append(name)
	return {"updated": names, "removed": touched, "batch": "",
			"batch_name": ""}


# ── Detail batch ───────────────────────────────────────────────────

@frappe.whitelist()
def get_batch_detail(batch: str) -> dict:
	"""Ahli batch + agregat ringkas setiap ahli + slot krew + ringkasan
	padanan bilik — bekalan data panel Crew & Pairing pada L2 batch."""
	_require_access()
	if not frappe.db.exists("Travel Batch", batch):
		frappe.throw(_("Travel Batch {0} not found").format(batch))

	doc = frappe.get_doc("Travel Batch", batch)
	fmt = {"batch": batch, "excl": list(EXCLUDED_BOOKING_STATUSES)}
	members = frappe.db.sql("""
		SELECT td.name, td.trip, td.trip_name, td.travel_date_name,
		       td.status AS group_status, td.departure_date, td.return_date,
		       td.sailing_start, td.sailing_end, td.ship_name,
		       td.cruise_schedule, td.is_a_cruise_trip,
		       bk.booking_count, resv.pax
		FROM `tabTravel Date` td
		LEFT JOIN (
			SELECT b.travel_date AS grp, COUNT(*) AS booking_count
			FROM tabBooking b
			WHERE b.status NOT IN %(excl)s
			GROUP BY b.travel_date
		) bk ON bk.grp = td.name
		LEFT JOIN (
			SELECT b.travel_date AS grp, COUNT(*) AS pax
			FROM `tabBooking Reservation` br
			INNER JOIN tabBooking b ON b.name = br.booking
				AND b.status NOT IN %(excl)s
			WHERE br.status != 'Cancelled'
			GROUP BY b.travel_date
		) resv ON resv.grp = td.name
		WHERE td.batch = %(batch)s
		ORDER BY COALESCE(td.departure_date, td.sailing_start) ASC
	""", fmt, as_dict=True)

	member_names = [m.name for m in members]

	# Slot krew: berpaut batch ATAU mana-mana ahli — or_filters
	# (list-of-lists bersarang "or" tidak disokong get_all).
	if member_names:
		slots = frappe.get_all(
			"Crew Slot",
			or_filters=[["batch", "=", batch],
						["travel_date", "in", member_names]],
			fields=["name", "status", "start_date", "end_date", "max_crew",
					"current_crew", "notes", "batch", "travel_date"],
			order_by="start_date asc",
		)
	else:
		slots = frappe.get_all(
			"Crew Slot",
			filters={"batch": batch},
			fields=["name", "status", "start_date", "end_date", "max_crew",
					"current_crew", "notes", "batch", "travel_date"],
			order_by="start_date asc",
		)

	slot_names = [s.name for s in slots]
	allocations = frappe.get_all(
		"Crew Allocation",
		filters={"parent": ["in", slot_names or [""]], "parenttype": "Crew Slot"},
		fields=["parent", "crew", "crew_name", "role_in_slot",
				"allocation_status", "remarks"],
		order_by="idx asc",
	) if slot_names else []
	alloc_by_slot = {}
	for a in allocations:
		alloc_by_slot.setdefault(a.parent, []).append(a)

	pairing = get_batch_pairing(batch)
	pairing_summary = {
		"singles": pairing.get("total_singles", 0),
		"suggested_pairs": pairing.get("total_pairs", 0),
	}

	return {
		"batch": {
			"name": doc.name,
			"batch_name": doc.batch_name or "",
			"status": doc.status,
			"batch_mode": doc.batch_mode,
			"start_date": str(doc.start_date or ""),
			"end_date": str(doc.end_date or ""),
			"notes": doc.notes or "",
		},
		"members": [{
			"name": m.name,
			"trip": m.trip or "",
			"trip_name": m.trip_name or "",
			"travel_date_name": m.travel_date_name or m.name,
			"status": m.group_status or "",
			"departure_date": str(m.departure_date or m.sailing_start or ""),
			"return_date": str(m.return_date or m.sailing_end or ""),
			"ship_name": m.ship_name or "",
			"cruise_schedule": m.cruise_schedule or "",
			"is_a_cruise_trip": bool(m.is_a_cruise_trip),
			"booking_count": m.booking_count or 0,
			"pax": m.pax or 0,
		} for m in members],
		"crew": {
			"slots": [{
				"name": s.name,
				"status": s.status or "",
				"start_date": str(s.start_date or ""),
				"end_date": str(s.end_date or ""),
				"max_crew": s.max_crew or 0,
				"current_crew": s.current_crew or 0,
				"notes": s.notes or "",
				"batch": s.batch or "",
				"travel_date": s.travel_date or "",
				"allocations": [{
					"crew": a.crew,
					"crew_name": a.crew_name or a.crew,
					"role_in_slot": a.role_in_slot or "",
					"allocation_status": a.allocation_status or "",
					"remarks": a.remarks or "",
				} for a in alloc_by_slot.get(s.name, [])],
			} for s in slots],
		},
		"pairing": pairing_summary,
	}


# ── Syor padanan bilik (roommate) merentas batch ───────────────────

@frappe.whitelist()
def get_batch_pairing(batch: str) -> dict:
	"""Syor padanan roommate untuk seluruh batch — SEMUA solo cruise
	"Open Sharing" (kadar Single) dikumpulkan ikut
	(sailing fizikal, room_category, gender), kemudian dipasangkan
	berpasangan (greedy, urutan creation).

	Syor sahaja — tiada mutasi. Aplikasi melalui apply_roommate_match
	(booking_edit) yang menghalang kewangan penuh: kadar twin semasa,
	kapasiti gabungan, kredit single-supplement dilaporkan tanpa
	auto-refund."""
	_require_access()
	if not frappe.db.exists("Travel Batch", batch):
		frappe.throw(_("Travel Batch {0} not found").format(batch))

	from travel_booking.module_trip_management.doctype.travel_batch.travel_batch import get_member_travel_dates
	members = get_member_travel_dates(batch)
	if not members:
		return {"batch": batch, "groups": [], "total_singles": 0,
				"total_pairs": 0}

	td_info = {t.name: t for t in frappe.get_all(
		"Travel Date",
		filters={"name": ["in", members]},
		fields=["name", "trip", "cruise_schedule", "is_a_cruise_trip"],
	)}

	solos = []
	for td in members:
		info = td_info.get(td)
		if not info:
			continue
		for bname in frappe.get_all(
				"Booking",
				filters={"travel_date": td,
						 "status": ["not in", list(EXCLUDED_BOOKING_STATUSES)]},
				pluck="name"):
			b = _load_booking(bname)
			primary = _get_primary_so(bname)
			if not primary:
				continue
			try:
				ctx = _solo_match_context(b, primary)
			except Exception:
				continue  # bukan solo Open Sharing yang layak
			solos.append({
				"booking": b.name,
				"booking_number": b.booking_number,
				"customer": b.customer or "",
				"traveller_name": (ctx["reservation"].traveller_full_name
								   or ctx["reservation"].guest_label or ""),
				"travel_date": td,
				"trip": info.trip or "",
				"cruise_schedule": info.cruise_schedule or "",
				"room_category": ctx["room_category"],
				"gender": ctx["gender"],
				"single_rate": ctx["single_rate"],
				"twin_rate": ctx["twin_rate"],
				"excess": ctx["excess"],
				"currency": ctx["so_state"]["currency"],
			})

	# Kumpul ikut (sailing fizikal, kategori, gender) — sailing = cruise
	# schedule (batch merged departure); land = trip.
	by_key = {}
	for s in solos:
		scope = s["cruise_schedule"] or f"trip:{s['trip']}"
		key = (scope, s["room_category"], s["gender"] or "")
		by_key.setdefault(key, []).append(s)

	groups, total_pairs = [], 0
	for (scope, room_category, gender), items in sorted(by_key.items()):
		pairs, rest = [], list(items)
		while len(rest) >= 2:
			pairs.append({"a": rest.pop(0), "b": rest.pop(0)})
		total_pairs += len(pairs)
		groups.append({
			"scope": scope,
			"cruise_schedule": scope if not scope.startswith("trip:") else "",
			"room_category": room_category,
			"gender": gender,
			"singles": items,
			"suggested_pairs": pairs,
			"unpaired": rest,
		})

	return {"batch": batch, "groups": groups,
			"total_singles": len(solos), "total_pairs": total_pairs}
