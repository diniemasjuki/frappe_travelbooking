# travel_booking/api/sales_team/period_close.py
#
# TUTUP BULAN (v81) — finalisasi tier & bonus bagi satu period (YYYY-MM).
#
# Aliran (Travel Manager > Sales > Tutup Bulan & Payout):
#   1. Tutup bulan P — bulan yang SUDAH TAMAT sahaja; boleh diulang
#      (idempoten) selepas sebarang pembetulan:
#        • snapshot FX baris Base Approved pada kadar tarikh akhir bulan;
#        • setiap group: jualan DILULUSKAN (mata wang HQ) → tier tercapai →
#          bonus_rate = tier − base;
#        • baris Tier Bonus bagi setiap baris Base (asas jualan × bonus_rate,
#          dalam mata wang order — tiada FX pada payout ahli);
#        • baris Head of Sales Bonus = head_bonus% × jualan diluluskan group,
#          dalam mata wang HQ, dipecah ikut SYARIKAT HASIL (menanggung beban);
#        • baris bonus yang sudah masuk payout / dibayar TIDAK diubah —
#          selisih pada penutupan semula menjadi baris Adjustment;
#        • snapshot Sales Period Close (satu dokumen per period) untuk audit.
#   2. Payout (sales_payout.py) hanya bagi period yang sudah ditutup.
#
# Baris Base yang ditolak selepas tutup bulan menarik baris bonusnya
# (kaskad _cascade_dependents pada enjin ledger).

import frappe
from frappe import _
from frappe.utils import cint, flt, get_last_day, getdate, now_datetime

from travel_booking.api.sales_team import commission_writeback
from travel_booking.api.sales_team.commission_sync import (
	SETTLED_STATUSES,
	STATUS_APPROVED,
	STATUS_IN_PAYOUT,
	STATUS_PAID,
	TYPE_ADJUSTMENT,
	TYPE_BASE,
	TYPE_HOS_BONUS,
	TYPE_TIER_BONUS,
	_note,
	_refresh_hq,
)
from travel_booking.api.sales_team.lookup import (
	base_rate_for,
	get_rate_to_hq,
	get_settings,
	resolve_paying_company,
)
from travel_booking.api.sales_team.tiers import resolve_tier_rate


def parse_period(period: str, require_ended: bool = True) -> tuple[str, str, str]:
	"""(period YYYY-MM, tarikh pertama, tarikh akhir) — tolak format salah
	dan, jika require_ended, bulan yang belum selesai."""
	text = (period or "").strip()
	try:
		first = getdate(f"{text}-01")
	except Exception:
		first = None
	if not first or first.strftime("%Y-%m") != text:
		frappe.throw(_("Period mesti dalam format YYYY-MM."))
	last = get_last_day(first)
	if require_ended and last >= getdate():
		frappe.throw(
			_("Bulan {0} belum tamat — tutup bulan hanya untuk bulan yang sudah selesai.").format(
				text
			)
		)
	return text, str(first), str(last)


def _tiers(group: str | None) -> list[dict]:
	if not group:
		return []
	return frappe.get_all(
		"Sales Group Tier",
		filters={"parent": group, "parenttype": "Sales Group"},
		fields=["min_amount", "rate_percent"],
		order_by="min_amount asc",
	)


def _member_count(group: str) -> int:
	node = frappe.db.get_value("Sales Group", group, "sales_person_node")
	if not node:
		return 0
	return cint(
		frappe.db.sql(
			"""
			SELECT COUNT(*) FROM `tabSales Person` sp
			JOIN `tabSales Person` n ON n.name = %s
			WHERE sp.is_group = 0 AND sp.enabled = 1
			  AND sp.lft BETWEEN n.lft AND n.rgt
			""",
			(node,),
		)[0][0]
	)


def clawed_back_names() -> set[str]:
	"""Nama baris yang sudah ditarik balik (mempunyai baris Clawback dengan
	reverses = baris itu) — jualannya TIDAK dikira walaupun baris asal kekal
	In Payout / Paid (keadaan pembayaran sebenar dikekalkan)."""
	return set(
		frappe.get_all(
			"Sales Commission",
			filters={"is_reversal": 1, "reverses": ("is", "set")},
			pluck="reverses",
			limit_page_length=0,
		)
	)


