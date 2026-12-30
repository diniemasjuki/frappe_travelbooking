# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

"""TULIS BALIK KOMISEN (v82) — projeksi lejar Sales Commission ke atas
dokumen jualan supaya rekod komisen yang DIREKODKAN pada Sales Order /
Sales Invoice / Booking sentiasa mencerminkan rekod TERKINI.

Latar: atribusi sales person direkodkan pada SO.sales_team SEMASA tempahan
dibuat (kadar base awal), sedangkan komisen sebenar baharu muktamad pada
hujung bulan — tier group dinilai daripada prestasi group keseluruhan bulan
itu semasa TUTUP BULAN. Modul ini menyambung kedua-duanya:

  • MASA NYATA — dipanggil oleh enjin ledger (commission_sync.py) pada
    setiap perubahan SO / peralihan status SI / clawback; dan
  • TUTUP BULAN — dipanggil period_close.py selepas pass bonus, mengunci
    kadar akhir pada dokumen.

Mod paparan (Estimasi vs Akhir):
  • Akhir    — period baris sudah ditutup: bonus_rate = kadar TERKUNCI
               Sales Period Close Group (bonus_rate_percent snapshot).
  • Estimasi — period belum ditutup: bonus_rate = tier_semasa − base, di
               mana tier_semasa dinilai daripada prestasi group BULAN ITU
               sehingga kini (Σ sales_amount_hq baris Base hidup —
               Provisional + Approved + settled, tolak yang di-clawback;
               baris tanpa period diatribut ikut bulan `creation`). Nilai
               ini BERUBAH selagi prestasi group berubah, sehingga tarikh
               tutup payout.

Formula bersih per order × sales person (baris tidak Denied):
    net  = base.commission_amount + sales_amount × bonus_rate/100 + Σ clawback
    rate = net / base.sales_amount × 100
Bonus dikira semula DARIPADA KADAR (bukan dijumlah daripada baris bonus)
supaya konsisten walaupun baris Base berubah selepas tutup bulan dan belum
di-tutup semula — penutupan semula sentiasa membetulkan baris bonus.

Dokumen yang DITULIS (semuanya frappe.db.set_value update_modified=False —
TIDAK mencetus doc_events, tiada recursion, tiada version churn):
    • SO.sales_team / SI.sales_team (child "Sales Team"): commission_rate +
      incentives (medan standard ERPNext — kelihatan di Desk & laporan).
    • Booking: commission_amount / commission_rate / commission_status /
      commission_period (snapshot jumlah semua SO pada registri booking).

Baris komisen TANPA sales_order (HoS bonus, Adjustment, clawback manual)
tidak menulis ke mana-mana dokumen — ia milik payout, bukan per-order.

NOTA kebergantungan: modul ini SENGAJA tidak meng-import commission_sync
atau period_close (kedua-duanya meng-import modul ini) — fungsi berkaitan
diduplikasi kecil di sini supaya rantaian import kekal satu hala.
"""

import frappe
from frappe.utils import flt

from travel_booking.api.sales_team.lookup import base_rate_for, get_settings
from travel_booking.api.sales_team.tiers import resolve_tier_rate

TYPE_BASE = "Base"
TYPE_TIER_BONUS = "Tier Bonus"

STATUS_DENIED = "Denied"
# Baris yang masih mewakili jualan hidup (Estimasi terus dikira daripada
# mereka); baris Denied dikeluarkan daripada prestasi group dan bersih.
LIVE_STATUSES = ("Provisional", "Approved", "In Payout", "Paid")

_TIER_CACHE = "tb_st_wb_tier"


# ══════════════════════════════════════════════════
# KADAR BONUS SEMASA — prestasi group sehingga kini
# ══════════════════════════════════════════════════

def _tiers(group: str | None) -> list[dict]:
    if not group:
        return []
    return frappe.get_all(
        "Sales Group Tier",
        filters={"parent": group, "parenttype": "Sales Group"},
        fields=["min_amount", "rate_percent"],
        order_by="min_amount asc",
    )


