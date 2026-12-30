# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

"""Integration tests — link / tukar / unlink Traveller pada slot Booking
Reservation (endpoint manage_trip_booking, tab Travellers travel-manager).

Kes yang dilindungi (keputusan reka bentuk Dis 2026):
- Gate bacaan: Guest ditolak pada ketiga-tiga endpoint (PII traveller).
- Gate status booking: HANYA Accepted / Processing dibenarkan — Pending /
  Confirmed / Completed / Cancelled ditolak; slot Cancelled ditolak.
- Link berjaya: slot membawa traveller, document_status mencerminkan
  status Traveller (sync_document_status), Comment audit pada reservation
  DAN traveller.
- Guard konflik: traveller yang sama pada slot lain dalam booking yang
  sama ditolak (cermin guard portal).
- Tukar: tanpa replace → needs_confirmation TANPA tulisan; replace=1 →
  swap + audit "replacing".
- Unlink: link, document_status DAN snapshot fetch_from traveller_*
  dikosongkan (slot kosong tak kekal papar PII lama); rekod Traveller
  TIDAK dipadam; unlink berulang ditolak.
- Carian: search_linkable_travellers memulangkan profil + bendera
  same_customer (booking tanpa customer → segalanya same).

Fixture minimum (corak test_portal_traveller_save): Booking + Booking
Reservation kosong + Traveller (first/last/ic). Notification Traveller
dilumpuhkan sepanjang test supaya tiada emel ujian. Endpoint tidak
melakukan db.commit(), jadi isolasi transaksi IntegrationTestCase cukup.
"""

import frappe
from frappe.tests import IntegrationTestCase
from frappe.utils import now_datetime

from travel_booking.api import manage_trip_booking as mtb


