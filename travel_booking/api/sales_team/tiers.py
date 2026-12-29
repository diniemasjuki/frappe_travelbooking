# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

"""Tier komisen Sales Group — fungsi TULUS (tiada akses DB) supaya senang
diuji dan digunakan semula oleh enjin serta API admin.

Model tier: setiap baris menyatakan "jualan group bulanan (mata wang HQ)
MULA daripada `min_amount` → kadar ahli `rate_percent` (kadar TOTAL, bukan
tambahan). Baris dengan `min_amount` terbesar yang ≤ jumlah jualan menang.
Baris pertama mesti bermula dari 0; baris terakhir tiada siling.

Contoh lalai (keputusan pemilik): 0 → 2%, 500,000.01 → 3%, 1,000,000 → 4%.
"""

from frappe.utils import flt


def default_tiers() -> list[dict]:
	"""Tier lalai untuk Sales Group baharu (2% / 3% / 4%)."""
	return [
		{"min_amount": 0.0, "rate_percent": 2.0},
		{"min_amount": 500000.01, "rate_percent": 3.0},
		{"min_amount": 1000000.0, "rate_percent": 4.0},
	]


def validate_tiers(tiers: list[dict] | None) -> list[str]:
	"""Senarai mesej ralat (kosong = sah). Group tanpa tier dibenarkan —
	ahli dapat kadar base sahaja."""
	errors: list[str] = []
	rows = [(flt(t.get("min_amount")), flt(t.get("rate_percent"))) for t in (tiers or [])]
	if not rows:
		return errors

	if flt(rows[0][0], 2) != 0:
		errors.append("Tier pertama mesti bermula daripada 0 (Group Sales From = 0).")

	previous: float | None = None
	for idx, (min_amount, rate) in enumerate(rows, start=1):
		if min_amount < 0:
			errors.append(f"Tier #{idx}: Group Sales From tidak boleh negatif.")
		if not (0 <= rate <= 100):
			errors.append(f"Tier #{idx}: Member Rate mesti antara 0 dan 100.")
		if previous is not None and flt(min_amount, 2) <= flt(previous, 2):
			errors.append(
				f"Tier #{idx}: Group Sales From mesti lebih besar daripada tier sebelumnya ({previous})."
			)
		previous = min_amount
	return errors


def resolve_tier_rate(tiers: list[dict] | None, total: float) -> dict | None:
	"""Tier yang TERCAPAI bagi `total` — baris min_amount terbesar yang ≤
	total. None jika tiada tier memenuhi (tiada tier, atau total negatif)."""
	best: dict | None = None
	for row in sorted((tiers or []), key=lambda t: flt(t.get("min_amount"))):
		min_amount = flt(row.get("min_amount"))
		if flt(total, 2) >= min_amount:
			best = {"min_amount": min_amount, "rate_percent": flt(row.get("rate_percent"))}
	return best


def next_tier(tiers: list[dict] | None, total: float) -> dict | None:
	"""Tier seterusnya yang BELUM dicapai — untuk paparan "RM x lagi ke tier
	y". `gap` = baki jualan (HQ currency) yang diperlukan."""
	for row in sorted((tiers or []), key=lambda t: flt(t.get("min_amount"))):
		min_amount = flt(row.get("min_amount"))
		if flt(total, 2) < min_amount:
			return {
				"min_amount": min_amount,
				"rate_percent": flt(row.get("rate_percent")),
				"gap": flt(min_amount - flt(total, 2), 2),
			}
	return None
