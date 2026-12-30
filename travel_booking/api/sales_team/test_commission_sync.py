# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

"""Ujian integrasi enjin ledger komisen Sales Person (v80).

Sokongan ujian dibuat dalam transaksi ujian (di-rollback oleh runner):
node group + 2 Sales Person dalam pokok, Sales Group dengan tier lalai,
Sales Order TRAVEL-PKG 1,000 MYR dengan sales_team 60/40.

Yang disahkan: penciptaan baris Base hanya apabila SO disubmit, pecahan
peruntukan, kadar base group, snapshot group/syarikat/mata wang, amaun HQ,
idempoten, Denied atas pembatalan SO / pembuangan atribusi / pembatalan
Booking, pengecualian addon, clawback baris yang sudah dibayar, pecahan
amanah (ralat enjin tidak menghalang transaksi) dan gerbang peranan API.
"""

from unittest.mock import Mock, patch

import frappe
from frappe.tests import IntegrationTestCase
from frappe.utils import add_days, nowdate

from travel_booking.api.sales_team import commission_sync, lookup
from travel_booking.api import sales_team_admin
from travel_booking.api.sales_team._test_support import SalesTeamTestMixin
from travel_booking.api.sales_team.tiers import default_tiers
from travel_booking.api.so_helpers import _link_booking_sales_order