def running_tier_for(group: str | None, month: str) -> dict:
    """Kadar bonus SEMASA bagi satu group/bulan (cache per-request).

    Pulangkan {"bonus_rate", "tier_rate", "base_rate", "running_total_hq",
    "locked"} — locked=True bila period sudah ditutup (kadar snapshot
    Sales Period Close; nilai muktamad) dan False bila masih Estimasi
    (berubah mengikut prestasi group sehingga tarikh tutup payout).
    Group kosong → bonus 0, locked=False.
    """
    cache = getattr(frappe.local, _TIER_CACHE, None)
    if cache is None:
        cache = {}
        setattr(frappe.local, _TIER_CACHE, cache)
    key = (group or "", month)
    if key in cache:
        return cache[key]

    base = base_rate_for(group)
    snapshot = None
    if group:
        snapshot = frappe.db.get_value(
            "Sales Period Close Group",
            {"parent": month, "sales_group": group},
            ["tier_rate_percent", "bonus_rate_percent", "approved_sales_hq"],
            as_dict=True,
        )
    if snapshot and snapshot.bonus_rate_percent is not None:
        result = {
            "tier_rate": flt(snapshot.tier_rate_percent),
            "base_rate": flt(snapshot.base_rate_percent) or base,
            "bonus_rate": max(0.0, flt(snapshot.bonus_rate_percent, 6)),
            "running_total_hq": flt(snapshot.approved_sales_hq),
            "locked": True,
        }
        cache[key] = result
        return result

    total = _running_total_hq(group, month)
    resolved = resolve_tier_rate(_tiers(group), total)
    tier_rate = flt(resolved["rate_percent"]) if resolved else base
    result = {
        "tier_rate": tier_rate,
        "base_rate": base,
        "bonus_rate": max(0.0, flt(tier_rate - base, 6)),
        "running_total_hq": total,
        "locked": False,
    }
    cache[key] = result
    return result


def _running_total_hq(group: str | None, month: str) -> float:
    """Jualan group BULAN ITU sehingga kini (mata wang HQ) — baris Base
    hidup sahaja; yang sudah di-clawback dikeluarkan (jualan void tidak
    pernah dikira). Baris tanpa `period` (Provisional) diatribut ikut bulan
    penciptaannya — selari dengan penetapan period semasa kelulusan."""
    if not group:
        return 0.0
    return flt(
        frappe.db.sql(
            """
            SELECT COALESCE(SUM(c.sales_amount_hq), 0)
            FROM `tabSales Commission` c
            WHERE c.commission_type = 'Base' AND c.is_reversal = 0
              AND c.status IN %(live)s AND c.sales_group = %(group)s
              AND (CASE WHEN COALESCE(c.period, '') != ''
                        THEN c.period = %(month)s
                        ELSE DATE_FORMAT(c.creation, '%%Y-%%m') = %(month)s END)
              AND NOT EXISTS (SELECT 1 FROM `tabSales Commission` k
                              WHERE k.reverses = c.name AND k.is_reversal = 1)
            """,
            {"live": LIVE_STATUSES, "group": group, "month": month},
        )[0][0]
    )


def clear_writeback_cache() -> None:
    """Kosongkan cache kadar semasa (dipanggil ujian yang mengubah master)."""
    if hasattr(frappe.local, _TIER_CACHE):
        delattr(frappe.local, _TIER_CACHE)


# ══════════════════════════════════════════════════
# KIRAAN BERSIH — batch atas senarai baris Base
# ══════════════════════════════════════════════════

def _net_rows(base_rows: list[dict]) -> dict[str, dict]:
    """Bersih per baris Base (batch): satu query clawback + kadar tier
    (cache) bagi N baris. Baris Denied → net 0 (jualan ditolak)."""
    names = [r["name"] for r in base_rows]
    clawback: dict[str, float] = {}
    if names:
        for row in frappe.get_all(
            "Sales Commission",
            filters={
                "reverses": ("in", names),
                "is_reversal": 1,
                "status": ("!=", STATUS_DENIED),
            },
            fields=["reverses", "commission_amount"],
        ):
            clawback[row.reverses] = flt(clawback.get(row.reverses, 0) + flt(row.commission_amount), 2)

    out: dict[str, dict] = {}
    for base in base_rows:
        month = base.get("period") or str(base.get("creation") or "")[:7]
        tier = running_tier_for(base.get("sales_group"), month)
        sales_amount = flt(base.get("sales_amount"))
        if base.get("status") == STATUS_DENIED:
            net, bonus, claw = 0.0, 0.0, 0.0
        else:
            bonus = flt(sales_amount * tier["bonus_rate"] / 100.0, 2)
            claw = flt(clawback.get(base["name"], 0.0), 2)
            net = flt(flt(base.get("commission_amount")) + bonus + claw, 2)
        out[base["name"]] = {
            "net": net,
            "bonus": bonus,
            "clawback": claw,
            "rate": flt(net / sales_amount * 100.0, 6) if sales_amount > 0 else 0.0,
            "month": month,
            "locked": tier["locked"],
            "bonus_rate": tier["bonus_rate"],
            "tier_rate": tier["tier_rate"],
            "running_total_hq": tier["running_total_hq"],
        }
    return out