def _approved_base_rows(period: str) -> list[dict]:
	"""Baris Base diluluskan bagi period (termasuk yang sudah masuk payout /
	dibayar — jumlah mereka kekal dalam penilaian tier), KECUALI yang sudah
	ditarik balik melalui clawback (jualan void)."""
	rows = frappe.get_all(
		"Sales Commission",
		filters={
			"commission_type": TYPE_BASE,
			"is_reversal": 0,
			"period": period,
			"status": ("in", [STATUS_APPROVED, STATUS_IN_PAYOUT, STATUS_PAID]),
		},
		fields=[
			"name", "sales_person", "sales_group", "sales_order", "booking", "company",
			"currency", "paying_company", "payout_currency", "stacked_affiliate",
			"sales_amount", "commission_amount", "fx_rate_to_hq", "sales_amount_hq",
			"commission_amount_hq", "status", "period",
		],
		order_by="creation asc",
	)
	clawed = clawed_back_names()
	return [r for r in rows if r.name not in clawed]


def _split_by_company(total: float, shares: dict[str, float]) -> list[tuple[str, float]]:
	"""Agihkan `total` ikut nisbah `shares` (jualan diluluskan setiap syarikat
	hasil) — baki pembundaran jatuh pada bahagian terbesar supaya jumlah
	tepat sama dengan total."""
	weight = flt(sum(flt(s) for s in shares.values()), 2)
	if weight <= 0 or not shares:
		return []
	ordered = sorted(shares.items(), key=lambda kv: -flt(kv[1]))
	out = [(company, flt(total * flt(share) / weight, 2)) for company, share in ordered]
	largest = out[0]
	out[0] = (largest[0], flt(largest[1] + total - sum(a for _c, a in out), 2))
	return out


def _upsert_tier_bonus(base: dict, bonus_rate: float, tier_rate: float, base_rate: float,
		period: str, last: str, write: bool) -> str:
	"""'created' | 'updated' | 'unchanged' | 'skipped' (baris sudah
	merupakan sebahagian daripada payout / sudah dibayar)."""
	amount = flt(flt(base.sales_amount) * bonus_rate / 100.0, 2)
	existing = frappe.db.get_value(
		"Sales Commission",
		{"base_commission": base.name, "commission_type": TYPE_TIER_BONUS, "is_reversal": 0},
		["name", "status", "commission_amount", "notes"],
		as_dict=True,
	)
	note = (f"Tutup bulan {period}: tier {tier_rate:g}% − base {base_rate:g}% = "
		f"{bonus_rate:g}% × asas jualan {base.sales_amount:g} {base.currency or ''} "
		f"(baris {base.name}).")
	if existing and existing.status in SETTLED_STATUSES:
		return "skipped"
	if existing:
		if flt(existing.commission_amount) == amount and existing.status == STATUS_APPROVED:
			return "unchanged"
		if not write:
			return "updated"
		frappe.db.set_value(
			"Sales Commission",
			existing.name,
			{
				"status": STATUS_APPROVED,
				"commission_amount": amount,
				"rate_percent": bonus_rate,
				"sales_amount": base.sales_amount,
				"currency": base.currency,
				"company": base.company,
				"paying_company": base.paying_company,
				"payout_currency": base.payout_currency,
				"notes": _note(existing.notes, note),
			},
		)
		_refresh_hq(existing.name, live=True, as_of=last)
		return "updated"
	if not write:
		return "created"
	doc = frappe.get_doc(
		{
			"doctype": "Sales Commission",
			"sales_person": base.sales_person,
			"sales_group": base.sales_group,
			"commission_type": TYPE_TIER_BONUS,
			"status": STATUS_APPROVED,
			"period": period,
			"sales_order": base.sales_order,
			"booking": base.booking,
			"company": base.company,
			"currency": base.currency,
			"paying_company": base.paying_company,
			"payout_currency": base.payout_currency,
			"stacked_affiliate": base.stacked_affiliate,
			"sales_amount": base.sales_amount,
			"rate_percent": bonus_rate,
			"commission_amount": amount,
			"base_commission": base.name,
			"notes": note,
		}
	).insert(ignore_permissions=True)
	_refresh_hq(doc.name, live=True, as_of=last)
	return "created"