class SalesCommissionSyncTestCase(SalesTeamTestMixin, IntegrationTestCase):
	# ── penciptaan ──
	def test_submit_creates_base_rows_per_sales_person(self):
		so = self._make_so([(self.p1, 60), (self.p2, 40)])
		rows = self._rows(so.name)
		self.assertEqual(len(rows), 2)
		by = {r.sales_person: r for r in rows}
		self.assertEqual(by[self.p1].sales_amount, 600)
		self.assertEqual(by[self.p2].sales_amount, 400)
		# kadar base lalai 2% (Sales Group tanpa base_rate_percent)
		self.assertEqual(by[self.p1].rate_percent, 2)
		self.assertEqual(by[self.p1].commission_amount, 12)
		self.assertEqual(by[self.p2].commission_amount, 8)
		for r in rows:
			self.assertEqual(r.status, "Provisional")
			self.assertEqual(r.sales_group, self.group_name)
			self.assertEqual(r.currency, "MYR")
			self.assertEqual(r.company, so.company)
			self.assertEqual(r.fx_rate_to_hq, 1)
			self.assertEqual(r.commission_amount_hq, r.commission_amount)
			self.assertIsNone(r.period)

	def test_draft_order_creates_nothing(self):
		so = self._make_so([(self.p1, 100)], submit=False)
		self.assertEqual(self._rows(so.name), [])

	def test_resync_is_idempotent(self):
		so = self._make_so([(self.p1, 60), (self.p2, 40)])
		commission_sync.sync_from_sales_order(frappe.get_doc("Sales Order", so.name))
		self.assertEqual(len(self._rows(so.name)), 2)

	def test_group_base_rate_override(self):
		frappe.db.set_value("Sales Group", self.group_name, "base_rate_percent", 3)
		lookup.clear_lookup_cache()
		so = self._make_so([(self.p1, 100)])
		row = self._rows(so.name)[0]
		self.assertEqual(row.rate_percent, 3)
		self.assertEqual(row.commission_amount, 30)

	def test_amount_recomputed_when_order_changes(self):
		so = self._make_so([(self.p1, 60), (self.p2, 40)])
		so = frappe.get_doc("Sales Order", so.name)
		so.sales_team[0].allocated_percentage = 70  # sales_team boleh disunting
		so.sales_team[1].allocated_percentage = 30  # selepas submit (allow_on_submit)
		so.save()  # update after submit → on_update_after_submit
		by = {r.sales_person: r for r in self._rows(so.name)}
		self.assertEqual((by[self.p1].sales_amount, by[self.p1].commission_amount), (700, 14))
		self.assertEqual((by[self.p2].sales_amount, by[self.p2].commission_amount), (300, 6))

	# ── penolakan ──
	def test_cancel_order_denies_rows(self):
		so = self._make_so([(self.p1, 100)])
		so.cancel()
		row = self._rows(so.name)[0]
		self.assertEqual(row.status, "Denied")
		self.assertIn("Sales Order dibatalkan", row.notes)

	def test_removed_sales_person_is_denied(self):
		so = self._make_so([(self.p1, 60), (self.p2, 40)])
		so = frappe.get_doc("Sales Order", so.name)
		so.sales_team[0].allocated_percentage = 100
		del so.sales_team[1]
		so.save()
		by = {r.sales_person: r for r in self._rows(so.name)}
		self.assertEqual(by[self.p2].status, "Denied")
		self.assertEqual(by[self.p1].status, "Provisional")
		self.assertEqual(by[self.p1].sales_amount, 1000)

	def test_booking_cancel_with_unpaid_order_denies_rows(self):
		so = self._make_so([(self.p1, 100)])
		booking = self._make_booking(so)
		booking = frappe.get_doc("Booking", booking.name)
		booking.status = "Cancelled"
		booking.save(ignore_permissions=True)
		# Cascade sedia ada membatalkan SO belum bayar → enjin menolak melalui
		# on_cancel SO (hook Booking sampai selepas cascade).
		self.assertEqual(frappe.db.get_value("Sales Order", so.name, "docstatus"), 2)
		row = self._rows(so.name)[0]
		self.assertEqual(row.status, "Denied")

	def test_booking_cancel_with_paid_order_denies_rows(self):
		"""Skenario D1: pembatalan SELEPAS bayaran. SO berbayar DIKEKALKAN
		(refund manual) — on_cancel SO/SI tidak pernah tercetus, jadi hanya
		hook Booking yang menolak komisen."""
		so = self._make_so([(self.p1, 100)])
		booking = self._make_booking(so)
		frappe.db.set_value("Sales Order", so.name, "advance_paid", 1000, update_modified=False)
		with patch.object(frappe, "log_error"):  # cascade menulis Error Log "Refund Needed"
			booking = frappe.get_doc("Booking", booking.name)
			booking.status = "Cancelled"
			booking.save(ignore_permissions=True)
		self.assertEqual(frappe.db.get_value("Sales Order", so.name, "docstatus"), 1)
		row = self._rows(so.name)[0]
		self.assertEqual(row.status, "Denied")
		self.assertIn("Booking dibatalkan", row.notes)

	def test_cancel_paid_booking_after_payout_creates_clawback(self):
		so = self._make_so([(self.p1, 100)])
		booking = self._make_booking(so)
		row = self._rows(so.name)[0]
		frappe.db.set_value("Sales Commission", row.name, "status", "Paid", update_modified=False)
		frappe.db.set_value("Sales Order", so.name, "advance_paid", 1000, update_modified=False)
		frappe.db.set_value("Sales Commission", row.name, "booking", None, update_modified=False)
		with patch.object(frappe, "log_error"):
			booking = frappe.get_doc("Booking", booking.name)
			booking.status = "Cancelled"
			booking.save(ignore_permissions=True)
		# Baris asal kekal Paid; clawback negatif dibuat — dipilih melalui
		# REGISTRI kerana pautan booking sengaja dikosongkan.
		self.assertEqual(frappe.db.get_value("Sales Commission", row.name, "status"), "Paid")
		claw = frappe.get_all(
			"Sales Commission", filters={"reverses": row.name},
			fields=["commission_amount", "status", "commission_type"],
		)
		self.assertEqual(len(claw), 1)
		self.assertEqual((claw[0].commission_amount, claw[0].status), (-20, "Approved"))
		self.assertEqual(claw[0].commission_type, "Clawback")

	def test_booking_save_backfills_booking_link(self):
		so = self._make_so([(self.p1, 100)])
		booking = self._make_booking(so)
		# SO di-submit SEBELUM didaftar pada booking (aliran sebenar) —
		# simpanan booking yang mendaftarkannya mengisi semula pautan.
		self.assertEqual(self._rows(so.name)[0].booking, booking.name)

	def test_booking_resave_relinks_missing_booking(self):
		so = self._make_so([(self.p1, 100)])
		booking = self._make_booking(so)
		frappe.db.set_value(
			"Sales Commission", self._rows(so.name)[0].name, "booking", None,
			update_modified=False,
		)
		self.assertIsNone(self._rows(so.name)[0].booking)
		frappe.get_doc("Booking", booking.name).save(ignore_permissions=True)
		self.assertEqual(self._rows(so.name)[0].booking, booking.name)

	def test_addon_order_denied_when_disabled(self):
		# Aliran sebenar: SO di-submit DULU (baris Base tercippta), baru
		# didaftar pada booking sebagai addon. Sinkronisasi seterusnya
		# (hook SI / PE / resync) mengenalinya sebagai SO addon → ditolak.
		frappe.db.set_single_value("Sales Team Settings", "commission_on_addons", 0)
		lookup.clear_lookup_cache()
		booking = self._make_empty_booking()
		so = self._make_so([(self.p1, 100)])
		self.assertEqual(len(self._rows(so.name)), 1)
		_link_booking_sales_order(booking.name, so.name, "Addon")
		commission_sync.sync_from_sales_order(frappe.get_doc("Sales Order", so.name))
		rows = self._rows(so.name)
		self.assertEqual(rows[0].status, "Denied")
		self.assertIn("addon", rows[0].notes)

	def test_addon_order_kept_when_enabled(self):
		frappe.db.set_single_value("Sales Team Settings", "commission_on_addons", 1)
		lookup.clear_lookup_cache()
		booking = self._make_empty_booking()
		so = self._make_so([(self.p1, 100)])
		_link_booking_sales_order(booking.name, so.name, "Addon")
		commission_sync.sync_from_sales_order(frappe.get_doc("Sales Order", so.name))
		rows = self._rows(so.name)
		self.assertEqual(len(rows), 1)
		self.assertEqual(rows[0].status, "Provisional")
		frappe.db.set_single_value("Sales Team Settings", "commission_on_addons", 0)

	# ── status daripada invois ──
	def test_unpaid_invoices_stay_provisional(self):
		so = self._make_so([(self.p1, 100)])
		with patch.object(commission_sync, "_order_invoices",
			return_value=[self._invoice("SI-1", "Unpaid", 1000)]):
			self.assertEqual(commission_sync.resolve_order_status(so.name), "Provisional")

	def test_paid_deposit_alone_is_not_approved(self):
		so = self._make_so([(self.p1, 100)])
		with patch.object(commission_sync, "_order_invoices",
			return_value=[self._invoice("SI-1", "Paid", 200)]):
			self.assertEqual(commission_sync.resolve_order_status(so.name), "Provisional")

	def test_all_paid_and_covering_is_approved(self):
		so = self._make_so([(self.p1, 100)])
		invoices = [self._invoice("SI-1", "Paid", 200), self._invoice("SI-2", "Paid", 800)]
		with patch.object(commission_sync, "_order_invoices", return_value=invoices):
			commission_sync._sync_order_status(so.name)
		rows = self._rows(so.name)
		self.assertEqual(rows[0].status, "Approved")
		self.assertEqual(rows[0].period, nowdate()[:7])
		children = frappe.get_all(
			"Sales Commission Invoice",
			filters={"parent": rows[0].name},
			pluck="sales_invoice",
		)
		self.assertEqual(sorted(children), ["SI-1", "SI-2"])

	def test_return_invoice_denies(self):
		so = self._make_so([(self.p1, 100)])
		with patch.object(commission_sync, "_order_invoices",
			return_value=[self._invoice("SI-1", "Paid", 1000), self._invoice("SI-R", "Return", -100, 1)]):
			self.assertEqual(commission_sync.resolve_order_status(so.name), "Denied")

	# ── syarikat pembayar & clawback ──
	def test_paying_company_from_custom_field(self):
		company = frappe.defaults.get_global_default("company")
		meta = frappe.get_meta("Sales Person")
		self.assertTrue(meta.has_field("custom_paying_company"), "custom field belum diselaraskan")
		frappe.db.set_value("Sales Person", self.p2, "custom_paying_company", company)
		company_out, currency_out = lookup.resolve_paying_company(self.p2)
		self.assertEqual(company_out, company)
		self.assertEqual(currency_out, frappe.db.get_value("Company", company, "default_currency"))

	def test_clawback_for_paid_row(self):
		so = self._make_so([(self.p1, 100)])
		row = frappe.db.get_value(
			"Sales Commission", self._rows(so.name)[0].name, ["name", "status", "notes",
				"currency", "sales_amount", "commission_amount", "period"], as_dict=True)
		frappe.db.set_value("Sales Commission", row.name, "status", "Paid")
		row.status = "Paid"
		commission_sync._apply_status(row, commission_sync.STATUS_DENIED, "test")
		# Baris asal kekal Paid; clawback negatif dicipta.
		self.assertEqual(frappe.db.get_value("Sales Commission", row.name, "status"), "Paid")
		claw = frappe.get_all(
			"Sales Commission",
			filters={"reverses": row.name},
			fields=["name", "commission_amount", "status", "commission_type", "is_reversal"],
		)
		self.assertEqual(len(claw), 1)
		self.assertEqual(claw[0].commission_amount, -20)
		self.assertEqual(claw[0].status, "Approved")
		self.assertEqual(claw[0].commission_type, "Clawback")
		# Idempoten
		commission_sync._apply_status(row, commission_sync.STATUS_DENIED, "test")
		self.assertEqual(len(frappe.get_all("Sales Commission", filters={"reverses": row.name})), 1)

	# ── pecahan amanah ──
	def test_engine_failure_never_blocks_transaction(self):
		so = self._make_so([(self.p1, 100)], submit=False)
		so.submit()
		log = Mock()
		# Error Log Frappe v17 disimpan dalam SQLite log berasingan — semak
		# pemanggilan log_error, bukan jadual MariaDB.
		with patch.object(commission_sync, "_sync_order_status",
			side_effect=RuntimeError("boom")), patch.object(commission_sync.frappe, "log_error", log):
			# Tidak melempar — ralat dilog, transaksi utama terselamat.
			commission_sync.sync_from_sales_order(frappe.get_doc("Sales Order", so.name))
		self.assertEqual(log.call_count, 1)
		self.assertTrue(log.call_args.kwargs["title"].startswith("Sales Team sync"))

	# ── kiraan aktiviti direktori (pariti halaman prestasi lama) ──
	def test_directory_counts_activity_from_orders_not_ledger(self):
		so = self._make_so([(self.p1, 100)])
		booking = self._make_booking(so)
		frappe.db.set_value("Customer", self.customer, "custom_sales_person", self.p1)
		# Ledger dikosongkan — kiraan mesti kekal (sumber: SO + registri Booking).
		frappe.db.delete("Sales Commission", {"sales_order": so.name})
		keys = ("bookings_ytd", "sales_orders_ytd", "bookings_total", "sales_orders_total",
			"customers_owned")

		def counts():
			rows = sales_team_admin.get_sales_persons(sales_group=self.group_name)["rows"]
			return {r["name"]: [r[k] for k in keys] for r in rows}

		self.assertEqual(counts()[self.p1], [1, 1, 1, 1, 1])
		# rakan dalam group yang sama tetapi TIDAK pada sales team SO → kosong.
		self.assertEqual(counts()[self.p2], [0, 0, 0, 0, 0])
		detail = sales_team_admin.get_sales_person(self.p1)
		self.assertEqual([detail[k] for k in ("bookings_ytd", "sales_orders_ytd",
			"customers_owned")], [1, 1, 1])

		# Booking batal bukan jualan — kiraan tempahan turut tetapi order kekal.
		frappe.db.set_value("Booking", booking.name, "status", "Cancelled")
		self.assertEqual(counts()[self.p1], [0, 1, 0, 1, 1])


