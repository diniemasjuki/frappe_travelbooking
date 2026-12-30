# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

"""Sokongan KONGSI untuk ujian kebenaran bayaran / pautan checkout —
test_payment_intent_auth.py dan test_checkout_link.py. BUKAN modul ujian
(nama tidak bermula dengan 'test', jadi tidak dikutip oleh test runner).

Menyediakan:
  - PaymentLinkTestMixin — setUp yang meniru test_booking_payments (commit
    di-no-op-kan, notifikasi Telegram/SMS di-mock) DITAMBAH:
      * Stripe PaymentIntent di-mock sepenuhnya (tiada panggilan API keluar)
        melalui daftar intent palsu (_FakeStripe);
      * kunci cache checkout yang ditulis kod (checkout_intent_<pr> /
        checkout_token_<pr>) direkod & dibuang selepas setiap ujian —
        transaksi DB di-rollback oleh IntegrationTestCase, Redis TIDAK;
      * handler doc_events app pihak ketiga yang gagal import di bawah
        semakan ketat @frappe.whitelist v17 (dikuatkuasa bila in_test /
        dev-server / CI SAHAJA) dikecualikan untuk tempoh ujian.
  - Helper fixture yang diimport semula daripada test_booking_amendments.
"""

from importlib import import_module
from types import SimpleNamespace
from unittest.mock import patch

import frappe
import stripe as _stripe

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

_CACHE_PREFIXES = ("checkout_intent_", "checkout_token_")

# Cache keputusan resolusi handler hook (string → boleh import?) untuk ujian.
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


class _FakeIntent(dict):
	"""Objek intent palsu yang meniru akses `StripeObject` sebenar (dict
	subclass + attribute access): kedua-dua `.metadata` dan
	`.get("metadata")` berfungsi — kod produksi mempunyai kedua-dua gaya."""

	def __getattr__(self, name):
		try:
			return self[name]
		except KeyError:
			raise AttributeError(name)


class _FakeStripe:
	"""Pengganti modul stripe untuk ujian — daftar PaymentIntent dalam
	ingatan. retrieve/search/cancel/create berkelakuan seperti Stripe API
	pada bahagian yang dipakai travel_booking."""

	def __init__(self):
		self.intents = {}
		self.create_calls = []

	def reset(self):
		self.intents.clear()
		self.create_calls.clear()

	def create(self, **kwargs):
		intent = _FakeIntent(
			id="pi_test_" + frappe.utils.random_string(8),
			client_secret="cs_test_" + frappe.utils.random_string(10),
			amount=int(round(float(kwargs.get("amount") or 0))),
			currency=(kwargs.get("currency") or "myr").lower(),
			metadata=dict(kwargs.get("metadata") or {}),
			status="requires_payment_method",
		)
		self.intents[intent.id] = intent
		self.create_calls.append(kwargs)
		return intent

	def retrieve(self, intent_id):
		if intent_id not in self.intents:
			raise _stripe.error.InvalidRequestError("No such intent: %s" % intent_id, param="intent")
		return self.intents[intent_id]

	def search(self, query=None, **kwargs):
		# query: metadata['payment_request']:'<pr>'
		pr = (query or "").split(":")[-1].strip("'\" ")
		data = [i for i in self.intents.values()
				if (i.metadata or {}).get("payment_request") == pr]
		return SimpleNamespace(data=data)

	def cancel(self, intent_id, **kwargs):
		intent = self.retrieve(intent_id)
		intent.status = "canceled"
		return intent


class PaymentLinkTestMixin:
	"""Mixin (bukan TestCase) — gabung dengan IntegrationTestCase:
	    class X(PaymentLinkTestMixin, IntegrationTestCase): ...
	"""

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
		# in_test (rujuk frappe/__init__.py). Hook doc_events mereka memicu
		# import itu → buang handler yang tidak dapat di-resolve untuk tempoh
		# ujian. Ujian ni tak bergantung pada tingkah laku app-app tersebut.
		self._orig_get_doc_hooks = frappe.get_doc_hooks

		def _filtered_doc_hooks():
			hooks = self._orig_get_doc_hooks()
			return {
				doctype: {
					event: [h for h in handlers if _hook_importable(h)]
					for event, handlers in events.items()
				}
				for doctype, events in hooks.items()
			}

		self._mock(frappe, "get_doc_hooks", new=_filtered_doc_hooks)
		# Komen dokumen tak relevan — no-op supaya tiada Comment dicipta.
		self._mock(frappe.model.document.Document, "add_comment",
		           new=lambda *a, **kw: None)

		# Stripe PaymentIntent — daftar palsu (tiada panggilan API sebenar).
		self.fake_stripe = _FakeStripe()
		self._mock(_stripe.PaymentIntent, "create", side_effect=self.fake_stripe.create)
		self._mock(_stripe.PaymentIntent, "retrieve", side_effect=self.fake_stripe.retrieve)
		self._mock(_stripe.PaymentIntent, "search", side_effect=self.fake_stripe.search)
		self._mock(_stripe.PaymentIntent, "cancel", side_effect=self.fake_stripe.cancel)

		# Kunci cache checkout ditulis terus ke Redis — rekod & buang selepas
		# ujian. frappe.cache ialah INSTANCE RedisWrapper (bukan fungsi): spy
		# pada kaedah set_value instance, JANGAN gantikan simbol frappe.cache
		# (core Frappe mengakses frappe.cache.get_value secara terus).
		self._cache_keys = []
		self._orig_cache_set = frappe.cache.set_value

		def _spy_cache_set(key, *args, **kwargs):
			if str(key).startswith(_CACHE_PREFIXES):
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

	# ── Fixture ───────────────────────────────────────────────

	def _require_stripe(self):
		"""Skip bila Stripe Settings / currency account site ujian tak lengkap
		— kod meresolve gateway SEBELUM cipta PR."""
		from travel_booking.api.stripe_checkout import _get_stripe_settings

		try:
			ss, _ga = _get_stripe_settings(self.axis.get("currency"))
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