# ══════════════════════════════════════════════════
# PENULISAN DOKUMEN
# ══════════════════════════════════════════════════

def _write_sales_team_rows(parenttype: str, parent: str, per_person: dict) -> int:
    """Kemas kini child `Sales Team` (commission_rate + incentives) bagi
    dokumen `parent` — hanya baris yang nilainya benar-benar berubah."""
    if not per_person:
        return 0
    changed = 0
    for row in frappe.get_all(
        "Sales Team",
        filters={"parent": parent, "parenttype": parenttype},
        fields=["name", "sales_person", "commission_rate", "incentives"],
    ):
        target = per_person.get(row.sales_person)
        if target is None:
            continue
        if flt(row.commission_rate, 6) == flt(target["rate"], 6) and flt(
            row.incentives, 2
        ) == flt(target["net"], 2):
            continue
        frappe.db.set_value(
            "Sales Team",
            row.name,
            {"commission_rate": flt(target["rate"], 6), "incentives": flt(target["net"], 2)},
            update_modified=False,
        )
        changed += 1
    return changed


def writeback_order_commission(so_name: str) -> dict:
    """Tulis balik komisen TERKINI satu Sales Order ke SO.sales_team +
    cermin ke Sales Invoice sales_team + snapshot Booking. Dipanggil masa
    nyata oleh enjin ledger dan pukal oleh tutup bulan."""
    if not get_settings()["writeback_sales_team"]:
        return {"rows": 0, "skipped": "disabled"}
    if not frappe.db.exists("Sales Order", so_name):
        return {"rows": 0}
    if frappe.db.get_value("Sales Order", so_name, "docstatus") == 0:
        # Draf: lejar belum wujud & ERPNext mengira semula sendiri semasa
        # simpanan draf — jangan sentuh.
        return {"rows": 0}

    base_rows = frappe.get_all(
        "Sales Commission",
        filters={
            "sales_order": so_name,
            "commission_type": TYPE_BASE,
            "is_reversal": 0,
        },
        fields=["name", "sales_person", "sales_group", "status", "period", "creation",
            "sales_amount", "commission_amount"],
    )
    if not base_rows:
        return {"rows": 0}

    nets = _net_rows(base_rows)
    # Satu baris aktif per person (dedup enjin menjamin ini); person yang
    # hanya mempunyai baris Denied → 0 (jualan ditolak).
    per_person: dict[str, dict] = {}
    for base in base_rows:
        net = nets[base["name"]]
        current = per_person.get(base.sales_person)
        if current is None or (current.get("denied") and base.status != STATUS_DENIED):
            per_person[base.sales_person] = {
                "net": net["net"],
                "rate": net["rate"],
                "denied": base.status == STATUS_DENIED,
            }
        elif base.status != STATUS_DENIED:
            per_person[base.sales_person] = {
                "net": net["net"], "rate": net["rate"], "denied": False,
            }

    changed = _write_sales_team_rows("Sales Order", so_name, per_person)

    invoices = 0
    for si_name in frappe.get_all(
        "Sales Invoice Item",
        filters={"sales_order": so_name, "docstatus": 1},
        pluck="parent",
        distinct=True,
    ):
        invoices += _write_sales_team_rows("Sales Invoice", si_name, per_person)

    booking = _booking_for_order(so_name)
    booking_changed = False
    if booking:
        booking_changed = writeback_booking_totals(booking)
    return {
        "rows": changed,
        "invoices": invoices,
        "booking": booking,
        "booking_changed": booking_changed,
    }


