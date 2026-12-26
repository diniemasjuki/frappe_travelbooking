# travel_booking/api/cancellation_admin.py
#
# API PERMOHONAN PEMBATALAN (Travel Manager > Booking Management >
# Cancellation Request: Booking | Addon) — STAF SAHAJA.
#
# [Dec 2026] Direktori SEMUA Booking Cancellation Request untuk admin:
#   • Booking (asal — portal request_cancellation / desk)
#   • Addon (v78 — permohonan atas order Booking Addon; keputusan
#     Approve = order addon + barisnya di-cancel mengikut peraturan
#     cascade addon, Rejected = permohonan ditutup)
#
# DOKTRIN:
#   • Keputusan Booking-type DELEGATE penuh ke
#     portal_cancellation.decide_cancellation_request — SATU laluan
#     keputusan booking (cascade/emel/audit) supaya tiada percabangan.
#   • Keputusan Addon-type ikut peraturan _cancel_addon_orders_for_booking
#     (addon_manager): baris item dahulu, kemudian header order; order
#     BERBAYAR tetap boleh di-cancel oleh keputusan admin TETAPI catatan
#     "Refund Needed" di-audit — refund kekal manual.
#   • Gate = MANAGE_TRIP_ROLES (selari _require_access manage_trip_booking
#     yang dipakai portal decide).

import frappe
from frappe import _
from frappe.utils import cint

REQUEST_STATUSES = ("Requested", "Approved", "Rejected", "Withdrawn", "Closed")


def _require_access():
	"""Gate permission — selari manage_trip_booking._require_access."""
	from travel_booking.api.manage_trip_booking import _require_access
	_require_access()


def _audit(request_name: str, booking_name: str, subject: str, content: str) -> None:
	"""Jejak audit pada Booking (reuse corak portal_cancellation._audit)."""
	from travel_booking.api.portal_cancellation import _audit
	_audit(booking_name, subject + " [" + request_name + "]", content)


# ══════════════════════════════════════════════
# DIREKTORI — senarai semua permohonan
# ══════════════════════════════════════════════

@frappe.whitelist()
def get_cancellation_requests(search: str = "", request_type: str = "",
                              status: str = "", limit: int = 500) -> dict:
	"""Direktori SEMUA Booking Cancellation Request — halaman Cancellation
	Request (Travel Manager, Dec 2026): datatable (carian SERVER-SIDE;
	sort/pagination client-side tmDataTable), tab Booking | Addon.

	Carian: nama request, nombor booking, customer, sebab. Penapis jenis
	+ status. Order addon disertakan (status/amount) untuk tab Addon.
	"""
	_require_access()
	limit = max(1, min(cint(limit) or 500, 1000))

	conds = []
	params: dict = {"limit": limit}
	if (search or "").strip():
		params["search"] = "%{}%".format(search.strip())
		conds.append("""(r.name LIKE %(search)s
			OR IFNULL(r.booking_number, '') LIKE %(search)s
			OR IFNULL(r.booking, '') LIKE %(search)s
			OR IFNULL(r.customer, '') LIKE %(search)s
			OR IFNULL(r.reason, '') LIKE %(search)s)""")
	if (request_type or "").strip():
		params["rtype"] = request_type.strip()
		conds.append("r.request_type = %(rtype)s")
	if (status or "").strip():
		params["status"] = status.strip()
		conds.append("r.status = %(status)s")
	where = ("WHERE " + " AND ".join(conds)) if conds else ""

	rows = frappe.db.sql(
		"""
		SELECT
			r.name,
			r.request_type,
			r.booking,
			r.booking_number,
			r.customer,
			r.booking_addon,
			r.addon_status,
			r.status,
			r.requested_by,
			r.requested_at,
			r.reason,
			r.decided_by,
			r.decision_date,
			r.decision_reason,
			ao.total_amount,
			ao.payment_status,
			ao.currency
		FROM `tabBooking Cancellation Request` r
		LEFT JOIN `tabBooking Addon` ao ON ao.name = r.booking_addon
		{where}
		ORDER BY r.requested_at DESC
		LIMIT %(limit)s
		""".format(where=where),
		params,
		as_dict=True,
	)
	total = frappe.db.sql(
		"SELECT COUNT(*) AS c FROM `tabBooking Cancellation Request` r {where}".format(where=where),
		params,
		as_dict=True,
	)[0].c

	by_status = {
		r.status: r.c
		for r in frappe.db.sql(
			"SELECT status, COUNT(*) AS c FROM `tabBooking Cancellation Request` "
			"GROUP BY status",
			as_dict=True,
		)
	}
	by_type = {
		r.request_type: r.c
		for r in frappe.db.sql(
			"SELECT request_type, COUNT(*) AS c "
			"FROM `tabBooking Cancellation Request` GROUP BY request_type",
			as_dict=True,
		)
	}

	return {
		"rows": rows,
		"total": total,
		"truncated": total > len(rows),
		"by_status": {s: by_status.get(s, 0) for s in REQUEST_STATUSES},
		"by_type": {"Booking": by_type.get("Booking", 0),
		            "Addon": by_type.get("Addon", 0)},
	}