def _upsert_head_bonus(plan: dict, period: str, hq: str, write: bool) -> dict:
	"""Bonus Head of Sales bagi satu group/period. Baris yang BELUM
	merupakan sebahagian daripada payout dipadam dan dikira semula; jumlah
	yang sudah diselesaikan (bonus + adjustment) dikira sebagai "dah dibayar"
	— baki positif → baris bonus baru untuk HoS semasa, baki negatif → baris
	Adjustment bagi penerima lama."""
	group = plan["sales_group"]
	out = {"head_bonus_hq": 0.0, "adjustment_hq": 0.0, "created": 0, "skipped": 0, "note": ""}
	existing = frappe.get_all(
		"Sales Commission",
		filters={
			"sales_group": group,
			"commission_type": ("in", [TYPE_HOS_BONUS, TYPE_ADJUSTMENT]),
			"is_reversal": 0,
			"period": period,
		},
		fields=["name", "status", "sales_person", "commission_amount_hq", "company",
			"commission_type"],
	)
	settled = [r for r in existing if r.status in SETTLED_STATUSES]
	for row in existing:
		if row.status not in SETTLED_STATUSES and write:
			frappe.delete_doc("Sales Commission", row.name, ignore_permissions=True, force=True)

	pct = flt(plan["head_bonus_percent"])
	expected = flt(plan["approved_sales_hq"] * pct / 100.0, 2)
	settled_total = flt(sum(flt(r.commission_amount_hq) for r in settled), 2)
	remaining = flt(expected - settled_total, 2)
	head = frappe.db.get_value("Sales Group", group, "head_of_sales") if group else None
	head_name = frappe.db.get_value("Sales Person", head, "sales_person_name") if head else None
	plan["head_of_sales"] = head
	plan["head_name"] = head_name

	if settled and any(r.sales_person != head for r in settled):
		out["note"] = "Bonus HoS yang sudah dibayar adalah untuk HoS lain — baki dikira atas jumlah keseluruhan."
	out["head_bonus_hq"] = expected
	if abs(remaining) < 0.005:
		return out

	if remaining > 0:
		if not head:
			out["note"] = "Group tiada Head of Sales — bonus HoS tidak dihasilkan."
			return out
		paying_company, payout_currency = resolve_paying_company(head)
		note_tail = (f"Tutup bulan {period}: bonus HoS {pct:g}% × jualan diluluskan group "
			f"{plan['group_name'] or group} {plan['approved_sales_hq']:,.2f} {hq}")
		if settled:
			note_tail += f" (baki selepas {settled_total:,.2f} {hq} yang sudah dibayar)"
		created = 0.0
		for company, amount in _split_by_company(remaining, plan["company_shares"]):
			if amount <= 0:
				continue
			if write:
				frappe.get_doc(_head_row(head, group, period, company, hq, amount, pct,
					paying_company, payout_currency, TYPE_HOS_BONUS, note_tail + ".")).insert(
					ignore_permissions=True)
			out["created"] += 1
			created += amount
		out["head_bonus_hq"] = flt(created, 2)
		return out

	# Baki negatif → Adjustment bagi penerima lama (selisih pembetulan).
	recipient = settled[0].sales_person
	company = settled[0].company or get_settings()["hq_company"]
	paying_company, payout_currency = resolve_paying_company(recipient)
	note = (f"Tutup bulan {period}: pelarasan bonus HoS {plan['group_name'] or group} — "
		f"jumlah sebenar {expected:,.2f} {hq} lawan {settled_total:,.2f} {hq} yang sudah dibayar.")
	if write:
		frappe.get_doc(_head_row(recipient, group, period, company, hq, remaining, 0,
			paying_company, payout_currency, TYPE_ADJUSTMENT, note)).insert(ignore_permissions=True)
	out["adjustment_hq"] = remaining
	return out


def _head_row(sales_person, group, period, company, hq, amount, pct, paying_company,
		payout_currency, commission_type, note) -> dict:
	"""Baris bonus HoS / pelarasan — dalam mata wang HQ (asas jualan group
	dinilai dalam HQ), beban kos pada `company` (syarikat hasil)."""
	return {
		"doctype": "Sales Commission",
		"sales_person": sales_person,
		"sales_group": group,
		"commission_type": commission_type,
		"status": STATUS_APPROVED,
		"period": period,
		"company": company,
		"currency": hq,
		"paying_company": paying_company,
		"payout_currency": payout_currency,
		"sales_amount": flt(amount * 100.0 / pct, 2) if pct > 0 else 0.0,
		"rate_percent": pct,
		"commission_amount": amount,
		"fx_rate_to_hq": 1.0,
		"hq_currency": hq,
		"sales_amount_hq": flt(amount * 100.0 / pct, 2) if pct > 0 else 0.0,
		"commission_amount_hq": amount,
		"notes": note,
	}


