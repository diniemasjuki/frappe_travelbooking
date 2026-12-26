# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

"""Travel Date — entiti induk hierarki ERD:
Trip >> Travel Date >> Packages (Package Offer) >> (Room Category × Age) + components.

SATU travel date = SATU tarikh pergi bagi sebuah trip:
- banyak pakej (offer) dijual atas tarikh ini;
- trip cruise: TEPAT SATU Trip Cruise Schedule — maklumat sailing/ship/port
  disinkron turun kepada SEMUA offer anak (field tarikh offer = salinan,
  consumer lama seperti katalog web & job status terus berjalan tanpa
  refactor);
- kabin ialah aset fizikal sailing: availabiliti rooming dikongsi melalui
  kolam cabin_rates schedule ini (allotment kontrak − occupancy live
  Booking Reservation) — sama untuk semua pakej sailing itu.

Cutover F5: Travel Date ialah anchor TUNGGAL tempahan (Booking.travel_date /
Booking Reservation.travel_date). Anchor legacy Trip Group Date telah
dihapuskan. [BUANG Nov 2026] shadow TGD (_ensure_shadow_tgd_values /
backfill_shadow_tgds) — rantaian legacy tidak lagi wujud."""

import frappe
from frappe import _
from frappe.model.document import Document
from frappe.utils import cint, getdate, nowdate


# Medan yang DISINKRON turun ke setiap Package Offer anak.
# trip disertakan supaya offer sentiasa memegang rujukan Trip yang
# diwarisi daripada Travel Date (satu sumber kebenaran).
SYNC_FIELDS = (
	"trip", "trip_category", "departure_date", "return_date", "days_before_closure",
	"total_days", "total_nights",
	"sailing_start", "sailing_end", "ship_name", "ship_code",
	"embarkation_port", "disembarkation_port", "cruise_schedule",
)


