# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

"""Ujian INTEGRASI — pautan bayaran DESK (Travel Manager > Booking >
Payment Link) yang dihantar kepada customer dan dibuka OLEH GUEST:

- Token bertandatangan (checkout_token.py):_issue/decode, tampalan,
  token PR lain, luput mengikut masa, skop "pay" sahaja.
- _checkout_authorized(need="pay") terima token pautan; tindakan sesi
  wizard/portal (batal PR / emel Pending / Hold Booking) kekal ditolak.
- get_checkout_context mengesahkan SEMULA amaun pautan terhadap baki
  Sales Order pada masa checkout (balance_changed → link_invalid, PR
  lapuk dibatalkan), menutup pautan selepas bayaran berjaya (Paid →
  already_paid, tiada client_secret), dan minta intent baharu bila intent
  Stripe pertama telah laput / tidak padan amaun.
- get_wizard_confirmation (halaman pulangan awam) menuntut `pr` yang
  benar-benar wujud dan milik booking.

Persediaan bersama — _payment_link_test_support.py. Stripe di-mock.
"""

import time
from types import SimpleNamespace
from urllib.parse import parse_qs, urlparse
from unittest.mock import patch

import frappe
from frappe.tests import IntegrationTestCase

import erpnext.accounts.doctype.payment_request.payment_request as prm
from travel_booking.api import checkout_token, manage_trip_booking as mtb
from travel_booking.api import pricing, so_helpers, stripe_checkout
from travel_booking.api._payment_link_test_support import PaymentLinkTestMixin
from travel_booking.www import checkout as checkout_page

PR_FIELDS = ["docstatus", "status", "reference_name", "grand_total"]


def _url_params(url):
	return {k: v[0] for k, v in parse_qs(urlparse(url).query).items()}


