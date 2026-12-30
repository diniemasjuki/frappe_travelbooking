# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

"""Ujian INTEGRASI — kebenaran bayaran portal (Payment Request / Stripe
PaymentIntent) selepas ERPNext v17 menambah semakan baca Sales Order
dalam PaymentRequest.validate() (payment_request.py: ref_doc.check_
permission("read")):

- stripe_checkout._create_payment_intent_impl menanda PR dengan
  flags.portal_payment (corak rasmi ERPNext make_payment_request untuk
  portal) supaya customer portal & guest wizard yang SAH boleh membuat
  bayaran TANPA sebarang kebenaran baca Sales Order — TIADA DocPerm
  baharu diberi kepada role portal.
- stripe_checkout.create_payment_intent (wrapper HTTP) menguatkuasakan
  PEMILIKAN: owner SO / manager on-behalf "Full" diluluskan; customer
  asing dan staff ber-tahap View ditolak SEBELUM sebarang PR dicipta.

Persediaan bersama (mock Stripe, no-op commit, pembersihan cache,
penapisan hook app pihak ketiga) — _payment_link_test_support.py.
"""

import frappe
from frappe.tests import IntegrationTestCase

from travel_booking.api import stripe_checkout
from travel_booking.api._helpers import get_on_behalf_role_rows
from travel_booking.api._payment_link_test_support import PaymentLinkTestMixin

OWNER = "test-pi-owner@example.test"
STRANGER = "test-pi-stranger@example.test"
MANAGER = "test-pi-manager@example.test"
OPERATOR = "test-pi-operator@example.test"


class PaymentIntentAuthTestCase(PaymentLinkTestMixin, IntegrationTestCase):
	# ══════════════════════════════════════════════
	# OWNER — customer pemilik SO boleh bayar (flag portal_payment)
	# ══════════════════════════════════════════════

	def test_owner_customer_creates_payment_request(self):
		# Tanpa flags.portal_payment, ujian ini gagal dengan PermissionError
		# (PaymentRequest.validate → Sales Order check_permission) — inilah
		# regresi yang dijaga.
		b, so = self._make_case()
		self._require_stripe()
		frappe.set_user(self._make_customer_user(OWNER, so.customer))
		out = stripe_checkout.create_payment_intent(
			sales_order=so.name, amount=float(so.grand_total),
			source="portal", booking_number=b.booking_number)
		self.assertEqual(out["status"], "ok")
		pr_name = out["payment_request"]
		docstatus, ref, party, gateway = frappe.db.get_value(
			"Payment Request", pr_name,
			["docstatus", "reference_name", "party", "payment_gateway"])
		self.assertEqual(docstatus, 1)
		self.assertEqual(ref, so.name)
		self.assertEqual(party, so.customer)
		# Gateway terisi semasa insert (ERPNext v17 validate_payment_destination).
		self.assertTrue(gateway)

	def test_guest_wizard_impl_creates_payment_request(self):
		# Laluan wizard booknow — impl dipanggil secara DALAMAN oleh
		# confirm_booking (Guest sah; SO dicipta dalam request yang sama).
		b, so = self._make_case()
		self._require_stripe()
		frappe.set_user("Guest")
		out = stripe_checkout._create_payment_intent_impl(
			sales_order=so.name, amount=float(so.grand_total),
			source="wizard", booking_number=b.booking_number)
		self.assertEqual(out["status"], "ok")
		docstatus, ref = frappe.db.get_value(
			"Payment Request", out["payment_request"], ["docstatus", "reference_name"])
		self.assertEqual(docstatus, 1)
		self.assertEqual(ref, so.name)
		self.assertIn("t=", out["checkout_url"])          # token checkout dibawa

	# ══════════════════════════════════════════════
	# NEGATIVE — bukan pemilik ditolak SEBELUM PR dicipta
	# ══════════════════════════════════════════════

	def test_stranger_customer_denied(self):
		if len(self.customers) < 2:
			self.skipTest("site ujian perlukan sekurang-kurangnya 2 customer")
		b, so = self._make_case()
		frappe.set_user(self._make_customer_user(STRANGER, self.customers[1]))
		with self.assertRaises(frappe.PermissionError):
			stripe_checkout.create_payment_intent(
				sales_order=so.name, amount=float(so.grand_total))
		# Gate berjalan SEBELUM impl — tiada PR / PaymentIntent ditinggalkan.
		self.assertEqual(frappe.db.count(
			"Payment Request", {"reference_name": so.name}), 0)

	def test_guest_rejected_on_http_wrapper(self):
		self._make_case()
		frappe.set_user("Guest")
		with self.assertRaises(frappe.PermissionError):
			stripe_checkout.create_payment_intent(
				sales_order="RTSB-SAL-ORD-0000", amount=10.0)

	# ══════════════════════════════════════════════
	# ON-BEHALF — manager "Full" diluluskan, "View" ditolak
	# ══════════════════════════════════════════════

	def test_onbehalf_manager_full_can_pay(self):
		rows = [r for r in get_on_behalf_role_rows()
		        if r["role"] == "Affiliate" and r["access_level"] == "Full"]
		if not rows:
			self.skipTest("Travel Settings.on_behalf_roles tiada baris Affiliate/Full")
		b, so = self._make_case()
		self._require_stripe()
		self._ensure_role("Affiliate")
		if not frappe.db.exists("User", MANAGER):
			frappe.get_doc({
				"doctype": "User", "email": MANAGER, "first_name": "PI Manager",
				"roles": [{"role": "Affiliate"}],
			}).insert(ignore_permissions=True)
		# Manager on-behalf: booked_by = user, channel bukan Direct.
		frappe.db.set_value("Booking", b.name,
		                    {"booked_by": MANAGER, "booking_channel": "Affiliate"})
		frappe.set_user(MANAGER)
		out = stripe_checkout.create_payment_intent(
			sales_order=so.name, amount=float(so.grand_total),
			booking_number=b.booking_number)
		self.assertEqual(out["status"], "ok")
		self.assertEqual(frappe.db.get_value(
			"Payment Request", out["payment_request"], "reference_name"), so.name)

	def test_operator_view_level_denied(self):
		# Tour Operator (scope "All Bookings", tahap View): semua booking
		# boleh DILIHAT, tetapi tindakan bayaran ("Full") dinegafikan —
		# diuji pada SO sebenar yang masih berbaki.
		_b, so = self._make_case()
		self._ensure_role("Tour Operator")
		if not frappe.db.exists("User", OPERATOR):
			frappe.get_doc({
				"doctype": "User", "email": OPERATOR, "first_name": "PI Operator",
				"roles": [{"role": "Tour Operator"}],
			}).insert(ignore_permissions=True)
		frappe.set_user(OPERATOR)
		with self.assertRaises(frappe.PermissionError):
			stripe_checkout.create_payment_intent(
				sales_order=so.name, amount=float(so.grand_total))
		self.assertEqual(frappe.db.count(
			"Payment Request", {"reference_name": so.name}), 0)