def _write_snapshot(period: str, plans: list[dict], result: dict, hq: str) -> None:
	doc = (
		frappe.get_doc("Sales Period Close", period)
		if frappe.db.exists("Sales Period Close", period)
		else frappe.get_doc({"doctype": "Sales Period Close", "period": period})
	)
	doc.flags.in_period_close = True
	doc.closed_by = frappe.session.user
	doc.closed_on = now_datetime()
	doc.evaluation_currency = hq
	doc.groups_closed = len(plans)
	doc.base_rows = result["base_rows"]
	doc.tier_bonus_hq = result["tier_bonus_hq"]
	doc.head_bonus_hq = result["head_bonus_hq"]
	doc.adjustments_hq = result["adjustments_hq"]
	doc.notes = _note(
		doc.notes,
		f"Tutup bulan: {result['created']} baris bonus baharu, {result['updated']} dikemas kini,"
		f" {result['skipped_settled']} sudah dibayar (tidak diubah).",
	)
	doc.set(
		"groups",
		[
			{
				"sales_group": p["sales_group"],
				"group_name": p["group_name"],
				"head_of_sales": p["head_of_sales"],
				"members": p["members"],
				"base_rows": p["base_rows"],
				"approved_sales_hq": p["approved_sales_hq"],
				"base_rate_percent": p["base_rate_percent"],
				"tier_rate_percent": p["tier_rate_percent"],
				"bonus_rate_percent": p["bonus_rate_percent"],
				"tier_bonus_hq": p["tier_bonus_hq"],
				"head_bonus_percent": p["head_bonus_percent"],
				"head_bonus_hq": p["head_bonus_hq"],
				"note": p["note"],
			}
			for p in plans
		],
	)
	doc.save(ignore_permissions=True)
	result["closed_on"] = doc.closed_on
	result["closed_by"] = doc.closed_by