class TravelDate(Document):
	# begin: auto-generated types
	# This code is auto-generated. Do not modify anything in this block.

	from typing import TYPE_CHECKING

	if TYPE_CHECKING:
		from frappe.types import DF
		from travel_booking.module_travel_booking.doctype.trip_itinerary.trip_itinerary import TripItinerary

		batch: DF.Link | None
		cruise_schedule: DF.Link | None
		days_before_closure: DF.Int
		departure_date: DF.Date
		description: DF.SmallText | None
		destination: DF.Data | None
		disembarkation_port: DF.Data | None
		embarkation_port: DF.Data | None
		is_a_cruise_trip: DF.Check
		is_cruise_only: DF.Check
		itinerary: DF.Table[TripItinerary]
		naming_series: DF.Literal["TD-.YYYY.-.####"]
		overwrite_itinerary: DF.Check
		return_date: DF.Date | None
		sailing_end: DF.Date | None
		sailing_start: DF.Date | None
		ship_code: DF.Data | None
		ship_name: DF.Data | None
		status: DF.Literal["Active", "Running", "Completed", "Cancelled"]
		status_editorial: DF.Literal["Draft", "Active", "Cancelled"]
		total_days: DF.Int
		total_nights: DF.Int
		travel_date_name: DF.Data | None
		trip: DF.Link
		trip_category: DF.Link | None
		trip_name: DF.Data | None
	# end: auto-generated types

	_DOCTYPE_NAME = "Travel Date"

	def validate(self):
		if self.return_date and self.departure_date \
				and self.return_date < self.departure_date:
			frappe.throw(_("Return Date cannot be before Departure Date."))

		# [Nov 2026] days_before_closure wajib berangka (kolum NOT NULL) —
		# ciptaan API/wizard tanpa medan ini → 0 (tiada closure), elak
		# IntegrityError NULL pada insert.
		if self.days_before_closure is None:
			self.days_before_closure = 0

		# [Nov 2026] total_days/total_nights — auto kira bila kosong/0
		# daripada Departure/Return (formula TGD trip_group_date.validate:
		# nights = date_diff, days = nights + 1; trip same-day → 1 hari
		# 0 malam). Nilai eksplisit bukan sifar dihormati (override).
		# Kolum NOT NULL — ciptaan tanpa tarikh → 0 (elak IntegrityError).
		if self.departure_date and self.return_date:
			nights = frappe.utils.date_diff(
				self.return_date, self.departure_date)
			if not cint(self.total_nights):
				self.total_nights = nights
			if not cint(self.total_days):
				self.total_days = nights + 1
		elif self.total_days is None or self.total_nights is None:
			self.total_days = cint(self.total_days)
			self.total_nights = cint(self.total_nights)

		# Warisi sifat cruise daripada Trip — satu sumber kebenaran.
		# fetch_from hanya berkesan pada form Desk; ciptaan server-side
		# (API package_admin, patch v48) diliputi di sini. Readonly di UI.
		self.is_a_cruise_trip = cint(
			frappe.db.get_value("Trip", self.trip, "is_a_cruise_trip"))

		# Trip cruise WAJIB ada cruise schedule — tarikh tanpa schedule tak
		# boleh jadi tapak pakej cruise (kabin/inventori tiada sumber).
		if self.cruise_schedule:
			self._sync_from_schedule()
		elif self.is_a_cruise_trip:
			frappe.throw(_(
				"Travel Date untuk trip cruise mesti mempunyai Cruise "
				"Schedule (satu per tarikh) — maklumat kapal & availabiliti "
				"kabin datang darinya."))

		# Nama paparan: "DD MMM YYYY : TRIP" (auto, konsisten).
		if not self.travel_date_name:
			self.travel_date_name = "{} : {}".format(
				frappe.utils.formatdate(self.departure_date, "dd MMM yyyy"),
				self.trip)

		# Status operasional awal (job harian yang mengemas kininya selepas
		# ini): tarikh depan → Active.
		if not self.status:
			self.status = "Active"

	def _sync_from_schedule(self):
		"""Tarik maklumat sailing/ship/port daripada Trip Cruise Schedule
		(corak _apply_cruise_fetch pada api/trip_manager.py — satu sumber
		kebenaran ops)."""
		sch = frappe.db.get_value(
			"Trip Cruise Schedule", self.cruise_schedule,
			["ship_name", "ship_code", "sail_start", "sail_end",
			 "port_start", "port_end"], as_dict=True)
		if not sch:
			frappe.throw(_("Cruise Schedule {0} not found.").format(
				self.cruise_schedule))
		self.ship_name = sch.ship_name or ""
		self.ship_code = sch.ship_code or ""
		self.sailing_start = sch.sail_start
		self.sailing_end = sch.sail_end
		self.embarkation_port = sch.port_start or ""
		self.disembarkation_port = sch.port_end or ""

	def on_update(self):
		self.sync_to_offers()

	def sync_to_offers(self):
		"""SYNC TURUN: medan tarikh/sailing pada SEMUA offer anak dikemas
		kini mengikut Travel Date (satu sumber). Tulis terus db.set_value
		tanpa picu hook (corak refresh_cabin_availability) — job status &
		katalog web membaca field offer dan terus nampak nilai baharu."""
		children = frappe.get_all(
			"Package Offer", filters={"travel_date": self.name}, pluck="name")
		values = {f: self.get(f) for f in SYNC_FIELDS}
		for name in children:
			frappe.db.set_value("Package Offer", name, values,
								update_modified=False)
		return len(children)

	# [BUANG Nov 2026] ensure_sailing_inventory — kolam Sailing Inventory
	# ditanggalkan (konsolidasi). Kolam kapasiti tunggal = cabin_rates
	# schedule ini (cabin_allotment kontrak − cabin_occupancy live
	# Booking Reservation via hooks sync_cabin_availability).
	# [BUANG Nov 2026] shadow TGD — anchor legacy Trip Group Date dihapuskan
	# sepenuhnya dalam cutover F5.


def _compute_travel_date_status(td) -> str:
	"""Status operasional sasaran bagi SATU Travel Date ikut tarikh hari ini.
	Cancelled kekal manual (dihormati oleh pemanggil)."""
	today = getdate(nowdate())
	departure = getdate(td.departure_date) if td.departure_date else None
	ret = getdate(td.return_date) if td.return_date else departure
	if departure and ret and today > ret:
		return "Completed"
	if departure and today >= departure:
		return "Running"
	return "Active"


def auto_update_travel_date_statuses(travel_date=None) -> int:
	"""Scheduled job (cron 00:20 — menggantikan auto_update_trip_group_statuses):
	kemas kini status operasional Travel Date ikut tarikh.
	Active (akan datang) → Running (sedang berlangsung) → Completed (tamat).
	Cancelled manual — dilangkau. Full/Closed TIDAK di sini: kapasiti dipintu
	kolam cabin_rates schedule & Package Offer (job 00:40).
	travel_date: nama tunggal (panggilan ad-hoc) — jika diberi, hanya itu
	yang disemak. Pulangkan bilangan baris dikemas kini."""
	filters = {"status": ["!=", "Cancelled"]}
	if travel_date:
		filters = {"name": travel_date, "status": ["!=", "Cancelled"]}
	rows = frappe.get_all(
		"Travel Date",
		filters=filters,
		fields=["name", "status", "departure_date", "return_date"],
	)
	updated = 0
	for td in rows:
		target = _compute_travel_date_status(td)
		if target != td.status:
			frappe.db.set_value("Travel Date", td.name, "status", target,
								update_modified=False)
			updated += 1
	if updated:
		frappe.db.commit()
	return updated
