# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

"""Travel Batch — sekumpulan tarikh pergi (Travel Date) yang diurus
sebagai SATU batch:

- kadangkala digabung menjadi satu pergi fizikal (batch_mode Merged
  Departure) — tetamu semua tarikh ahli berlayar/berjalan bersama,
  krew & bilik dikongsi;
- kadangkala sekadar kumpulan pentadbiran (Admin Grouping) — tarikh
  berpisah tetapi diurus bersama (krew berputar, pelaporan gabungan).

Anchor keahlian = Travel Date (universal: setiap Booking membawa
travel_date). Semua fitur skop-batch (senarai booking, traveller,
rooming, penerbangan, addon, padanan roommate, krew) berpaut pada
senarai Travel Date ahli melalui API batch_manager.

Cutover F5: anchor legacy Trip Group Date telah dihapuskan —
_sync_reverse_links kini hanya menulis Travel Date.batch."""

import frappe
from frappe import _
from frappe.model.document import Document
from frappe.utils import date_diff, getdate, nowdate


class TravelBatch(Document):
	# begin: auto-generated types
	# This code is auto-generated. Do not modify anything in this block.

	from typing import TYPE_CHECKING

	if TYPE_CHECKING:
		from frappe.types import DF
		from travel_booking.module_trip_management.doctype.travel_batch_member.travel_batch_member import TravelBatchMember

		batch_mode: DF.Literal["Merged Departure", "Admin Grouping"]
		batch_name: DF.Data | None
		end_date: DF.Date | None
		members: DF.Table[TravelBatchMember]
		naming_series: DF.Literal["BT-.YYYY.-.####"]
		notes: DF.SmallText | None
		start_date: DF.Date | None
		status: DF.Literal["Planned", "Active", "Completed", "Cancelled"]
	# end: auto-generated types

	_DOCTYPE_NAME = "Travel Batch"

	def validate(self):
		self.validate_members()
		self._sync_reverse_links()
		self.update_date_window()

	def validate_members(self):
		"""Setiap baris ahli mesti ada anchor Travel Date; tiada duplikasi."""
		seen = set()
		for row in self.members:
			if not row.travel_date:
				frappe.throw(_(
					"Row #{0}: Travel Date is required for every batch "
					"member.").format(row.idx))
			if row.travel_date in seen:
				frappe.throw(_(
					"Travel Date {0} appears more than once in this "
					"batch.").format(row.travel_date))
			seen.add(row.travel_date)

	def update_date_window(self):
		"""Julat batch = pergi terawal hingga pulang paling lewat antara
		ahli (auto pada setiap simpan; kapasiti kekal paparan-sahaja)."""
		self.start_date = None
		self.end_date = None
		if not self.members:
			return
		rows = frappe.get_all(
			"Travel Date",
			filters={"name": ["in", [m.travel_date for m in self.members]]},
			fields=["departure_date", "return_date"],
			as_list=True,
		)
		departures = [r[0] for r in rows if r[0]]
		returns = [r[1] or r[0] for r in rows if r[0]]
		if departures:
			self.start_date = min(departures)
		if returns:
			self.end_date = max(returns)

	def _sync_reverse_links(self):
		"""Pautan balik Travel Date.batch sentiasa konsisten dengan senarai
		ahli (satu sumber kebenaran = jadual anak).

		Corak db.set_value tanpa picu hook — sama seperti
		TravelDate.sync_to_offers; ahli yang dikeluarkan dibersihkan."""
		member_travel_dates = [m.travel_date for m in self.members if m.travel_date]

		if member_travel_dates:
			frappe.db.set_value(
				"Travel Date",
				{"name": ["in", member_travel_dates]},
				"batch", self.name, update_modified=False)
		stale_tds = frappe.get_all(
			"Travel Date",
			filters={"batch": self.name,
					 "name": ["not in", member_travel_dates or [""]]},
			pluck="name")
		if stale_tds:
			frappe.db.set_value(
				"Travel Date", {"name": ["in", stale_tds]},
				"batch", "", update_modified=False)

	def on_trash(self):
		"""Batch dipadam → lepaskan semua pautan balik ahli."""
		frappe.db.set_value(
			"Travel Date", {"batch": self.name},
			"batch", "", update_modified=False)


# ── Helper modul (API / scheduler) ─────────────────────────────────

def get_member_travel_dates(batch: str) -> list:
	"""Senarai nama Travel Date ahli batch (susun ikut departure)."""
	return frappe.get_all(
		"Travel Batch Member",
		filters={"parent": batch, "parenttype": "Travel Batch"},
		pluck="travel_date",
		order_by="departure_date asc",
	) or []


def auto_update_batch_statuses() -> dict:
	"""Job harian (cron 00:30, selepas job status Travel Date 00:20):
	- batch dengan tarikh mula sudah berlalu → Active;
	- SEMUA ahli Completed/Cancelled → Completed.
	Status ahli dibaca LIVE daripada Travel Date.status (bukan snapshot
	fetch baris ahli). Cancelled kekal manual. Pulangkan kiraan peralihan."""
	today = getdate(nowdate())
	out = {"activated": 0, "completed": 0, "checked": 0}
	for b in frappe.get_all(
			"Travel Batch",
			filters={"status": ["in", ("Planned", "Active")]},
			fields=["name", "status", "start_date"]):
		out["checked"] += 1
		member_tds = get_member_travel_dates(b.name)
		member_statuses = [
			s for s in frappe.get_all(
				"Travel Date",
				filters={"name": ["in", member_tds or [""]]},
				pluck="status",
			)
		]
		if member_tds and member_statuses and all(
				s in ("Completed", "Cancelled") for s in member_statuses):
			frappe.db.set_value("Travel Batch", b.name, "status", "Completed")
			out["completed"] += 1
		elif b.start_date and getdate(b.start_date) <= today and b.status == "Planned":
			frappe.db.set_value("Travel Batch", b.name, "status", "Active")
			out["activated"] += 1
	return out