# ══════════════════════════════════════════════
# KEPUTUSAN (admin / operator)
# ══════════════════════════════════════════════

@frappe.whitelist(methods=["POST"])
def decide_request(request: str, decision: str,
                   decision_reason: str = "") -> dict:
	"""Keputusan admin atas permohonan pembatalan — SATU pintu untuk
	Booking DAN Addon (halaman Cancellation Request, Dec 2026).

	Booking-type → delegate penuh ke
	  portal_cancellation.decide_cancellation_request (cascade booking,
	  emel, audit — laluan sedia ada sejak portal).
	Addon-type → Approved = order Booking Addon di-cancel (baris item
	  dahulu, kemudian header — peraturan _cancel_addon_orders_for_booking);
	  order BERBAYAR tetap diproses atas keputusan admin dengan catatan
	  audit "Refund Needed". Rejected/rujukan lain = status permohonan
	  sahaja, order tak disentuh.
	"""
	_require_access()

	decision = (decision or "").strip()
	if decision not in ("Approved", "Rejected"):
		frappe.throw(_("Decision must be Approved or Rejected."))

	req = frappe.db.get_value(
		"Booking Cancellation Request", request,
		["name", "request_type", "booking", "booking_addon", "status"],
		as_dict=True,
	)
	if not req:
		frappe.throw(_("Cancellation request not found."))

	if (req.request_type or "Booking") == "Addon":
		return _decide_addon(req, decision, (decision_reason or "").strip())

	# Booking-type — delegate ke laluan sedia ada (gate _require_access
	# dalaman diulang di sana; idempoten & konsisten).
	from travel_booking.api.portal_cancellation import decide_cancellation_request
	return decide_cancellation_request(
		request=request, decision=decision,
		decision_reason=(decision_reason or "").strip(),
	)


def _decide_addon(req: frappe._dict, decision: str,
                  decision_reason: str) -> dict:
	"""Keputusan permohonan ADDON — order Booking Addon + barisnya."""
	request_name = req.name
	order_name = req.booking_addon

	if req.status != "Requested":
		frappe.throw(
			_("This request has already been decided ({0}).").format(req.status),
			title=_("Already Decided"),
		)

	if decision == "Rejected":
		frappe.db.set_value("Booking Cancellation Request", request_name, {
			"status": "Rejected",
			"decided_by": frappe.session.user,
			"decision_reason": decision_reason,
		})
		_audit(request_name, req.booking or "-",
		       "Addon Cancellation Request Rejected",
		       "Addon cancellation request rejected by " +
		       frappe.session.user + ". Reason: " + (decision_reason or "-"))
		return {"success": True, "request": request_name, "status": "Rejected"}

	# Approved — order wajib ada & masih aktif.
	if not order_name or not frappe.db.exists("Booking Addon", order_name):
		# Order dah tiada (dibuang melalui saluran lain) — tutup permohonan.
		frappe.db.set_value("Booking Cancellation Request", request_name, {
			"status": "Closed",
			"decided_by": frappe.session.user,
			"decision_reason": "Add-on order no longer exists.",
		})
		return {"success": True, "request": request_name, "status": "Closed"}

	order = frappe.db.get_value(
		"Booking Addon", order_name,
		["name", "status", "payment_status", "booking"], as_dict=True,
	)
	if order.status == "Cancelled":
		frappe.db.set_value("Booking Cancellation Request", request_name, {
			"status": "Closed",
			"decided_by": frappe.session.user,
			"decision_reason": "Add-on order was already cancelled.",
		})
		return {"success": True, "request": request_name, "status": "Closed"}

	# Baris item dahulu (save penuh → hooks/kiraan semula fire), kemudian
	# header — peraturan _cancel_addon_orders_for_booking.
	for it in frappe.get_all(
		"Booking Addon Item",
		filters={"addon_order": order.name, "status": ("!=", "Cancelled")},
		pluck="name",
	):
		item_doc = frappe.get_doc("Booking Addon Item", it)
		item_doc.status = "Cancelled"
		item_doc.save(ignore_permissions=True)
	order_doc = frappe.get_doc("Booking Addon", order.name)
	order_doc.status = "Cancelled"
	order_doc.save(ignore_permissions=True)

	paid = (order.payment_status or "Pending") != "Pending"
	frappe.db.set_value("Booking Cancellation Request", request_name, {
		"status": "Approved",
		"decided_by": frappe.session.user,
		"decision_reason": decision_reason,
	})

	_audit(
		request_name, order.booking or req.booking or "-",
		"Addon Order Cancelled (Request Approved)",
		"Add-on order " + order.name + " cancelled by " +
		frappe.session.user + ". Customer reason in request. Admin notes: " +
		(decision_reason or "-") +
		(". ORDER WAS PAID (" + str(order.payment_status) +
		 ") — REFUND NEEDED (manual)." if paid else ""),
	)
	return {
		"success": True,
		"request": request_name,
		"status": "Approved",
		"addon_status": "Cancelled",
		"refund_needed": paid,
	}