def writeback_booking_totals(booking_name: str) -> bool:
    """Snapshot jumlah komisen bersih booking (Σ semua SO pada registri)
    ke medan Booking. Pulangkan True jika ada nilai berubah."""
    so_names = frappe.get_all(
        "Booking Sales Order",
        filters={"parent": booking_name, "parenttype": "Booking"},
        pluck="sales_order",
    )
    base_rows = (
        frappe.get_all(
            "Sales Commission",
            filters={
                "sales_order": ("in", so_names),
                "commission_type": TYPE_BASE,
                "is_reversal": 0,
            },
            fields=["name", "sales_group", "status", "period", "creation",
                "sales_amount", "commission_amount"],
        )
        if so_names
        else []
    )
    nets = _net_rows(base_rows) if base_rows else {}

    total_net = flt(sum(n["net"] for n in nets.values()), 2)
    total_sales = flt(sum(flt(r.get("sales_amount")) for r in base_rows), 2)
    months = [n["month"] for n in nets.values() if n.get("month")]
    updates = {
        "commission_amount": total_net,
        "commission_rate": flt(total_net / total_sales * 100.0, 6) if total_sales > 0 else 0.0,
        "commission_status": ("Akhir" if months and all(
            n["locked"] for n in nets.values()
        ) else "Estimasi") if months else "",
        "commission_period": max(months) if months else "",
    }

    current = frappe.db.get_value(
        "Booking", booking_name,
        ["commission_amount", "commission_rate", "commission_status", "commission_period"],
        as_dict=True,
    )
    # Feature-detect medan snapshot (selamat sebelum migrate).
    if not current or current.get("commission_amount") is None:
        return False
    changed = any(
        flt(current.get(k), 6) != flt(v, 6) if k == "commission_amount" else
        (flt(current.get(k), 6) != flt(v, 6) if k == "commission_rate" else (current.get(k) or "") != (v or ""))
        for k, v in updates.items()
    )
    if not changed:
        return False
    frappe.db.set_value("Booking", booking_name, updates, update_modified=False)
    return True


def writeback_for_period(period: str, execute: bool = True) -> dict:
	"""Pukal bagi satu period — dipanggil period_close selepas pass bonus.
	execute=False (dry-run) → anggaran kiraan sahaja, tiada penulisan."""
	so_names = [
		n for n in frappe.get_all(
			"Sales Commission",
			filters={"period": period, "commission_type": TYPE_BASE, "is_reversal": 0},
			pluck="sales_order",
			distinct=True,
		)
		if n
	]
	if not execute:
		return {"orders": len(so_names), "bookings": 0}

	bookings: set[str] = set()
	written = 0
	for so_name in so_names:
		res = writeback_order_commission(so_name)
		# Kiraan = order DIPROSES (bukan yang nilainya berubah) — estimasi
		# masa nyata selalunya sudah sama dengan kadar muktamad, jadi "berapa
		# yang berubah" bukan ukuran liputan yang bermakna.
		if res and not res.get("skipped"):
			written += 1
		if res.get("booking"):
			bookings.add(res["booking"])
	return {"orders": written, "bookings": len(bookings)}


# ══════════════════════════════════════════════════
# KASKAD SIBLING — order lain berkongsi (group, bulan)
# ══════════════════════════════════════════════════
#
# Prestasi group ialah jumlah SELURUH group bagi bulan itu — bila satu
# order baharu menambah jualan (atau satu jualan ditolak / di-clawback),
# tier group boleh melangkaui ambang → kadar bonus order LAIN dalam
# group/bulan yang sama turut berubah. Enjin ledger memanggil fungsi ini
# selepas write-back ordernya supaya estimasi semua sibling kekal masa
# nyata. Batched: ~4 query sahaja walau beratus order.

def _pairs_for_orders(so_names: list[str]) -> set[tuple[str, str]]:
	"""Set (sales_group, bulan) bagi baris Base aktif senarai SO."""
	rows = frappe.get_all(
		"Sales Commission",
		filters={
			"sales_order": ("in", so_names),
			"commission_type": TYPE_BASE,
			"is_reversal": 0,
			"status": ("!=", STATUS_DENIED),
		},
		fields=["sales_group", "period", "creation"],
	)
	return {
		(r.sales_group or "", r.period or str(r.creation or "")[:7])
		for r in rows
	}


