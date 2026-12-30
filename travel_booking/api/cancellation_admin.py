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
#   • [Dec 2026] REFUND TRACKING — selepas Approved, pemantauan pembayaran
#     refund manual atas permohonan itu sendiri (refund_status + entri
#     Booking Refund Entry, boleh SEPARA). Refund TIDAK dicetuskan sistem —
#     admin merekod pembayaran yang dibuat (transfer/tunai/Stripe
#     Dashboard); baki & status dikira di sini. Gate rekod = Tour Manager /
#     System Manager sahaja (lebih ketat daripada gate keputusan).

import frappe
from frappe import _
from frappe.utils import cint, flt, getdate, now

REQUEST_STATUSES = ("Requested", "Approved", "Rejected", "Withdrawn", "Closed")
REFUND_STATUSES = ("Not Required", "Pending", "Partially Refunded", "Refunded")
_EPS = 0.01


def _require_access():
	"""Gate permission — selari manage_trip_booking._require_access."""
	from travel_booking.api.manage_trip_booking import _require_access
	_require_access()


def _require_refund_access():
	"""Gate REKOD REFUND — Tour Manager / System Manager sahaja (selari
	ccxCanDecide shell; lebih ketat daripada _require_access yang
	mengizinkan Tour Operator / Accounts User)."""
	_require_access()
	if not ("Tour Manager" in frappe.get_roles()
			or "System Manager" in frappe.get_roles()):
		frappe.throw(
			_("Only Tour Manager / System Manager may record refunds."),
			frappe.PermissionError,
		)


def _booking_paid_info(booking_name: str) -> tuple:
	"""(jumlah BAYAR, mata wang) satu booking — sum advance_paid semua SO
	registry (laluan kanonik so_helpers._get_all_booking_sales_orders;
	SO Cancelled terkecuali). Mata wang = SO berbayar pertama, jika tiada
	SO pertama."""
	from travel_booking.api.so_helpers import _get_all_booking_sales_orders
	rows = [
		frappe.db.get_value("Sales Order", so_name,
			["advance_paid", "currency"], as_dict=True)
		for so_name in _get_all_booking_sales_orders(booking_name)
	]
	total = sum(flt(r.advance_paid) for r in rows if r)
	currency = next(
		(r.currency for r in rows if r and flt(r.advance_paid) > _EPS),
		rows[0].currency if rows else None,
	)
	return total, currency


def _addon_paid_info(addon_name: str) -> tuple:
	"""(jumlah BAYAR, mata wang) satu order Booking Addon = advance_paid SO
	order itu (Sales Order.custom_booking_addon). payment_status addon TIDAK
	dipakai — sync-nya rosak sejak v76 (rujuk refresh_payment_status) dan
	boleh lapuk."""
	rows = frappe.get_all(
		"Sales Order",
		filters={"custom_booking_addon": addon_name, "docstatus": ("!=", 2)},
		fields=["advance_paid", "currency"],
	)
	total = sum(flt(r.advance_paid) for r in rows)
	currency = next(
		(r.currency for r in rows if flt(r.advance_paid) > _EPS),
		rows[0].currency if rows else None,
	)
	return total, currency


def _refund_init_fields(paid: float, currency: str | None) -> dict:
	"""Nilai medan refund semasa permohonan di-APPROVE — sasaran stabil
	(jumlah bayar direkod pada saat kelulusan)."""
	return {
		"refund_status": "Pending" if paid > _EPS else "Not Required",
		"refundable_amount": paid,
		"refund_currency": currency,
	}


