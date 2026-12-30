# travel_booking/api/checkout_token.py
#
# Token BERTANDATANGAN tanpa keadaan untuk pautan checkout — "payment link"
# yang dijana staf di desk (travel-manager) dan dihantar kepada customer
# melalui emel / WhatsApp / QR.
#
# Kenapa bukan token cache (checkout_token_<pr> — milik wizard/portal):
#   - token cache hidup dalam Redis cache yang TIDAK persisten di bench ni
#     (save "" + allkeys-lru): hilang bila Redis restart atau kunci di-evict;
#   - TTL 2 jam — terlalu pendek untuk pautan yang dihantar kepada customer
#     yang mungkin bukanya beberapa hari kemudian;
#   - modal desk perlu boleh BINA SEMULA URL / QR bagi PR aktif pada bila-bila
#     masa ("Copy"/"Open"/emel) tanpa menyimpan token di mana-mana.
#
# Format: base64url(JSON{"exp":..,"pr":..,"s":..}) + "." + hex(HMAC-SHA256)
#
# Skop "pay" SAHAJA: boleh buka checkout & bayar. Token pautan desk TIDAK
# membenarkan tindakan sesi wizard/portal — "Hold Booking", pembatalan
# Payment Request, emel Pending (endpoint tersebut menuntut token cache
# ATAU sesi pemilik/staf — rujuk _checkout_authorized(need="session")).
#
# Tarik balik: token luput ikut "exp". Selain itu ia hanya berguna selagi
# Payment Request AKTIF (docstatus 1, belum Paid/Cancelled) — semakan status
# dibuat di stripe_checkout.get_checkout_context(). Selepas bayaran berjaya
# (PR → Paid melalui webhook set_as_paid) pautan TERUS tidak boleh dibayar
# lagi: client_secret tidak lagi dikeluarkan, halaman papar "already paid".

import base64
import hashlib
import hmac
import json
import re
import time

import frappe

KEY_CONTEXT = b"travel_booking-checkout-token-v1"
SCOPE_PAY = "pay"

DEFAULT_LINK_TTL_HOURS = 72
MAX_LINK_TTL_HOURS = 24 * 30  # had atas tetapan staf — elak pautan kekal
_HEX64 = re.compile(r"[0-9a-f]{64}")


def _signing_key() -> bytes:
	"""Kunci HMAC diterbitkan daripada site encryption key (utiliti lama
	Frappe `get_encryption_key`, wujud di semua site) dengan domain
	separation — corak sama seperti signed URL Frappe sendiri
	(frappe/storage/url.py). Kunci berubah (cth. restore site tanpa
	encryption_key asal) meluputkan SEMUA pautan aktif — staf jana semula."""
	from frappe.utils.password import get_encryption_key

	return hashlib.sha256(KEY_CONTEXT + b":" + get_encryption_key().encode()).digest()


def link_ttl_hours() -> int:
	"""Tempoh sah pautan desk dalam jam — Travel Settings >
	payment_link_expiry_hours; kosong/0/luar had → default 72 jam.
	getattr dgn default: selamat sebelum `bench migrate` cipta lajur."""
	try:
		val = int(getattr(frappe.get_cached_doc("Travel Settings"),
		                  "payment_link_expiry_hours", 0) or 0)
	except Exception:
		val = 0
	if val <= 0:
		return DEFAULT_LINK_TTL_HOURS
	return min(val, MAX_LINK_TTL_HOURS)


def issue_link_token(pr: str, ttl_hours: int = None, scope: str = SCOPE_PAY,
					 now: float = None) -> str:
	"""Tandatangani pautan checkout bagi satu Payment Request. Bukan
	endpoint — dipanggil oleh manage_trip_booking._paylink_checkout_url()."""
	now = int(now if now is not None else time.time())
	ttl = link_ttl_hours() if ttl_hours is None else int(ttl_hours)
	payload = {"exp": now + ttl * 3600, "pr": pr, "s": scope}
	body = base64.urlsafe_b64encode(
		json.dumps(payload, separators=(",", ":"), sort_keys=True).encode()
	).decode().rstrip("=")
	signature = hmac.new(_signing_key(), body.encode(), hashlib.sha256).hexdigest()
	return body + "." + signature


def decode_link_token(token, now: float = None):
	"""Sahkan token pautan. Pulangkan (payload|None, status) dengan status:

	   "ok"       — tandatangan sah & belum luput (payload diisi)
	   "expired"  — tandatangan sah tapi "exp" telah lapse (payload diisi,
	                hanya untuk keperluan paparan mesej luput)
	   "invalid"  — segala-galanya yang lain (payload None)

	Pembandingan tandatangan guna hmac.compare_digest (constant-time)."""
	if not isinstance(token, str) or token.count(".") != 1:
		return None, "invalid"
	body, signature = token.strip().split(".")
	if not body or not _HEX64.fullmatch(signature):
		return None, "invalid"
	expected = hmac.new(_signing_key(), body.encode(), hashlib.sha256).hexdigest()
	if not hmac.compare_digest(expected, signature):
		return None, "invalid"
	try:
		payload = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))
		if not (isinstance(payload.get("pr"), str) and payload["pr"]
				and isinstance(payload.get("exp"), int)
				and isinstance(payload.get("s"), str)):
			raise ValueError("malformed payload")
	except Exception:
		return None, "invalid"
	if payload["exp"] < int(now if now is not None else time.time()):
		return payload, "expired"
	return payload, "ok"