def writeback_siblings_for_order(so_name: str) -> int:
	"""Segarkan order LAIN yang berkongsi (group, bulan) dengan order ini."""
	return writeback_siblings(_pairs_for_orders([so_name]), exclude_sos={so_name})


def writeback_siblings(pairs: set[tuple[str, str]], exclude_sos: set[str] | None = None) -> int:
	"""Tulis balik baris Base AKTIF bagi setiap (group, bulan) dalam `pairs`
	(kecuali order di `exclude_sos`). Kadar tier dibaca SEMULA (cache
	dikosongkan) supaya menangkap perubahan prestasi group dalam transaksi
	yang sama. Pulangkan bilangan baris child yang berubah."""
	if not pairs or not get_settings()["writeback_sales_team"]:
		return 0
	if getattr(frappe.local, "tb_wb_in_siblings", False):
		return 0
	clear_writeback_cache()
	exclude = {s for s in (exclude_sos or ()) if s}

	# Satu OR-group per pasangan — group tanpa nama tiada tier, dilangkau.
	pair_sql = []
	args: dict = {"live": LIVE_STATUSES}
	for idx, (group, month) in enumerate(sorted(pairs)):
		if not group:
			continue
		pair_sql.append(
			f"(c.sales_group = %(g{idx})s AND (CASE WHEN COALESCE(c.period, '') != '' "
			f"THEN c.period = %(m{idx})s ELSE DATE_FORMAT(c.creation, '%%Y-%%m') = %(m{idx})s END))"
		)
		args[f"g{idx}"] = group
		args[f"m{idx}"] = month
	if exclude:
		args["exclude"] = list(exclude)
		exclude_sql = "AND c.sales_order NOT IN %(exclude)s "
	else:
		exclude_sql = ""
	if not pair_sql:
		return 0

	siblings = frappe.db.sql(
		f"""
		SELECT c.name, c.sales_order, c.sales_person, c.sales_group, c.status,
		       c.period, c.creation, c.sales_amount, c.commission_amount,
		       c.booking
		FROM `tabSales Commission` c
		WHERE c.commission_type = 'Base' AND c.is_reversal = 0
		  AND c.status IN %(live)s AND c.sales_order IS NOT NULL
		  {exclude_sql} AND ({" OR ".join(pair_sql)})
		  AND NOT EXISTS (SELECT 1 FROM `tabSales Commission` k
		                  WHERE k.reverses = c.name AND k.is_reversal = 1)
		""",
		args,
		as_dict=True,
	)
	if not siblings:
		return 0

	clear_writeback_cache()
	nets = _net_rows(siblings)
	per_so: dict[str, dict[str, dict]] = {}
	for base in siblings:
		net = nets[base.name]
		per_so.setdefault(base.sales_order, {})[base.sales_person] = {
			"net": net["net"], "rate": net["rate"],
		}

	frappe.local.tb_wb_in_siblings = True
	try:
		changed = 0
		bookings: set[str] = set()
		for so_name, per_person in per_so.items():
			changed += _write_sales_team_rows("Sales Order", so_name, per_person)
			for si_name in frappe.get_all(
				"Sales Invoice Item",
				filters={"sales_order": so_name, "docstatus": 1},
				pluck="parent",
				distinct=True,
			):
				changed += _write_sales_team_rows("Sales Invoice", si_name, per_person)
		for base in siblings:
			if base.get("booking"):
				bookings.add(base.booking)
		for booking in bookings:
			writeback_booking_totals(booking)
		return changed
	finally:
		frappe.local.tb_wb_in_siblings = False


def _booking_for_order(so_name: str) -> str | None:
    """Booking pemilik SO — registri Booking.sales_orders (corak yang sama
    dengan enjin ledger; diduplikasi untuk elak import pusingan)."""
    return frappe.db.get_value(
        "Booking Sales Order",
        {"sales_order": so_name, "parenttype": "Booking"},
        "parent",
    )
