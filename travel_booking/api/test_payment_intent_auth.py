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

Fixture pakej/harga/paksi currency diimport daripada
test_booking_amendments (satu sumber). Stripe PaymentIntent di-mock
(tiang panggilan keluar), db.commit() di-no-op-kan, dan kunci cache
checkout yang ditulis impl dibersihkan selepas setiap ujian.
"""

from importlib import import_module
from types import SimpleNamespace
from unittest.mock import patch

import frappe
import frappe.model.document
import stripe as _stripe
from frappe.tests import IntegrationTestCase

from travel_booking.api import stripe_checkout
from travel_booking.api._helpers import get_on_behalf_role_rows
from travel_booking.api.constants import TRAVEL_ITEM_CODE
from travel_booking.api.so_helpers import _item_spec
from travel_booking.api.test_booking_amendments import (
	_axis_default,
	_make_booking,
	_make_primary_so,
	_price_fixture,
)

_TG = "erpnext_telegram_integration.erpnext_telegram_integration.doctype."
_TELEGRAM = _TG + "telegram_notification.telegram_notification"
_SMS = _TG + "sms_notification.sms_notification"

OWNER = "test-pi-owner@example.test"
STRANGER = "test-pi-stranger@example.test"
MANAGER = "test-pi-manager@example.test"
OPERATOR = "test-pi-operator@example.test"

# Cache keputusan resolusi handler hook (string → callable) untuk ujian.
_HOOK_RESOLVED = {}


def _hook_importable(handler):
	"""Handler hook yang GAGAL import kerana semakan ketat @frappe.whitelist
	v17 (TypeError "must pass methods=..." — dikuatkuasa bila in_test/
	dev-server/CI SAHAJA; production selamat) dikecualikan daripada
	doc_events untuk tempoh ujian. Kegagalan jenis lain dibiarkan naik
	(supaya bug sebenar tetap kelihatan)."""
	if handler in _HOOK_RESOLVED:
		return _HOOK_RESOLVED[handler]
	try:
		frappe.get_attr(handler)
		ok = True
	except TypeError:
		ok = False
	_HOOK_RESOLVED[handler] = ok
	return ok


class PaymentIntentAuthTestCase(IntegrationTestCase):
	@classmethod
	def setUpClass(cls):
		super().setUpClass()
		cls.fx = _price_fixture()
		cls.axis = _axis_default()
		cls.tgd = frappe.db.get_value("Travel Date", {"is_a_cruise_trip": 1}, "name") \
			or frappe.db.get_value("Travel Date", {}, "name")
		cls.customers = frappe.get_all("Customer", limit=2, pluck="name")

	def _fixture_ok(self):
		return bool(self.fx and self.axis and self.tgd and self.customers)

	def _mock(self, target, attr, **kwargs):
		patcher = patch.object(target, attr, **kwargs)
		patcher.start()
		self.addCleanup(patcher.stop)

	def setUp(self):
		super().setUp()
		frappe.set_user("Administrator")
		# Tanpa commit & tanpa notifikasi keluar (Telegram/SMS hook "*").
		self._mock(frappe.db, "commit", new=lambda *a, **kw: None)
		self._mock(import_module(_TELEGRAM), "run_telegram_notifications")
		self._mock(import_module(_SMS), "run_sms_notifications")
		# App pihak ketiga yang dipasang (blog, crm, letters, ...) sebahagiannya
		# GAGAL import di bawah semakan ketat @frappe.whitelist v17 bila
		# in_test (rujuk frappe/__init__.py). Hook doc_events mereka (cth.
		# User.validate → crm.api.availability.validate_user, Comment/
		# Email Queue → blog/letters) memicu import itu → buang handler yang
		# tidak dapat di-resolve untuk tempoh ujian. Ujian ni tak bergantung
		# pada tingkah laku app-app tersebut.
		self._orig_get_doc_hooks = frappe.get_doc_hooks

		def _filtered_doc_hooks():
			hooks = self._orig_get_doc_hooks()
			out = {}
			for doctype, events in hooks.items():
				out[doctype] = {
					event: [h for h in handlers if _hook_importable(h)]
					for event, handlers in events.items()
				}
			return out

		self._mock(frappe, "get_doc_hooks", new=_filtered_doc_hooks)
		# Komen dokumen (cth. label status SO) tak relevan di sini — no-op
		# supaya tiada Comment dicipta (kurangkan kesan sampingan hook).
		self._mock(frappe.model.document.Document, "add_comment",
		           new=lambda *a, **kw: None)
		# Stripe PaymentIntent — tiada panggilan API sebenar.
		self._mock(_stripe.PaymentIntent, "create",
		           side_effect=self._fake_intent)
		# Kunci cache checkout (checkout_intent_<pr> / checkout_token_<pr>)
		# ditulis terus ke Redis — rekod & buang selepas ujian. frappe.cache
		# ialah INSTANCE RedisWrapper (bukan fungsi): spy pada kaedah
		# set_value instance, JANGAN gantikan simbol frappe.cache (core
		# Frappe mengakses frappe.cache.get_value secara terus).
		self._cache_keys = []
		self._orig_cache_set = frappe.cache.set_value

		def _spy_cache_set(key, *args, **kwargs):
			if str(key).startswith(("checkout_intent_", "checkout_token_")):
				self._cache_keys.append(key)
			return self._orig_cache_set(key, *args, **kwargs)

		frappe.cache.set_value = _spy_cache_set
		self.addCleanup(self._restore_cache_set)
		self.addCleanup(self._flush_cache_keys)

	def _restore_cache_set(self):
		frappe.cache.set_value = self._orig_cache_set

	def _flush_cache_keys(self):
		for key in list(self._cache_keys):
			try:
				frappe.cache.delete_value(key)
			except Exception:
				pass

	@staticmethod
	def _fake_intent(**kwargs):
		return SimpleNamespace(
			id="pi_test_" + frappe.utils.random_string(8),
			client_secret="cs_test_" + frappe.utils.random_string(10),
			amount=int(round(float(kwargs.get("amount") or 0))),
			currency=(kwargs.get("currency") or "myr").lower(),
			metadata=kwargs.get("metadata") or {},
			status="requires_payment_method",
		)

	# ── Fixture ───────────────────────────────────────────────

	def _require_stripe(self):
		"""Skip bila Stripe Settings / currency account site ujian tak lengkap
		— _create_payment_intent_impl meresolve gateway SEBELUM cipta PR."""
		try:
			ss, _ga = stripe_checkout._get_stripe_settings(self.axis.get("currency"))
			ss.get_password("secret_key")
		except Exception:
			self.skipTest("Stripe Settings / currency account tidak lengkap di site ujian")

	def _make_case(self):
		"""Booking 1 pax + SO submitted atas customer pertama site ujian."""
		if not self._fixture_ok():
			self.skipTest("fixture site ujian tidak lengkap")
		fx, axis = self.fx, self.axis
		customer = self.customers[0]
		lines = [{
			"item_code": TRAVEL_ITEM_CODE,
			"item_name": "{0} (Cabin 1) — Main Guest".format(fx.cat_low),
			"qty": 1,
			"rate": float(fx.adult_low),
			"uom": "Nos",
			"description": ("Test Trip | Test Group | {0} | Cabin 1 | "
							"Main Guest").format(fx.cat_low),
		}]
		so = _make_primary_so(customer, axis.get("currency"),
		                      axis.get("company"), axis.get("selling_price_list"), lines)
		b = _make_booking("RTESTPI" + frappe.utils.random_string(4).upper(),
		                  customer, self.tgd, so,
		                  [_item_spec(fx.cat_low, 1, "Main Guest", fx.adult_low)])
		return b, so

	def _make_customer_user(self, email, customer, roles=("Customer",)):
		"""User + Contact berpaut Customer — resolusi get_customer_by_email()
		(tabContact Email → Contact → tabDynamic Link)."""
		if not frappe.db.exists("User", email):
			frappe.get_doc({
				"doctype": "User", "email": email, "first_name": "PI Test",
				"roles": [{"role": r} for r in roles],
			}).insert(ignore_permissions=True)
		if not frappe.db.sql("""
				select 1 from `tabContact Email` ce
				join `tabContact` c on c.name = ce.parent
				join `tabDynamic Link` dl on dl.parent = c.name
				where ce.email_id = %s and dl.link_doctype = 'Customer'
				  and dl.link_name = %s""", (email, customer)):
			frappe.get_doc({
				"doctype": "Contact",
				"first_name": "PI Test " + frappe.utils.random_string(4),
				"email_ids": [{"email_id": email, "is_primary": 1}],
				"links": [{"link_doctype": "Customer", "link_name": customer}],
			}).insert(ignore_permissions=True)
		return email

	def _ensure_role(self, role_name):
		if not frappe.db.exists("Role", role_name):
			frappe.get_doc({"doctype": "Role",
			                "role_name": role_name}).insert(ignore_permissions=True)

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
