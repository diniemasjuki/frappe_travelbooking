# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

"""Ujian integrasi bagi kemaskini portal /booknow (Items 1–10):
  - Item 1: Split payment (amaun < deposit diterima) & maklumat Payment Term
  - Item 3: Consultant (Sales Person) & Sales Partner Booking → SO → SI
  - Item 4: Warisan Package Offer.trip_category daripada Travel Date
  - Item 5 & 6: Aliran /manual-payment, Mode of Payment, tarikh transaksi wajib
  - Item 7: convert_booking_to_held()
  - Item 8: get_wizard_confirmation() pulangkan departure/return & total_rooms
  - Item 9: Terms & Conditions (tc_name & terms) pada SO & SI
  - Item 10: Auto Proforma Invoice (PDF + T&C) & cancel cascade sebelum batal SO
"""

import frappe
from frappe.tests import IntegrationTestCase
from frappe.utils import add_days, today

from travel_booking.api.pricing import get_payment_settings, get_wizard_confirmation
from travel_booking.api.so_helpers import (
	_cancel_proformas_for_so,
	_generate_proforma_for_so,
	_maybe_auto_invoice_so,
	_resolve_manual_paid_to_account,
	_terms_payload_for,
)


class TestBooknowEnhancements(IntegrationTestCase):
	def test_01_payment_settings_and_manual_methods(self):
		"""Item 1 & 6: get_payment_settings pulangkan payment term & 4 kaedah manual."""
		s = get_payment_settings()
		self.assertIn("default_final_payment_days", s)
		self.assertIn("hold_expiry_hours", s)
		self.assertIn("manual_payment_methods", s)
		modes = [m["mode_of_payment"] for m in s["manual_payment_methods"]]
		for expected in ("Bank Transfer", "Cash", "Card Terminal", "Other"):
			self.assertIn(expected, modes)
			self.assertTrue(frappe.db.exists("Mode of Payment", expected))

		company = frappe.get_all("Company", limit=1)[0].name
		bank_acc = _resolve_manual_paid_to_account(company, "MYR", "Bank Transfer")
		cash_acc = _resolve_manual_paid_to_account(company, "MYR", "Cash")
		self.assertTrue(bank_acc, "Bank Transfer harus resolve akaun paid_to")
		self.assertTrue(cash_acc, "Cash harus resolve akaun paid_to")

	def test_02_package_offer_inherits_trip_category(self):
		"""Item 4: Package Offer mewarisi trip_category daripada Travel Date."""
		offers = frappe.get_all(
			"Package Offer",
			filters={"travel_date": ["is", "set"]},
			fields=["name", "travel_date", "trip_category"],
			limit=10,
		)
		for o in offers:
			td_cat = frappe.db.get_value("Travel Date", o.travel_date, "trip_category")
			if td_cat:
				self.assertEqual(
					o.trip_category, td_cat,
					f"Offer {o.name} mesti warisi trip_category={td_cat} dari {o.travel_date}",
				)

	def test_03_terms_sales_team_proforma_and_cancel_cascade(self):
		"""Item 3, 9 & 10: SO membawa T&C + Sales Team + Sales Partner, Proforma
		Invoice dijana dengan PDF & dibatalkan bersih sebelum SO dibatalkan."""
		from travel_booking.api.constants import TRAVEL_ITEM_CODE

		if not frappe.db.exists("Item", TRAVEL_ITEM_CODE):
			self.skipTest("Item TRAVEL-PKG belum di-seed")
		customer = frappe.get_all("Customer", limit=1)
		if not customer:
			self.skipTest("Tiada Customer")
		company = frappe.get_all("Company", limit=1)[0].name
		company_currency = frappe.get_cached_value("Company", company, "default_currency")
		tc = frappe.get_all("Terms and Conditions", filters={"disabled": 0}, limit=1)
		sp = frappe.get_all("Sales Person", filters={"enabled": 1, "is_group": 0}, limit=1)

		tc_payload = _terms_payload_for(tc[0].name) if tc else {}
		so_dict = {
			"doctype": "Sales Order",
			"customer": customer[0].name,
			"transaction_date": today(),
			"delivery_date": add_days(today(), 10),
			"order_type": "Sales",
			"company": company,
			"selling_price_list": "Standard Selling",
			"currency": company_currency,
			"conversion_rate": 1,
			"disable_rounded_total": 1,
			"items": [{
				"item_code": TRAVEL_ITEM_CODE,
				"qty": 1,
				"rate": 1000,
				"delivery_date": add_days(today(), 10),
			}],
			**tc_payload,
		}
		if sp:
			so_dict["sales_team"] = [{"sales_person": sp[0].name, "allocated_percentage": 100}]

		so = frappe.get_doc(so_dict)
		so.insert(ignore_permissions=True)
		so.submit()

		if tc:
			self.assertEqual(so.tc_name, tc[0].name)
			self.assertTrue(so.terms)
		if sp:
			self.assertEqual(so.sales_team[0].sales_person, sp[0].name)

		# Jana native Proforma Invoice
		if frappe.db.get_single_value("Selling Settings", "enable_proforma_invoice"):
			pf_name = _generate_proforma_for_so(so.name)
			self.assertTrue(pf_name, "Proforma Invoice sepatutnya terjana")
			pf_doc = frappe.get_doc("Proforma Invoice", pf_name)
			self.assertEqual(pf_doc.docstatus, 1)
			self.assertTrue(pf_doc.proforma_pdf, "Proforma PDF mesti dilampirkan on_submit")

			# Cancel cascade mesti batalkan Proforma dahulu supaya so.cancel() lulus
			cancelled_count = _cancel_proformas_for_so(so.name)
			self.assertEqual(cancelled_count, 1)
			self.assertEqual(frappe.db.get_value("Proforma Invoice", pf_name, "docstatus"), 2)

		so.reload()
		so.cancel()
		self.assertEqual(so.docstatus, 2)

	def test_04_manual_payment_requires_transaction_date_and_supports_hold(self):
		"""Item 5, 6, 7 & 8: submit_wizard_manual_payment wajibkan tarikh transaksi,
		rekod mode_of_payment & paid_to, & convert_booking_to_held tukar ke Held Booking."""
		from travel_booking.api.constants import TRAVEL_ITEM_CODE
		from travel_booking.api.portal_payment import submit_wizard_manual_payment
		from travel_booking.api.so_helpers import _link_booking_sales_order
		from travel_booking.api.stripe_checkout import convert_booking_to_held

		customer = frappe.get_all("Customer", limit=1)[0].name
		company = frappe.get_all("Company", limit=1)[0].name
		company_currency = frappe.get_cached_value("Company", company, "default_currency")
		sp = frappe.get_all("Sales Person", filters={"enabled": 1, "is_group": 0}, limit=1)
		tc = frappe.get_all("Terms and Conditions", filters={"disabled": 0}, limit=1)

		so = frappe.get_doc({
			"doctype": "Sales Order",
			"customer": customer,
			"transaction_date": today(),
			"delivery_date": add_days(today(), 20),
			"order_type": "Sales",
			"company": company,
			"selling_price_list": "Standard Selling",
			"currency": company_currency,
			"conversion_rate": 1,
			"disable_rounded_total": 1,
			"items": [{
				"item_code": TRAVEL_ITEM_CODE,
				"qty": 1,
				"rate": 1000,
				"delivery_date": add_days(today(), 20),
			}],
			**(_terms_payload_for(tc[0].name) if tc else {}),
			**({"sales_team": [{"sales_person": sp[0].name, "allocated_percentage": 100}]} if sp else {}),
		})
		so.insert(ignore_permissions=True)
		so.submit()

		bk_num = "RTST" + frappe.generate_hash(length=6).upper()
		bk = frappe.get_doc({
			"doctype": "Booking",
			"booking_number": bk_num,
			"customer": customer,
			"status": "Pending",
			"payment_status": "Pending",
			"booked_pax": 2,
			"departure_date": add_days(today(), 60),
			"return_date": add_days(today(), 67),
			"checkout_method": "Manual Transfer",
			"payment_due_amount": 50.0,
			"sales_person": sp[0].name if sp else None,
			"terms_accepted": 1 if tc else 0,
			"terms_reference": tc[0].name if tc else None,
		})
		bk.insert(ignore_permissions=True)
		_link_booking_sales_order(bk.name, so.name, "Main Booking")

		tok = "testtok_" + frappe.generate_hash(length=16)
		cache_key = "manual_pay_token_" + bk_num
		frappe.cache().set_value(
			cache_key,
			{
				"token": tok,
				"booking": bk.name,
				"booking_number": bk_num,
				"so": so.name,
				"customer": customer,
				"email": "",
				"currency": company_currency,
				"requested_amount": 50.0,
			},
			expires_in_sec=300,
		)
		try:
			# 1. Tarikh transaksi kosong WAJIB ditolak
			with self.assertRaises(frappe.ValidationError):
				submit_wizard_manual_payment(
					booking_number=bk_num,
					t=tok,
					mode_of_payment="Card Terminal",
					reference_no="EDC-9991",
					payment_date="",
					receipt="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
				)

			# 2. Penghantaran sah dengan split payment (50.00 < deposit) + Card Terminal + tarikh wajib
			res = submit_wizard_manual_payment(
				booking_number=bk_num,
				t=tok,
				mode_of_payment="Card Terminal",
				reference_no="EDC-9991",
				payment_date=today(),
				notes="Split payment test via EDC",
				receipt="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
				amount=50.0,
			)
			self.assertEqual(res["status"], "ok")
			self.assertIn("step=confirm", res["confirm_url"])
			self.assertIn("mp=1", res["confirm_url"])

			pe = frappe.get_doc("Payment Entry", res["payment_entry"])
			self.assertEqual(pe.docstatus, 0)
			self.assertEqual(pe.mode_of_payment, "Card Terminal")
			self.assertEqual(float(pe.paid_amount), 50.0)
			self.assertEqual(str(pe.reference_date), str(today()))

			# 3. get_wizard_confirmation terima confirm_token & pulangkan departure/return/method
			conf = get_wizard_confirmation(bk_num, token=tok)
			self.assertEqual(conf["booking_number"], bk_num)
			self.assertEqual(conf["departure_date"], str(add_days(today(), 60)))
			self.assertEqual(conf["return_date"], str(add_days(today(), 67)))
			self.assertEqual(conf["manual_payment_method"], "Card Terminal")
			self.assertEqual(conf["total_guests"], 2)

			# 4. convert_booking_to_held (Item 7)
			frappe.cache().set_value(
				cache_key,
				{"token": tok, "booking": bk.name, "booking_number": bk_num, "so": so.name, "email": ""},
				expires_in_sec=300,
			)
			held_res = convert_booking_to_held(booking_number=bk_num, t=tok)
			self.assertEqual(held_res["status"], "ok")
			self.assertIn("held=1", held_res["confirm_url"])
			self.assertEqual(frappe.db.get_value("Booking", bk.name, "checkout_method"), "Held Booking")
			self.assertTrue(frappe.db.get_value("Booking", bk.name, "hold_expires_on"))

			# Cleanup dokumen ujian yang di-commit oleh endpoint
			frappe.delete_doc("Payment Entry", pe.name, force=True, ignore_permissions=True)
			_cancel_proformas_for_so(so.name, delete=True)
			so.reload()
			so.cancel()
			frappe.delete_doc("Sales Order", so.name, force=True, ignore_permissions=True)
			frappe.delete_doc("Booking", bk.name, force=True, ignore_permissions=True)
			frappe.db.commit()
		finally:
			frappe.cache().delete_value(cache_key)
			frappe.cache().delete_value("confirm_token_" + bk_num)

	def test_05_portal_manual_payment_session(self):
		"""Portal traveller/onbehalf (konsep wizard Item 5): 
		create_manual_payment_session cipta token 24 jam pada key cache yang
		SAMA (`manual_pay_token_<booking_number>`) dengan URL /manual-payment
		src=portal + return_to disanitize, dan token itu diterima
		submit_wizard_manual_payment — PE direkod atas SO sasaran dengan
		amaun yang dipilih customer di page billing."""
		from urllib.parse import parse_qs, urlparse

		from travel_booking.api.constants import TRAVEL_ITEM_CODE
		from travel_booking.api.portal_booking import _portal_access
		from travel_booking.api.portal_payment import (
			create_manual_payment_session,
			submit_wizard_manual_payment,
		)
		from travel_booking.api.so_helpers import _link_booking_sales_order

		# Endpoint portal menuntut akses portal (Customer ATAU scope All
		# Bookings) — site ujian tanpa konfigurasi itu dilangkau sahaja.
		try:
			_portal_access()
		except frappe.AuthenticationError:
			self.skipTest("Session ujian tiada akses portal (tiada Customer / scope All Bookings)")

		if not frappe.db.exists("Item", TRAVEL_ITEM_CODE):
			self.skipTest("Item TRAVEL-PKG belum di-seed")
		customer = frappe.get_all("Customer", limit=1)[0].name
		company = frappe.get_all("Company", limit=1)[0].name
		company_currency = frappe.get_cached_value("Company", company, "default_currency")

		so = frappe.get_doc({
			"doctype": "Sales Order",
			"customer": customer,
			"transaction_date": today(),
			"delivery_date": add_days(today(), 20),
			"order_type": "Sales",
			"company": company,
			"selling_price_list": "Standard Selling",
			"currency": company_currency,
			"conversion_rate": 1,
			"disable_rounded_total": 1,
			"items": [{
				"item_code": TRAVEL_ITEM_CODE,
				"qty": 1,
				"rate": 1000,
				"delivery_date": add_days(today(), 20),
			}],
		})
		so.insert(ignore_permissions=True)
		so.submit()

		bk_num = "RTST" + frappe.generate_hash(length=6).upper()
		bk = frappe.get_doc({
			"doctype": "Booking",
			"booking_number": bk_num,
			"customer": customer,
			"status": "Pending",
			"payment_status": "Pending",
			"booked_pax": 2,
			"departure_date": add_days(today(), 60),
			"return_date": add_days(today(), 67),
			"checkout_method": "Manual Transfer",
		})
		bk.insert(ignore_permissions=True)
		_link_booking_sales_order(bk.name, so.name, "Main Booking")

		cache_key = "manual_pay_token_" + bk_num
		try:
			# 1. Sesi sah — URL /manual-payment src=portal + token cache
			res = create_manual_payment_session(
				booking_number=bk_num,
				amount=300.0,
				sales_order=so.name,
				return_to="/traveller/billing?ref=" + bk_num,
			)
			self.assertEqual(res["status"], "ok")
			self.assertEqual(
				res["manual_payment_url"].split("?")[0], "/manual-payment")
			qs = parse_qs(urlparse(res["manual_payment_url"]).query)
			self.assertEqual(qs["ref"], [bk_num])
			self.assertEqual(qs["src"], ["portal"])
			self.assertEqual(
				qs["return_to"], ["/traveller/billing?ref=" + bk_num])
			tok = qs["t"][0]
			cached = frappe.cache().get_value(cache_key)
			self.assertEqual(cached["token"], tok)
			self.assertEqual(cached["booking"], bk.name)
			self.assertEqual(cached["so"], so.name)
			self.assertEqual(float(cached["requested_amount"]), 300.0)

			# 2. Amaun melebihi baki SO ditolak
			with self.assertRaises(frappe.ValidationError):
				create_manual_payment_session(
					booking_number=bk_num, amount=99999.0, sales_order=so.name)
			# Amaun <= 0 ditolak
			with self.assertRaises(frappe.ValidationError):
				create_manual_payment_session(
					booking_number=bk_num, amount=0, sales_order=so.name)

			# 3. return_to di luar portal dibuang (anti open-redirect) —
			# tiada param return_to dalam URL
			res2 = create_manual_payment_session(
				booking_number=bk_num, amount=100.0,
				sales_order=so.name, return_to="https://evil.example.com/pay")
			qs2 = parse_qs(urlparse(res2["manual_payment_url"]).query)
			self.assertNotIn("return_to", qs2)
			tok2 = qs2["t"][0]

			# 4. Round trip — token portal diterima endpoint wizard yang sama;
			# PE draf direkod atas SO sasaran dengan amaun terpilih
			sub = submit_wizard_manual_payment(
				booking_number=bk_num,
				t=tok2,
				mode_of_payment="Card Terminal",
				reference_no="PORTAL-1",
				payment_date=today(),
				receipt="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
				amount=100.0,
			)
			self.assertEqual(sub["status"], "ok")
			pe = frappe.get_doc("Payment Entry", sub["payment_entry"])
			self.assertEqual(pe.docstatus, 0)
			self.assertEqual(float(pe.paid_amount), 100.0)
			pe_refs = [r.reference_name for r in pe.references]
			self.assertIn(so.name, pe_refs)

			# Cleanup dokumen ujian yang di-commit oleh endpoint
			frappe.delete_doc("Payment Entry", pe.name, force=True, ignore_permissions=True)
			_cancel_proformas_for_so(so.name, delete=True)
			so.reload()
			so.cancel()
			frappe.delete_doc("Sales Order", so.name, force=True, ignore_permissions=True)
			frappe.delete_doc("Booking", bk.name, force=True, ignore_permissions=True)
			frappe.db.commit()
		finally:
			frappe.cache().delete_value(cache_key)
			frappe.cache().delete_value("confirm_token_" + bk_num)