def _audit(request_name: str, booking_name: str, subject: str, content: str) -> None:
	"""Jejak audit pada Booking (reuse corak portal_cancellation._audit)."""
	from travel_booking.api.portal_cancellation import _audit
	_audit(booking_name, subject + " [" + request_name + "]", content)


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
			r.refund_status,
			r.refundable_amount,
			r.refund_amount,
			r.refund_currency,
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
	# Refund chips — hanya permohonan APPROVED yang dijejak.
	by_refund_raw = {
		r.refund_status: r.c
		for r in frappe.db.sql(
			"SELECT refund_status, COUNT(*) AS c "
			"FROM `tabBooking Cancellation Request` "
			"WHERE status = 'Approved' AND IFNULL(refund_status, '') != '' "
			"GROUP BY refund_status",
			as_dict=True,
		)
	}
	outstanding = frappe.db.sql(
		"SELECT SUM(refundable_amount - refund_amount) AS amt "
		"FROM `tabBooking Cancellation Request` "
		"WHERE status = 'Approved' "
		"AND refund_status IN ('Pending', 'Partially Refunded')",
		as_dict=True,
	)[0].amt

	return {
		"rows": rows,
		"total": total,
		"truncated": total > len(rows),
		"by_status": {s: by_status.get(s, 0) for s in REQUEST_STATUSES},
		"by_type": {"Booking": by_type.get("Booking", 0),
		            "Addon": by_type.get("Addon", 0)},
		"by_refund": {s: by_refund_raw.get(s, 0) for s in REFUND_STATUSES},
		"outstanding_refund": flt(outstanding),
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

	paid, currency = _addon_paid_info(order.name)
	frappe.db.set_value("Booking Cancellation Request", request_name, {
		"status": "Approved",
		"decided_by": frappe.session.user,
		"decision_reason": decision_reason,
		**_refund_init_fields(paid, currency),
	})

	_audit(
		request_name, order.booking or req.booking or "-",
		"Addon Order Cancelled (Request Approved)",
		"Add-on order " + order.name + " cancelled by " +
		frappe.session.user + ". Customer reason in request. Admin notes: " +
		(decision_reason or "-") +
		(". ORDER WAS PAID (RM " + str(paid) +
		 ") — refund tracking set Pending (manual)." if paid > _EPS else ""),
	)
	return {
		"success": True,
		"request": request_name,
		"status": "Approved",
		"addon_status": "Cancelled",
		"refund_needed": paid > _EPS,
		"refund_status": "Pending" if paid > _EPS else "Not Required",
		"refundable": paid,
	}


# ══════════════════════════════════════════════
# REFUND TRACKING (admin — Tour Manager / System Manager)
# ══════════════════════════════════════════════

@frappe.whitelist()
def get_refund_entries(request: str) -> dict:
	"""Sejarah entri refund satu permohonan — untuk dialog Urus Refund
	(halaman Cancellation Request, Dec 2026)."""
	_require_access()
	if not frappe.db.exists("Booking Cancellation Request", request):
		frappe.throw(_("Cancellation request not found."))
	rows = frappe.get_all(
		"Booking Refund Entry",
		filters={"parent": request,
		         "parenttype": "Booking Cancellation Request"},
		fields=["amount", "currency", "method", "reference_no",
		        "refund_date", "notes", "recorded_by", "recorded_at"],
		order_by="creation asc",
	)
	return {"rows": rows}


@frappe.whitelist(methods=["POST"])
def record_refund(request: str, amount: float,
                  method: str = "Bank Transfer", reference_no: str = "",
                  refund_date: str = "", notes: str = "") -> dict:
	"""Rekod SATU pembayaran refund manual atas permohonan APPROVED
	(halaman Cancellation Request, Dec 2026).

	Refund boleh SEPARA — setiap panggilan menambah baris Booking Refund
	Entry; refund_status induk dikira semula (Partially Refunded / Refunded).
	Tiada panggilan API pembayaran — admin merekod pembayaran yang SUDAH
	dibuat (transfer / tunai / Stripe Dashboard / credit note).

	Sinkron kosa kata sedia ada (booking_engine._REFUND_PAYMENT_STATES):
	  Booking-type → Booking.payment_status 'Pending Refund' pada rekod
	  pertama, 'Refunded' bila penuh. Addon-type TIDAK menyentuh
	  Booking.payment_status (refund addon ≠ refund seluruh booking).
	"""
	_require_refund_access()

	req = frappe.db.get_value(
		"Booking Cancellation Request", request,
		["name", "status", "request_type", "booking", "booking_addon",
		 "refund_status", "refundable_amount", "refund_amount",
		 "refund_currency"],
		as_dict=True,
	)
	if not req:
		frappe.throw(_("Cancellation request not found."))
	if req.status != "Approved":
		frappe.throw(_("Refunds can only be recorded on approved requests."))
	if (req.refund_status or "") == "Not Required":
		frappe.throw(_("This request was approved without any payment — "
		               "no refund is required."))
	if not req.booking or not frappe.db.exists("Booking", req.booking):
		frappe.throw(_("Parent booking no longer exists."))

	amount = flt(amount)
	if amount <= 0:
		frappe.throw(_("Refund amount must be greater than zero."))
	refundable = flt(req.refundable_amount)
	refunded = flt(req.refund_amount)
	if amount > refundable - refunded + _EPS:
		frappe.throw(_("Refund exceeds the refundable balance (remaining {0}).")
		             .format(flt(refundable - refunded, 2)))

	doc = frappe.get_doc("Booking Cancellation Request", request)
	doc.append("refund_entries", {
		"amount": amount,
		"currency": req.refund_currency,
		"method": (method or "Bank Transfer").strip(),
		"reference_no": (reference_no or "").strip(),
		"refund_date": refund_date or getdate(now()),
		"notes": (notes or "").strip(),
		"recorded_by": frappe.session.user,
		"recorded_at": now(),
	})
	doc.save(ignore_permissions=True)

	total_refunded = refunded + amount
	new_status = ("Refunded" if total_refunded >= refundable - _EPS
	              else "Partially Refunded")
	frappe.db.set_value("Booking Cancellation Request", request, {
		"refund_amount": total_refunded,
		"refund_status": new_status,
	})

	# Sinkron Booking.payment_status (Booking-type sahaja — kosa kata
	# refund manual sedia ada; guard _REFUND_PAYMENT_STATES melindunginya
	# daripada kiraan semula automatik).
	payment_sync = None
	if (req.request_type or "Booking") == "Booking":
		target = "Refunded" if new_status == "Refunded" else "Pending Refund"
		current = frappe.db.get_value("Booking", req.booking, "payment_status")
		if current != target:
			frappe.db.set_value("Booking", req.booking, "payment_status", target)
			payment_sync = target

	_audit(
		request, req.booking,
		"Refund " + new_status,
		"Refund {0} {1} ({2}{3}) recorded by {4} for cancellation request "
		"{5}. Refunded {6} of {7} — balance {8}.".format(
			amount, req.refund_currency or "-", method or "-",
			", ref " + reference_no.strip() if (reference_no or "").strip() else "",
			frappe.session.user, request,
			total_refunded, refundable, flt(refundable - total_refunded, 2),
		),
	)
	frappe.db.commit()
	return {
		"success": True,
		"request": request,
		"refund_status": new_status,
		"refundable_amount": refundable,
		"refund_amount": total_refunded,
		"balance": flt(refundable - total_refunded, 2),
		"booking_payment_status": payment_sync,
	}