class SalesTeamAdminAccessTestCase(IntegrationTestCase):
	def test_guest_cannot_read_directory(self):
		frappe.set_user("Guest")
		self.assertRaises(frappe.PermissionError, sales_team_admin.get_sales_groups)
		frappe.set_user("Administrator")

	def test_admin_reads_directory(self):
		frappe.set_user("Administrator")
		data = sales_team_admin.get_sales_groups()
		self.assertIn("rows", data)
		self.assertEqual(data["evaluation_currency"], "MYR")

	def test_default_tiers_seeded_in_overview(self):
		frappe.set_user("Administrator")
		overview = sales_team_admin.get_sales_team_overview()
		self.assertEqual([t["rate_percent"] for t in overview["default_tiers"]], [2, 3, 4])


class SalesTeamAdminApiTestCase(IntegrationTestCase):
	"""API admin — laluan tulis yang dahulu hanya disemak melalui ujian asap:
	penanda node auto-created, penamaan semula group yang SELAMAT (tidak
	pernah menukar nama node pokok sedia ada milik pengguna), direktori ahli
	group, dan maklumat tier pada profil."""

	def setUp(self):
		super().setUp()
		frappe.set_user("Administrator")
		lookup.clear_lookup_cache()
		self.tag = frappe.utils.random_string(6).upper()
		self.existing_node = self._person(f"ST Existing Node {self.tag}", is_group=1, parent="Sales Team")
		self.member = self._person(f"ST Member {self.tag}", parent=self.existing_node)
		self.payload = {
			"group_name": f"ST Api Group {self.tag}", "status": "Active",
			"head_of_sales": self.member, "head_bonus_percent": 4,
			"tiers": default_tiers(),
		}

	def tearDown(self):
		frappe.set_user("Administrator")
		lookup.clear_lookup_cache()
		super().tearDown()

	def _person(self, name, is_group=0, parent=None):
		doc = frappe.get_doc({"doctype": "Sales Person", "sales_person_name": name,
			"is_group": is_group, "enabled": 1})
		if parent:
			doc.parent_sales_person = parent
		doc.insert(ignore_permissions=True)
		return doc.name

	def test_new_group_document_is_detected_without_is_new(self):
		# Frappe v17: get_doc({...}).is_new() == False — API mesti menganggap
		# dokumen tanpa nama sebagai baharu (group_name mesti tersimpan).
		# Node auto-created masih KOSONG → HoS mesti ditinggalkan kosong
		# (HoS mesti ahli group — ditetapkan selepas ahli ditambah).
		res = sales_team_admin.save_sales_group({**self.payload, "head_of_sales": "",
			"create_node": True, "node_parent": "Sales Team"})
		group = frappe.get_doc("Sales Group", res["name"])
		self.assertEqual(group.group_name, self.payload["group_name"])
		self.assertEqual(group.node_auto_created, 1)
		self.assertEqual(group.sales_person_node, group.name)
		self.assertIsNone(group.head_of_sales)

	def test_group_on_existing_node_is_not_flagged_auto_created(self):
		res = sales_team_admin.save_sales_group({**self.payload,
			"sales_person_node": self.existing_node})
		group = frappe.get_doc("Sales Group", res["name"])
		self.assertEqual(group.node_auto_created, 0)
		self.assertEqual(group.sales_person_node, self.existing_node)

	def test_rename_never_renames_a_users_existing_node(self):
		"""Kes sebenar daripada ujian GUI: group dinamakan semula supaya SAMA
		dengan nodenya sendiri (node sedia ada), kemudian dinamakan lagi —
		node pengguna mesti kekal utuh."""
		res = sales_team_admin.save_sales_group({**self.payload,
			"sales_person_node": self.existing_node})
		# 1) nama group = nama node sedia ada (dibenarkan)
		sales_team_admin.save_sales_group({"name": res["name"],
			"group_name": self.existing_node, "sales_person_node": self.existing_node})
		# 2) nama group ditukar lagi — node TIDAK boleh ikut.
		res2 = sales_team_admin.save_sales_group({"name": self.existing_node,
			"group_name": f"ST Renamed {self.tag}", "sales_person_node": self.existing_node})
		self.assertEqual(res2["name"], f"ST Renamed {self.tag}")
		self.assertTrue(frappe.db.exists("Sales Person", self.existing_node))
		self.assertEqual(res2["sales_person_node"], self.existing_node)
		self.assertEqual(frappe.db.get_value("Sales Person", self.member, "parent_sales_person"),
			self.existing_node)

	def test_rename_renames_only_the_auto_created_node(self):
		res = sales_team_admin.save_sales_group({**self.payload, "head_of_sales": "",
			"create_node": True, "node_parent": "Sales Team"})
		new_name = f"ST Renamed Auto {self.tag}"
		res2 = sales_team_admin.save_sales_group({"name": res["name"], "group_name": new_name,
			"sales_person_node": res["sales_person_node"]})
		self.assertEqual(res2["name"], new_name)
		self.assertEqual(res2["sales_person_node"], new_name)
		self.assertFalse(frappe.db.exists("Sales Person", res["name"]))

	def test_rename_to_existing_sales_person_name_is_blocked_for_auto_node(self):
		res = sales_team_admin.save_sales_group({**self.payload, "head_of_sales": "",
			"create_node": True, "node_parent": "Sales Team"})
		self.assertRaises(frappe.ValidationError, sales_team_admin.save_sales_group,
			{"name": res["name"], "group_name": self.existing_node,
			 "sales_person_node": res["sales_person_node"]})
		self.assertTrue(frappe.db.exists("Sales Group", res["name"]))

	def test_directory_lists_members_of_a_group(self):
		res = sales_team_admin.save_sales_group({**self.payload,
			"sales_person_node": self.existing_node})
		rows = sales_team_admin.get_sales_persons(sales_group=res["name"])["rows"]
		self.assertEqual([r["name"] for r in rows], [self.member])
		self.assertEqual(rows[0]["sales_group_name"], self.payload["group_name"])
		self.assertEqual(rows[0]["tier_rate"], 2)

	def test_person_detail_carries_tier_rate(self):
		sales_team_admin.save_sales_group({**self.payload, "sales_person_node": self.existing_node})
		detail = sales_team_admin.get_sales_person(self.member)
		self.assertEqual(detail["sales_group_name"] if "sales_group_name" in detail
			else frappe.db.get_value("Sales Group", detail["sales_group"], "group_name"),
			self.payload["group_name"])
		self.assertEqual(detail["tier_rate"], 2)
		self.assertEqual(detail["heads_of"], [self.payload["group_name"]])