def close_month(period: str, dry_run: bool = False) -> dict:
	"""Tutup (atau pra-tonton, dry_run) satu period. Pulangkan ringkasan
	setiap group + kiraan baris — dipaparkan pada Travel Manager."""
	period, _first, last = parse_period(period, require_ended=not dry_run)
	settings = get_settings()
	hq = settings["evaluation_currency"]
	write = not dry_run

	rows = _approved_base_rows(period)
	warnings: list[str] = []
	stale_seen: set[str] = set()

	# (1) Snapshot FX baris Approved pada kadar tarikh akhir bulan. Baris
	# yang sudah masuk payout / dibayar kekal dengan snapshot kelulusannya.
	for row in rows:
		if row.currency and row.currency != hq:
			rate, rate_date = get_rate_to_hq(row.currency, last)
			if (
				rate
				and rate_date
				and row.currency not in stale_seen
				and (getdate(last) - getdate(rate_date)).days > cint(settings["fx_max_age_days"])
			):
				stale_seen.add(row.currency)
				warnings.append(
					f"Kadar {row.currency} → {hq} bagi {period} menggunakan rekod {rate_date} "
					f"(lebih lapuk daripada {cint(settings['fx_max_age_days'])} hari)."
				)
		if row.status != STATUS_APPROVED:
			continue
		if write:
			_refresh_hq(row.name, live=True, as_of=last)
			row.update(
				frappe.db.get_value(
					"Sales Commission", row.name,
					["sales_amount_hq", "commission_amount_hq", "fx_rate_to_hq"], as_dict=True,
				)
			)
		else:
			rate, _rate_date = get_rate_to_hq(row.currency, last)
			if rate:
				row["fx_rate_to_hq"] = rate
				row["sales_amount_hq"] = flt(flt(row.sales_amount) * rate, 2)
				row["commission_amount_hq"] = flt(flt(row.commission_amount) * rate, 2)

	# (2) Penilaian setiap group — jualan diluluskan (HQ) menentukan tier.
	# Group yang jualannya SEMUA dibatalkan selepas tutup bulan tetap
	# diproses (tiada baris diluluskan) supaya bonus HoS yang sudah dibayar
	# dilarkan melalui Adjustment.
	by_group: dict[str | None, list[dict]] = {}
	for row in rows:
		by_group.setdefault(row.sales_group, []).append(row)
	for group in frappe.get_all(
		"Sales Commission",
		filters={
			"period": period,
			"commission_type": ("in", [TYPE_HOS_BONUS, TYPE_ADJUSTMENT]),
			"is_reversal": 0,
		},
		pluck="sales_group",
		distinct=True,
		order_by=None,
	):
		if group and group not in by_group:
			by_group[group] = []

	plans: list[dict] = []
	created = updated = skipped = adjustments = 0
	for group in sorted(by_group, key=lambda g: (g is None, g or "")):
		members = by_group[group]
		total_hq = flt(sum(flt(r.sales_amount_hq) for r in members), 2)
		base_rate = flt(base_rate_for(group))
		resolved = resolve_tier_rate(_tiers(group), total_hq)
		tier_rate = flt(resolved["rate_percent"]) if resolved else base_rate
		bonus_rate = max(0.0, flt(tier_rate - base_rate, 6))
		shares: dict[str, float] = {}
		for r in members:
			shares[r.company] = flt(shares.get(r.company, 0) + flt(r.sales_amount_hq), 2)

		plan = {
			"sales_group": group,
			"group_name": frappe.db.get_value("Sales Group", group, "group_name") if group else None,
			"members": _member_count(group) if group else len({r.sales_person for r in members}),
			"base_rows": len(members),
			"approved_sales_hq": total_hq,
			"base_rate_percent": base_rate,
			"tier_rate_percent": tier_rate,
			"bonus_rate_percent": bonus_rate,
			"head_bonus_percent": flt(
				frappe.db.get_value("Sales Group", group, "head_bonus_percent") if group else 0
			),
			"company_shares": shares,
			"tier_bonus_hq": 0.0,
			"head_bonus_hq": 0.0,
			"adjustment_hq": 0.0,
			"head_of_sales": None,
			"head_name": None,
			"note": "",
		}

		# (3) Tier Bonus — bagi setiap baris Base group ini.
		for row in members:
			if bonus_rate > 0 and flt(row.sales_amount) > 0:
				outcome = _upsert_tier_bonus(
					row, bonus_rate, tier_rate, base_rate, period, last, write
				)
				created += int(outcome == "created")
				updated += int(outcome == "updated")
				skipped += int(outcome == "skipped")
		# Jumlah bonus ahli period ini = hak seluruh jualan diluluskan (termasuk
		# bahagian yang sudah dibayar) — bukan jumlah ciptaan larian semasa.
		plan["tier_bonus_hq"] = flt(total_hq * bonus_rate / 100.0, 2)

		# (4) Bonus Head of Sales (tiada group → tiada HoS → tiada bonus).
		if group:
			out = _upsert_head_bonus(plan, period, hq, write)
			plan["head_bonus_hq"] = flt(out["head_bonus_hq"], 2)
			plan["adjustment_hq"] = flt(out["adjustment_hq"], 2)
			plan["note"] = out["note"]
			created += out["created"]
			adjustments += flt(out["adjustment_hq"], 2)
		plan["company_shares"] = [
			{"company": company, "amount_hq": flt(share, 2)}
			for company, share in sorted(shares.items(), key=lambda kv: str(kv[0]))
		]
		plans.append(plan)

	result = {
		"period": period,
		"last_date": last,
		"dry_run": dry_run,
		"evaluation_currency": hq,
		"groups": plans,
		"base_rows": len(rows),
		"tier_bonus_hq": flt(sum(p["tier_bonus_hq"] for p in plans), 2),
		"head_bonus_hq": flt(sum(p["head_bonus_hq"] for p in plans), 2),
		"adjustments_hq": flt(adjustments, 2),
		"created": created,
		"updated": updated,
		"skipped_settled": skipped,
		# [v82] dry-run → anggaran; larian sebenar dikemas kini selepas snapshot.
		"orders_written_back": len({r.sales_order for r in rows if r.sales_order}),
		"bookings_written_back": 0,
		"warnings": warnings,
	}
	if write and plans:
		_write_snapshot(period, plans, result, hq)
	# (5) [v82] Tulis balik kadar MUKTAMAD (base + tier terkunci snapshot) ke
	# rekod komisen Sales Order / Sales Invoice / Booking — SELEPAS snapshot
	# supaya kadar Sales Period Close Group (mod Akhir) yang terbaca.
	if write and get_settings()["writeback_sales_team"]:
		commission_writeback.clear_writeback_cache()
		wb = commission_writeback.writeback_for_period(period)
		result["orders_written_back"] = wb["orders"]
		result["bookings_written_back"] = wb["bookings"]
	return result