class SlotTravellerLinkTestCase(IntegrationTestCase):
	"""Fixture minimum per test — booking Accepted + dua slot kosong."""

	def setUp(self):
		super().setUp()
		frappe.set_user("Administrator")
		ts = now_datetime().strftime("%H%M%S%f")

		# Lumpuhkan notification Traveller sepanjang test (dipulihkan oleh
		# cleanup; rollback transaksi membuang perubahan selepas test).
		self._notif_states = {
			n.name: n.enabled
			for n in frappe.get_all(
				"Notification",
				filters={"document_type": "Traveller"},
				fields=["name", "enabled"],
			)
		}
		for name, enabled in self._notif_states.items():
			if enabled:
				frappe.db.set_value("Notification", name, "enabled", 0)

		self._ts = ts
		self._travellers = []
		bk = frappe.get_doc(
			{
				"doctype": "Booking",
				"naming_series": "BK.26.10",
				"booking_number": "STL-" + ts,
				"status": "Accepted",
			}
		).insert(ignore_permissions=True)
		self.booking = bk.name
		self.slot1 = (
			frappe.get_doc(
				{
					"doctype": "Booking Reservation",
					"naming_series": "." + bk.name + ".-.#",
					"booking": bk.name,
				}
			)
			.insert(ignore_permissions=True)
			.name
		)
		self.slot2 = (
			frappe.get_doc(
				{
					"doctype": "Booking Reservation",
					"naming_series": "." + bk.name + ".-.#",
					"booking": bk.name,
				}
			)
			.insert(ignore_permissions=True)
			.name
		)
		self.addCleanup(self._cleanup)

	def _cleanup(self):
		for tvl in self._travellers:
			if not frappe.db.exists("Traveller", tvl):
				continue
			frappe.db.delete("Comment", {"reference_doctype": "Traveller", "reference_name": tvl})
			frappe.delete_doc("Traveller", tvl, ignore_permissions=True, force=True)
		frappe.db.delete(
			"Comment",
			{
				"reference_doctype": "Booking Reservation",
				"reference_name": ["in", [self.slot1, self.slot2]],
			},
		)
		for name, enabled in self._notif_states.items():
			frappe.db.set_value("Notification", name, "enabled", enabled)

	def _make_traveller(self, first="Ujianfirst", last="Ujianlast"):
		self._ts = str(int(self._ts) + 1)
		ic = "RC" + self._ts
		tvl = frappe.get_doc(
			{
				"doctype": "Traveller",
				"first_name": first,
				"last_name": last,
				"ic_number": ic,
			}
		).insert(ignore_permissions=True)
		self._travellers.append(tvl.name)
		return tvl

	def _set_booking_status(self, status):
		frappe.db.set_value("Booking", self.booking, "status", status)

	# ── Gate bacaan ──────────────────────────────────────────────────

	def test_guest_rejected(self):
		frappe.set_user("Guest")
		with self.assertRaises(frappe.PermissionError):
			mtb.search_linkable_travellers()
		with self.assertRaises(frappe.PermissionError):
			mtb.link_reservation_traveller(reservation=self.slot1, traveller="X")
		with self.assertRaises(frappe.PermissionError):
			mtb.unlink_reservation_traveller(reservation=self.slot1)

	# ── Gate status booking ──────────────────────────────────────────

	def test_status_gate_blocks_disallowed_statuses(self):
		tvl = self._make_traveller()
		for status in ("Pending", "Confirmed", "Completed", "Cancelled"):
			self._set_booking_status(status)
			with self.assertRaises(frappe.ValidationError):
				mtb.link_reservation_traveller(reservation=self.slot1, traveller=tvl.name)

	def test_cancelled_slot_blocked(self):
		tvl = self._make_traveller()
		frappe.db.set_value("Booking Reservation", self.slot1, "status", "Cancelled")
		with self.assertRaises(frappe.ValidationError):
			mtb.link_reservation_traveller(reservation=self.slot1, traveller=tvl.name)

	# ── Link berjaya + audit ─────────────────────────────────────────

	def test_link_success_mirrors_status_and_audits(self):
		tvl = self._make_traveller()
		out = mtb.link_reservation_traveller(reservation=self.slot1, traveller=tvl.name)
		self.assertEqual(out["traveller"], tvl.name)
		self.assertFalse(out.get("cross_customer"))
		# document_status mencerminkan status Traveller (sync_document_status).
		tvl_status = frappe.db.get_value("Traveller", tvl.name, "status")
		self.assertEqual(out["document_status"], tvl_status or "")
		self.assertEqual(frappe.db.get_value("Booking Reservation", self.slot1, "traveller"), tvl.name)
		# Snapshot fetch_from segar selepas save penuh.
		self.assertEqual(
			frappe.db.get_value("Booking Reservation", self.slot1, "traveller_full_name"),
			frappe.db.get_value("Traveller", tvl.name, "full_name"),
		)
		# Comment audit pada reservation DAN traveller.
		self.assertTrue(
			frappe.db.exists(
				"Comment",
				{
					"comment_type": "Info",
					"reference_doctype": "Booking Reservation",
					"reference_name": self.slot1,
				},
			)
		)
		self.assertTrue(
			frappe.db.exists(
				"Comment",
				{
					"comment_type": "Info",
					"reference_doctype": "Traveller",
					"reference_name": tvl.name,
				},
			)
		)

	def test_conflict_same_traveller_second_slot_rejected(self):
		tvl = self._make_traveller()
		mtb.link_reservation_traveller(reservation=self.slot1, traveller=tvl.name)
		with self.assertRaises(frappe.ValidationError):
			mtb.link_reservation_traveller(reservation=self.slot2, traveller=tvl.name)

	# ── Tukar (reassign) ─────────────────────────────────────────────

	def test_replace_requires_confirmation_then_swaps(self):
		tvl1 = self._make_traveller(first="Firstone")
		tvl2 = self._make_traveller(first="Secondone")
		mtb.link_reservation_traveller(reservation=self.slot1, traveller=tvl1.name)

		# Tanpa replace — needs_confirmation TANPA sebarang tulisan.
		out = mtb.link_reservation_traveller(reservation=self.slot1, traveller=tvl2.name)
		self.assertTrue(out.get("needs_confirmation"))
		self.assertEqual(out["current"]["traveller"], tvl1.name)
		self.assertEqual(frappe.db.get_value("Booking Reservation", self.slot1, "traveller"), tvl1.name)

		# Dengan replace=1 — swap + audit menyatakan penggantian.
		out = mtb.link_reservation_traveller(reservation=self.slot1, traveller=tvl2.name, replace=1)
		self.assertEqual(out["traveller"], tvl2.name)
		self.assertEqual(out["previous_traveller"], tvl1.name)
		comment = frappe.db.get_value(
			"Comment",
			{"reference_doctype": "Booking Reservation", "reference_name": self.slot1},
			"content",
		)
		self.assertIn(tvl1.name, comment or "")
		# document_status menarik status traveller BAHARU, bukan lama.
		self.assertEqual(out["document_status"], frappe.db.get_value("Traveller", tvl2.name, "status") or "")

	def test_link_same_traveller_is_noop(self):
		tvl = self._make_traveller()
		mtb.link_reservation_traveller(reservation=self.slot1, traveller=tvl.name)
		out = mtb.link_reservation_traveller(reservation=self.slot1, traveller=tvl.name)
		self.assertTrue(out.get("unchanged"))

	# ── Unlink ───────────────────────────────────────────────────────

	def test_unlink_clears_link_mirror_and_snapshots(self):
		tvl = self._make_traveller()
		mtb.link_reservation_traveller(reservation=self.slot1, traveller=tvl.name)
		self.assertTrue(frappe.db.get_value("Booking Reservation", self.slot1, "traveller_full_name"))

		out = mtb.unlink_reservation_traveller(reservation=self.slot1)
		self.assertEqual(out["previous_traveller"], tvl.name)
		res = frappe.db.get_value(
			"Booking Reservation",
			self.slot1,
			["traveller", "document_status", "traveller_full_name", "traveller_ic", "traveller_passportno"],
			as_dict=True,
		)
		self.assertEqual(res.traveller, "")
		self.assertEqual(res.document_status, "")
		self.assertEqual(res.traveller_full_name, "")
		self.assertEqual(res.traveller_ic, "")
		# Rekod Traveller TIDAK dipadam.
		self.assertTrue(frappe.db.exists("Traveller", tvl.name))
		# Unlink berulang — slot sudah kosong.
		with self.assertRaises(frappe.ValidationError):
			mtb.unlink_reservation_traveller(reservation=self.slot1)

	# ── Carian ───────────────────────────────────────────────────────

	def test_search_finds_traveller_and_flags(self):
		tvl = self._make_traveller(first="Searchme")
		out = mtb.search_linkable_travellers(search=tvl.name, booking=self.booking)
		names = [r["name"] for r in out["rows"]]
		self.assertIn(tvl.name, names)
		# Booking tanpa customer — tiada konteks cross-customer → same.
		row = next(r for r in out["rows"] if r["name"] == tvl.name)
		self.assertTrue(row["same_customer"])
