# Copyright (c) 2026, WargaPrihatin and contributors
# For license information, please see license.txt

import frappe
from frappe.model.document import Document
from frappe.utils import now_datetime


class BookingCancellationRequest(Document):
	# begin: auto-generated types
	# This code is auto-generated. Do not modify anything in this block.
	from typing import TYPE_CHECKING

	if TYPE_CHECKING:
		from frappe.types import DF

		addon_status: DF.ReadOnly | None
		booking: DF.Link | None
		booking_addon: DF.Link | None
		booking_number: DF.Data | None
		customer: DF.Link | None
		decision_date: DF.Datetime | None
		decision_reason: DF.SmallText | None
		decided_by: DF.Data | None
		naming_series: DF.Literal["BCR.YY.MM.###"]
		reason: DF.SmallText
		request_type: DF.Literal["Booking", "Addon"]
		requested_at: DF.Datetime | None
		requested_by: DF.Data | None
		status: DF.Literal["Requested", "Approved", "Rejected", "Withdrawn", "Closed"]
	# end: auto-generated types

	_DOCTYPE_NAME = "Booking Cancellation Request"

	def validate(self):
		# [v78] Jenis permohonan: Booking (asal) ATAU Addon (order Booking
		# Addon) — menu Travel Manager "Cancellation Request: Booking | Addon".
		# Derive daripada medan yang terisi supaya kedua-dua laluan (portal
		# set booking; desk set booking_addon) kekal konsisten.
		if self.booking_addon and not self.get("request_type"):
			self.request_type = "Addon"
		if not self.request_type:
			self.request_type = "Booking"

		if self.request_type == "Addon":
			if not self.booking_addon:
				frappe.throw(
					"Addon cancellation request requires a Booking Addon order.",
					title="Booking Addon Required",
				)
			if not self.booking:
				# Booking induk di-derive — order addon sentiasa berpaut
				# kepada satu booking (mudahkan penapis & audit).
				self.booking = frappe.db.get_value(
					"Booking Addon", self.booking_addon, "booking")
		elif not self.booking:
			frappe.throw("Booking is required.", title="Booking Required")

		# Satu permohonan TERBUKA (Requested) sahaja setiap booking —
		# elak pendua bila customer klik berkali-kali / dua laluan.
		# Permohonan addon dibenarkan walaupun booking lain ada permohonan
		# terbuka — skopnya order addon, bukan keseluruhan booking.
		if self.status == "Requested":
			dup_conds = {"status": "Requested", "name": ["!=", self.name or ""]}
			if self.request_type == "Addon":
				dup_conds["booking_addon"] = self.booking_addon
			else:
				dup_conds["booking"] = self.booking
				dup_conds["request_type"] = "Booking"
			open_req = frappe.db.exists("Booking Cancellation Request", dup_conds)
			if open_req:
				frappe.throw(
					"An open cancellation request already exists ({0}).".format(open_req),
					title="Duplicate Cancellation Request",
				)

		# Booking tak boleh sudah terminal — permohonan atas booking
		# Cancelled/Abandoned tidak bermakna.
		if self.status == "Requested" and self.booking:
			b_status = frappe.db.get_value("Booking", self.booking, "status")
			if b_status in ("Cancelled", "Abandoned"):
				frappe.throw(
					"This booking is already cancelled — no request is needed.",
					title="Booking Already Cancelled",
				)

		# Order addon tak boleh sudah Cancelled — tiada apa untuk dibatalkan.
		if self.status == "Requested" and self.booking_addon:
			ao_status = frappe.db.get_value("Booking Addon", self.booking_addon, "status")
			if ao_status == "Cancelled":
				frappe.throw(
					"This add-on order is already cancelled — no request is needed.",
					title="Addon Already Cancelled",
				)

	def before_insert(self):
		if not self.requested_at:
			self.requested_at = now_datetime()
		if not self.requested_by:
			self.requested_by = frappe.session.user

	def on_update(self):
		# Jejak keputusan: decided_by/date di-stamp bila status berubah
		# kepada keputusan oleh API admin (decide_cancellation_request
		# set medan ni sendiri; jaring keselamatan bila admin edit Desk).
		terminal = ("Approved", "Rejected", "Withdrawn", "Closed")
		if self.status in terminal and not self.decision_date:
			self.db_set("decision_date", now_datetime(), update_modified=False)