class CheckoutLinkTestCase(PaymentLinkTestMixin, IntegrationTestCase):
	# ── Fixture ───────────────────────────────────────────────

	def _make_link(self, amount=None):
		"""Booking + SO + PAUTAN DESK sebenar (endpoint desk, sebagai
		Administrator): PR submitted + intent palsu + URL ber-token."""
		b, so = self._make_case()
		self._require_stripe()
		out = mtb.create_booking_payment_link(
			booking=b.name, sales_orders=[so.name],
			amounts={so.name: amount if amount is not None else float(so.grand_total)})
		self.assertEqual(out["status"], "ok")
		self.pr = out["payment_requests"][0]
		return b, so, out, _url_params(out["checkout_url"])

	def _pr(self):
		return frappe.db.get_value("Payment Request", self.pr, PR_FIELDS, as_dict=True)

	def _set_public_hosts(self, value):
		"""Seed Travel Settings.checkout_public_hosts (dipulihkan selepas ujian)."""
		settings = frappe.get_doc("Travel Settings")
		previous = settings.get("checkout_public_hosts")

		def _restore():
			doc = frappe.get_doc("Travel Settings")
			doc.checkout_public_hosts = previous or ""
			doc.save()

		settings.checkout_public_hosts = value
		settings.save()
		self.addCleanup(_restore)

	def _page(self, **params):
		"""Context + HTML HALAMAN /checkout sebenar (templat dirender) bagi
		satu set query string — memastikan tiada keadaan yang meruntuhkan
		templat (cth. pageData tanpa pembolehub)."""
		orig = frappe.form_dict
		try:
			frappe.form_dict = frappe._dict(params)
			context = frappe._dict()
			checkout_page.get_context(context)
			return context, frappe.render_template("www/checkout.html", context)
		finally:
			frappe.form_dict = orig

	# ══════════════════════════════════════════════
	# TOKEN — tandatangan, skop, luput
	# ══════════════════════════════════════════════

	def test_token_roundtrip_carries_pr_and_pay_scope(self):
		token = checkout_token.issue_link_token("ACC-PRQ-TEST-1", ttl_hours=5, now=1_000_000)
		payload, state = checkout_token.decode_link_token(token, now=1_000_000)
		self.assertEqual(state, "ok")
		self.assertEqual(payload["pr"], "ACC-PRQ-TEST-1")
		self.assertEqual(payload["s"], checkout_token.SCOPE_PAY)
		self.assertEqual(payload["exp"], 1_000_000 + 5 * 3600)

	def test_token_tampered_or_for_other_pr_rejected(self):
		pr_a, pr_b = "ACC-PRQ-TEST-A", "ACC-PRQ-TEST-B"
		token = checkout_token.issue_link_token(pr_a)
		body, sig = token.split(".")
		# Tampalan tandatangan / muatan / rentetan rawak → invalid.
		for bad in (body + "." + ("0" * 64), body[:-2] + "xx." + sig,
		            "garbage", "", None, body):
			payload, state = checkout_token.decode_link_token(bad)
			self.assertEqual((payload, state), (None, "invalid"), repr(bad))
		# Tanda tangan sah tetapi PR lain → tidak dibenarkan.
		self.assertFalse(stripe_checkout._checkout_authorized(pr_b, token, need="pay"))
		self.assertTrue(stripe_checkout._checkout_authorized(pr_a, token, need="pay"))

	def test_token_expires_by_time(self):
		past = time.time() - 10_000
		token = checkout_token.issue_link_token("ACC-PRQ-TEST-EXP", ttl_hours=1, now=past)
		payload, state = checkout_token.decode_link_token(token)
		self.assertEqual(state, "expired")
		self.assertEqual(payload["pr"], "ACC-PRQ-TEST-EXP")
		self.assertFalse(stripe_checkout._checkout_authorized("ACC-PRQ-TEST-EXP", token, need="pay"))
		# Halaman checkout papar mesej LUPUT (bukan redirect ke login). PR ini
		# tidak dicipta di DB — exists() di-patch supaya laluan halaman diuji.
		with patch.object(frappe.db, "exists", new=lambda *a, **k: True):
			notice = checkout_page._unauthorized_notice("ACC-PRQ-TEST-EXP", token)
		self.assertEqual(notice["kind"], "expired")

	def test_link_ttl_reads_travel_settings_with_default(self):
		settings = frappe.get_cached_doc("Travel Settings")
		default = checkout_token.DEFAULT_LINK_TTL_HOURS
		self.assertEqual(checkout_token.link_ttl_hours(),
		                 int(getattr(settings, "payment_link_expiry_hours", 0) or 0) or default)

	# ══════════════════════════════════════════════
	# URL DESK — token disertakan; Guest boleh buka checkout
	# ══════════════════════════════════════════════

	def test_desk_url_carries_signed_token(self):
		b, so, out, params = self._make_link()
		self.assertIn("t", params)
		self.assertEqual(params["src"], "desk")
		self.assertEqual(params["ref"], b.booking_number)
		payload, state = checkout_token.decode_link_token(params["t"])
		self.assertEqual((state, payload["pr"]), ("ok", self.pr))
		self.assertEqual(out["link_valid_hours"], checkout_token.link_ttl_hours())

	def test_guest_opens_context_and_page_with_link_token(self):
		b, so, _out, params = self._make_link()
		frappe.set_user("Guest")
		ctx = stripe_checkout.get_checkout_context(self.pr, params["t"])
		self.assertEqual(ctx["status"], "ok")
		self.assertTrue(ctx["client_secret"])
		self.assertAlmostEqual(ctx["amount"], float(so.grand_total), places=2)
		self.assertEqual(ctx["currency"], so.currency)

		# Halaman /checkout render borang (bukan notice, bukan redirect login):
		# amaun, rujukan booking, pageData sumber "desk" + token.
		context, html = self._page(pr=self.pr, t=params["t"], src="desk", ref=b.booking_number)
		self.assertFalse(context.get("link_notice"))
		self.assertFalse(context.already_paid)
		self.assertEqual(context.pr_name, self.pr)
		self.assertAlmostEqual(context.amount, float(so.grand_total), places=2)
		self.assertIn("Amount to Pay", html)
		self.assertIn("Booking %s" % b.booking_number, html)
		self.assertIn('"source": "desk"', html)
		self.assertIn(params["t"], html)

	def test_notice_pages_render_without_form(self):
		# Token luput / tidak salah / tiada token / PR tiada → halaman mesej
		# yang dirender penuh (sebelum ini 500: pageData dirender tanpa
		# pembolehub dalam keadaan notice), tanpa borang & tanpa Stripe.js.
		self._make_link()
		expired = checkout_token.issue_link_token(self.pr, ttl_hours=1, now=time.time() - 7200)
		tampered = expired[:-1] + ("0" if expired[-1] != "0" else "1")
		frappe.set_user("Guest")
		for token, expected in ((expired, "Payment Link Expired"),
		                        (tampered, "Payment Link Not Valid"),
		                        ("", "Payment Link Not Valid")):
			context, html = self._page(pr=self.pr, t=token, src="desk", ref="X")
			self.assertEqual(context.link_notice["title"], expected)
			self.assertIn(expected, html)
			self.assertNotIn("Amount to Pay", html)
			self.assertNotIn("payment-form", html)
			self.assertNotIn("js.stripe.com", html)
		# PR tidak wujud — respons yang sama (tiada oracle), bukan redirect.
		context, html = self._page(pr="ACC-PRQ-2026-99999", t="", src="desk")
		self.assertEqual(context.link_notice["kind"], "invalid")
		self.assertIn("Payment Link Not Valid", html)

	def test_paid_page_renders_public_confirmation_redirect(self):
		b, _so, _out, params = self._make_link()
		frappe.db.set_value("Payment Request", self.pr, "status", "Paid")
		frappe.set_user("Guest")
		context, html = self._page(pr=self.pr, t=params["t"], src="desk", ref=b.booking_number)
		self.assertTrue(context.already_paid)
		self.assertIn("Payment Complete", html)
		self.assertNotIn("payment-form", html)
		# Halaman pengesahan dibawa `pr` supaya boleh diakses Guest.
		self.assertIn('"&pr=" + encodeURIComponent(pr)', html)

	def test_guest_without_token_is_denied(self):
		self._make_link()
		frappe.set_user("Guest")
		self.assertFalse(stripe_checkout._checkout_authorized(self.pr, None, need="pay"))
		self.assertFalse(stripe_checkout._checkout_authorized(self.pr, "wrong", need="pay"))
		# Mesej generik (ValidationError "Payment request not found.") —
		# tingkah laku sedia ada endpoint; tiada oracle.
		with self.assertRaises(frappe.ValidationError):
			stripe_checkout.get_checkout_context(self.pr, None)
		with self.assertRaises(frappe.ValidationError):
			stripe_checkout.get_checkout_context(self.pr, "wrong")
		# Respons seragam — tiada oracle kewujudan PR.
		self.assertEqual(checkout_page._unauthorized_notice(self.pr, None)["kind"], "invalid")
		self.assertEqual(checkout_page._unauthorized_notice("NO-SUCH-PR", None)["kind"], "invalid")
		self.assertIsNone(checkout_page._unauthorized_notice(self.pr, _url_params(
			mtb._paylink_checkout_url(self.pr, "X"))["t"]))

	def test_link_token_is_pay_only(self):
		# Token pautan desk TIDAK membenarkan tindakan sesi wizard/portal.
		_b, _so, _out, params = self._make_link()
		frappe.set_user("Guest")
		self.assertFalse(stripe_checkout._checkout_authorized(self.pr, params["t"], need="session"))
		# Back tidak membatalkan PR staf; tiada emel Pending; tiada Hold Booking.
		self.assertEqual(stripe_checkout.cancel_checkout_payment(self.pr, params["t"]),
		                 {"status": "not_found"})
		self.assertEqual(stripe_checkout.mark_checkout_timeout(self.pr, params["t"]),
		                 {"status": "ignored"})
		with self.assertRaises(frappe.PermissionError):
			stripe_checkout.convert_booking_to_held(
				booking_number=_b.booking_number, t=params["t"], pr=self.pr)
		self.assertEqual(self._pr().docstatus, 1)

	# ══════════════════════════════════════════════
	# AMAUN — disahkan semula pada masa checkout
	# ══════════════════════════════════════════════

	def test_link_invalid_when_balance_changed(self):
		# Bayaran lain telah masuk selepas pautan dijana → pautan tidak boleh
		# mengcaj melebihi baki. PR lapuk + intent dibatalkan.
		b, so, _out, params = self._make_link()
		frappe.db.set_value("Sales Order", so.name, "advance_paid",
		                    float(so.grand_total) - 10.0)
		# Customer membuka pautan lama sebagai Guest.
		frappe.set_user("Guest")
		ctx = stripe_checkout.get_checkout_context(self.pr, params["t"])
		self.assertEqual(ctx, {"status": "link_invalid", "reason": "balance_changed"})
		self.assertEqual(self._pr().docstatus, 2)
		intent_id = frappe.cache().get_value("checkout_intent_" + self.pr)
		# Pemetaan intent dibuang bersama PR; intent Stripe telah dibatalkan.
		self.assertIsNone(intent_id)
		cached_ids = [i for i in self.fake_stripe.intents.values()
		              if (i.metadata or {}).get("payment_request") == self.pr]
		self.assertTrue(cached_ids)
		self.assertTrue(all(i.status == "canceled" for i in cached_ids))

	def test_partial_link_within_balance_stays_valid(self):
		# Pautan separa (RM 100) kekal sah selagi ≤ baki.
		_b, so, _out, params = self._make_link(amount=100.0)
		self.assertGreater(float(so.grand_total), 100.0)
		frappe.set_user("Guest")
		ctx = stripe_checkout.get_checkout_context(self.pr, params["t"])
		self.assertEqual(ctx["status"], "ok")
		self.assertAlmostEqual(ctx["amount"], 100.0, places=2)

	def test_link_invalid_when_pr_cancelled(self):
		_b, _so, _out, params = self._make_link()
		doc = frappe.get_doc("Payment Request", self.pr)
		doc.flags.ignore_permissions = True
		doc.cancel()
		frappe.set_user("Guest")
		self.assertEqual(stripe_checkout.get_checkout_context(self.pr, params["t"]),
		                 {"status": "link_invalid", "reason": "cancelled"})

	def test_link_invalid_when_booking_cancelled(self):
		b, _so, _out, params = self._make_link()
		frappe.db.set_value("Booking", b.name, "status", "Cancelled")
		frappe.set_user("Guest")
		self.assertEqual(stripe_checkout.get_checkout_context(self.pr, params["t"]),
		                 {"status": "link_invalid", "reason": "booking_closed"})

	# ══════════════════════════════════════════════
	# INTENT STRIPE — laput / tidak padan → minta baharu (tiada caj salah)
	# ══════════════════════════════════════════════

	def test_expired_stripe_intent_is_reminted(self):
		_b, so, _out, params = self._make_link()
		old_id = frappe.cache().get_value("checkout_intent_" + self.pr)
		self.fake_stripe.intents[old_id].status = "canceled"   # Stripe: intent laput
		frappe.set_user("Guest")
		ctx = stripe_checkout.get_checkout_context(self.pr, params["t"])
		self.assertEqual(ctx["status"], "ok")
		new_id = frappe.cache().get_value("checkout_intent_" + self.pr)
		self.assertNotEqual(new_id, old_id)
		created = self.fake_stripe.intents[new_id]
		self.assertAlmostEqual(created.amount / 100.0, float(so.grand_total), places=2)
		self.assertEqual(created.metadata["payment_request"], self.pr)

	def test_intent_with_wrong_amount_is_not_charged(self):
		# Nombor siri PR boleh digunakan semula — intent lama yang menunjuk
		# amaun lain TIDAK dipercayai; intent baharu berjumlah amaun disahkan.
		_b, so, _out, params = self._make_link()
		old_id = frappe.cache().get_value("checkout_intent_" + self.pr)
		self.fake_stripe.intents[old_id].amount = 9900 * 100
		frappe.set_user("Guest")
		ctx = stripe_checkout.get_checkout_context(self.pr, params["t"])
		self.assertEqual(ctx["status"], "ok")
		self.assertAlmostEqual(ctx["amount"], float(so.grand_total), places=2)
		self.assertNotEqual(frappe.cache().get_value("checkout_intent_" + self.pr), old_id)

	# ══════════════════════════════════════════════
	# LUPUT SELEPAS BAYARAN BERJAYA
	# ══════════════════════════════════════════════

	def test_payment_success_closes_link(self):
		b, _so, _out, params = self._make_link()
		token = params["t"]
		self.assertTrue(frappe.cache().get_value("checkout_intent_" + self.pr))

		def _fake_set_as_paid(self):
			frappe.db.set_value("Payment Request", self.name, "status", "Paid")

		# Laluan webhook/fallback sebenar: set_as_paid → commit → revoke.
		with patch.object(frappe.db, "rollback", new=lambda *a, **k: None), \
			patch.object(prm.PaymentRequest, "set_as_paid", _fake_set_as_paid), \
			patch.object(so_helpers, "_settle_order_discount_residue",
			             new=lambda *a, **k: None), \
			patch.object(stripe_checkout, "_revoke_checkout_link",
			             wraps=stripe_checkout._revoke_checkout_link) as revoke:
			self.assertTrue(stripe_checkout._mark_payment_request_paid(self.pr))
		revoke.assert_called_once_with(self.pr)
		self.assertEqual(self._pr().status, "Paid")
		self.assertIsNone(frappe.cache().get_value("checkout_intent_" + self.pr))

		# Pautan yang sama dibuka SEMULA (token masih dalam tempoh sah) →
		# tiada client_secret, papar "already paid".
		frappe.set_user("Guest")
		ctx = stripe_checkout.get_checkout_context(self.pr, token)
		self.assertEqual(ctx, {"status": "already_paid"})
		# Token cache wizard/portal bagi PR ni (jika ada) turut dibuang.
		frappe.cache().set_value("checkout_token_" + self.pr, "x")
		stripe_checkout.get_checkout_context(self.pr, token)
		self.assertIsNone(frappe.cache().get_value("checkout_token_" + self.pr))

		context, html = self._page(pr=self.pr, t=token, src="desk", ref=b.booking_number)
		self.assertTrue(context.already_paid)
		self.assertIn("Payment Complete", html)

	# ══════════════════════════════════════════════
	# HALAMAN PULANGAN AWAM + MODAL DESK
	# ══════════════════════════════════════════════

	def test_wizard_confirmation_requires_real_pr(self):
		b, _so, _out, _params = self._make_link()
		frappe.set_user("Guest")
		# `pr` rekaan / milik booking lain tidak lagi melangkau semakan.
		with self.assertRaises(frappe.PermissionError):
			pricing.get_wizard_confirmation(b.booking_number, pr="ACC-PRQ-NOT-REAL")
		with self.assertRaises(frappe.PermissionError):
			pricing.get_wizard_confirmation("NO-SUCH-BOOKING", pr=self.pr)
		out = pricing.get_wizard_confirmation(b.booking_number, pr=self.pr)
		self.assertEqual(out["booking_number"], b.booking_number)

	def test_active_links_listing_issues_tokens(self):
		# Modal desk ("Copy"/"Open"/QR/emel) membina URL semula bagi PR aktif
		# — setiap URL membawa token yang sah untuk PR berkenaan.
		b, _so, _out, _params = self._make_link()
		data = mtb.get_booking_payment_links(booking=b.name)
		self.assertEqual(data["link_valid_hours"], checkout_token.link_ttl_hours())
		self.assertEqual(len(data["links"]), 1)
		link = data["links"][0]
		self.assertEqual(link["payment_request"], self.pr)
		params = _url_params(link["checkout_url"])
		payload, state = checkout_token.decode_link_token(params["t"])
		self.assertEqual((state, payload["pr"], params["src"]), ("ok", self.pr, "desk"))
		self.assertTrue(link["qr"].startswith("data:image/svg+xml"))

	# ══════════════════════════════════════════════
	# HOST — checkout kekal di host asal customer; pilihan site utk pautan desk
	# ══════════════════════════════════════════════

	def test_wizard_checkout_url_follows_request_host(self):
		# frappe.utils.get_url() memeriksa conf.host_name DAHULU — site yang
		# dilayani di berbilang hostname (test/dev → site sama) dahulu
		# menghantar checkout ke hostname canonical. URL kini dibina atas
		# origin request (host yang browser guna).
		b, so = self._make_case()
		self._require_stripe()
		stub = SimpleNamespace(host="test.rpwp.my", scheme="https",
		                       headers={"X-Forwarded-Proto": "https"})
		orig_request = getattr(frappe.local, "request", None)
		frappe.local.request = stub
		try:
			out = stripe_checkout._create_payment_intent_impl(
				sales_order=so.name, amount=float(so.grand_total),
				source="wizard", booking_number=b.booking_number)
			self.assertTrue(out["checkout_url"].startswith("https://test.rpwp.my/checkout?"),
			                out["checkout_url"])
		finally:
			if orig_request is None:
				if hasattr(frappe.local, "request"):
					delattr(frappe.local, "request")
			else:
				frappe.local.request = orig_request

	def test_checkout_url_falls_back_to_host_name_outside_request(self):
		# Tanpa request (webhook/scheduler/konsol) → conf.host_name.
		b, _so = self._make_case()
		url = mtb._paylink_checkout_url(self.pr if hasattr(self, "pr") else "ACC-PRQ-X", b.booking_number)
		if frappe.conf.host_name:
			self.assertTrue(url.startswith(str(frappe.conf.host_name).rstrip("/")), url)

	def test_desk_link_host_selection(self):
		b, so, _out, _params = self._make_link()
		self._set_public_hosts("https://test.rpwp.my\nhttps://dev.rpwp.my\n")

		# Pilihan sah — URL atas origin dipilih, token masih utk PR ni.
		url_test = mtb._paylink_checkout_url(self.pr, b.booking_number, host="https://test.rpwp.my")
		self.assertTrue(url_test.startswith("https://test.rpwp.my/checkout?"), url_test)
		payload, state = checkout_token.decode_link_token(_url_params(url_test)["t"])
		self.assertEqual((state, payload["pr"]), ("ok", self.pr))

		# Bentuk tanpa scheme → dipadankan dengan origin dibenarkan.
		self.assertTrue(mtb._paylink_checkout_url(
			self.pr, b.booking_number, host="test.rpwp.my").startswith("https://test.rpwp.my/"))
		# Path/query tersertir dalam origin dibersihkan.
		self.assertTrue(mtb._paylink_checkout_url(
			self.pr, b.booking_number, host="https://test.rpwp.my/paid?x=1").startswith("https://test.rpwp.my/checkout?"))
		# Host asing DITOLAK → fallback origin pertama yang dibenarkan.
		url_bad = mtb._paylink_checkout_url(self.pr, b.booking_number, host="https://evil.example.com")
		self.assertFalse(url_bad.startswith("https://evil.example.com"), url_bad)
		self.assertTrue(url_bad.startswith("https://test.rpwp.my/"))
		# Host kosong → LALAI = origin pertama yang dikonfigurasi (staf boleh
		# tukar melalui dropdown). Tanpa konfigurasi → origin semasa/host_name
		# (diliputi test_checkout_url_falls_back_to_host_name_outside_request).
		url_cur = mtb._paylink_checkout_url(self.pr, b.booking_number)
		self.assertTrue(url_cur.startswith("https://test.rpwp.my/checkout?"), url_cur)

		# Modal: senarai hosts + host terpilih + URL/QR dibina semula atasnya.
		data = mtb.get_booking_payment_links(booking=b.name, host="https://test.rpwp.my")
		self.assertEqual(data["host"], "https://test.rpwp.my")
		self.assertIn("https://test.rpwp.my", data["hosts"])
		self.assertIn("https://dev.rpwp.my", data["hosts"])
		self.assertTrue(data["links"][0]["checkout_url"].startswith("https://test.rpwp.my/checkout?"))

		# Jana pautan baharu dengan host pilihan (kelakuan sedia ada: PR lama
		# yang belum Paid bagi SO sama dibatalkan → guna PR baharu selepas ni).
		out2 = mtb.create_booking_payment_link(
			booking=b.name, sales_orders=[so.name], host="https://test.rpwp.my")
		self.assertTrue(out2["checkout_url"].startswith("https://test.rpwp.my/checkout?"))
		self.assertEqual(out2["host"], "https://test.rpwp.my")

		# Emel pautan — URL dalam mesej atas origin dipilih.
		sent = []
		with patch.object(frappe, "sendmail", new=lambda **kw: sent.append(kw)):
			mtb.send_booking_payment_email(
				booking=b.name, payment_requests=out2["payment_requests"],
				host="https://test.rpwp.my")
		self.assertTrue(sent)
		self.assertIn("https://test.rpwp.my/checkout?", sent[0]["message"])
