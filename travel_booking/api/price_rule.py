# travel_booking/api/price_rule.py
#
# Enjin Travel Price Rule — promosi "price slash" untuk paparan website,
# booking wizard dan penciptaan booking (SO net rate).
#
# Konsep:
#   - Rule disimpan dalam doctype Travel Price Rule (scope: trip, travel
#     date, package, room category, guest type; diskaun: Percentage atau
#     Fixed Amount per currency; validity: tetingkap tarikh BOOKING +
#     optional min hari sebelum departure).
#   - Diskaun dikira SEUNIT (per pax guest type) supaya konsisten dengan
#     paparan per-pax dan baris Sales Order per-pax.
#   - RULE TUNGGAL (is_stackable = 0, lalai) — BEST-ONLY: bila lebih dari
#     satu rule tunggal match pada harga seunit yang sama, hanya rule dengan
#     potongan TERBESAR menang (tie-break ikut priority DESC).
#   - RULE TAMBAHAN (is_stackable = 1) — TIDAK bersaing: setiap rule
#     tambahan yang match ditambah ATAS harga selepas rule tunggal (peratus
#     dikira atas harga yang sudah dipotong; Fixed Amount ditolak terus),
#     ikut susunan priority DESC, creation ASC. Bila tiada rule tunggal yang
#     match, rule tambahan terus atas harga asal. Harga tak jatuh bawah 0.
#     GUARD doctype (validate Travel Price Rule): rule tambahan WAJIB ada
#     sekurang-kurangnya satu scope, dan dua rule tambahan AKTIF tak boleh
#     ber scope identik (sentiasa bertindih bersama).
#   - Fixed Amount hanya berkesan pada package yang currency-nya ada row
#     dalam rule (guard sama macam Voucher Fixed Amount).
#
# Modul ni STANDALONE (hanya import frappe) dan read-only terhadap data
# supaya selamat dari circular import — caller (pricing.py, voucher.py,
# booking_engine.py, new_catalog.py) yang menyediakan pricing_map.

import frappe
from frappe.utils import cint, date_diff, flt, getdate

# Kunci harga (guest type) yang wujud pada Trip Package Price.
PRICE_KEYS = (
	"price_adult_single",
	"price_adult",
	"price_upperberth",
	"price_children",
	"price_toddler",
	"price_infant",
)


# ══════════════════════════════════════════════
# MUAT RULE
# ══════════════════════════════════════════════

def get_active_price_rules():
	"""Senarai rule aktif hari ini (is_active + within validity), sebagai
	bundle dict dengan scope & amounts siap di-parse. Cache per-request
	(frappe.local) — get_booking_details + confirm_booking + katalog dalam
	request yang sama tak ulang query."""
	cached = getattr(frappe.local, "_travel_price_rules", None)
	if cached is not None:
		return cached

	names = frappe.get_all(
		"Travel Price Rule",
		filters={
			"is_active": 1,
			"valid_from": ("<=", getdate()),
			"valid_until": (">=", getdate()),
		},
		pluck="name",
		order_by="priority DESC, creation ASC",
	)
	if not names:
		frappe.local._travel_price_rules = []
		return []

	rules = {
		r.name: r
		for r in frappe.get_all(
			"Travel Price Rule",
			filters={"name": ["in", names]},
			fields=[
				"name", "rule_name", "promo_label", "discount_type",
				"discount_percent", "priority", "min_days_before_departure",
				"is_stackable",
			],
		)
	}

	def _scope(doctype, field):
		out = {}
		for r in frappe.get_all(
			doctype, filters={"parent": ["in", names]},
			fields=["parent", field],
		):
			out.setdefault(r.parent, set()).add(r[field])
		return out

	trips = _scope("Travel Price Rule Trip", "trip")
	# Cutover F5: child scope kini memegang nama Travel Date (anchor
	# tunggal tarikh) — field telah direname kepada `travel_date`.
	gds = _scope("Travel Price Rule Group Date", "travel_date")
	pkgs = _scope("Travel Price Rule Package", "package_offer")
	rooms = _scope("Travel Price Rule Room Category", "room_category")
	guest_types = _scope("Travel Price Rule Guest Type", "price_key")

	amounts = {}
	for r in frappe.get_all(
		"Travel Price Rule Amount",
		filters={"parent": ["in", names]},
		fields=["parent", "currency", "amount"],
	):
		amounts.setdefault(r.parent, {})[r.currency] = flt(r.amount)

	bundles = []
	for name in names:  # kekal susunan priority DESC, creation ASC
		r = rules.get(name)
		if not r:
			continue
		bundles.append({
			"name": r.name,
			"label": r.promo_label or r.rule_name or r.name,
			"discount_type": r.discount_type,
			"discount_percent": flt(r.discount_percent),
			"amounts": amounts.get(r.name, {}),
			"trips": trips.get(r.name, set()),
			"travel_dates": gds.get(r.name, set()),
			"packages": pkgs.get(r.name, set()),
			"room_categories": rooms.get(r.name, set()),
			"guest_types": guest_types.get(r.name, set()),
			"priority": flt(r.priority),
			"min_days": int(r.min_days_before_departure or 0),
			"stackable": bool(cint(r.is_stackable)),
		})

	frappe.local._travel_price_rules = bundles
	return bundles


def resolve_ctx(package_offer, travel_date=None):
	"""Bina context rule daripada Package Offer + Travel Date:
	    {trip, travel_date, package_offer, currency, departure_date}
	Cutover F5: Travel Date ialah anchor tunggal — trip & departure_date
	dibaca daripadanya. `package_offer` ialah nilai ctx untuk scoping
	rule per-offer (Travel Price Rule Package).
	"""
	ctx = {"package_offer": package_offer, "travel_date": travel_date}
	if travel_date:
		td = frappe.db.get_value(
			"Travel Date", travel_date,
			["trip", "departure_date"], as_dict=True,
		)
		if td:
			ctx.setdefault("trip", td.trip)
			ctx["departure_date"] = td.departure_date
	return ctx


# ══════════════════════════════════════════════
# MATCHING + KIRAAN
# ══════════════════════════════════════════════

def rule_matches(bundle, ctx, room_category=None, price_key=None):
	"""Rule match jika SETIAP scope yang diisi memenuhi context (scope
	kosong = semua). room_category/price_key hanya disemak bila rule
	mengskopkannya."""
	if not _scope_ok(bundle["trips"], ctx.get("trip")):
		return False
	if not _scope_ok(bundle["travel_dates"], ctx.get("travel_date")):
		return False
	if not _scope_ok(bundle["packages"], ctx.get("package_offer")):
		return False
	if room_category is not None and not _scope_ok(
		bundle["room_categories"], room_category
	):
		return False
	if price_key is not None and bundle["guest_types"] and price_key not in bundle["guest_types"]:
		return False

	# Early-bird: min hari sebelum departure Travel Date.
	if bundle["min_days"] > 0:
		dep = ctx.get("departure_date")
		if not dep:
			return False
		if date_diff(dep, getdate()) < bundle["min_days"]:
			return False
	return True


def _scope_ok(values, target):
	return not values or (target in values)


def _unit_discount(bundle, base, currency):
	"""Potongan SEUNIT atas harga asal. None = rule tak boleh apply
	(harga kosong, atau Fixed Amount tanpa row currency ni)."""
	if base <= 0:
		return None
	if bundle["discount_type"] == "Percentage":
		return round(base * bundle["discount_percent"] / 100.0, 2)
	amt = bundle["amounts"].get(currency)
	if amt is None:
		return None
	return round(min(amt, base), 2)


def resolve_unit_price(base, ctx, room_category, price_key):
	"""TERAS KONGSI kiraan harga seunit — dipakai apply_price_rules (peta
	penuh) dan effective_unit_price (harga "from" katalog) supaya paparan,
	wizard dan SO sentiasa konsisten.

	    Peringkat 1 — RULE TUNGGAL: best-only atas HARGA ASAL (seri → yang
	    pertama dalam susunan priority DESC, creation ASC).
	    Peringkat 2 — RULE TAMBAHAN (stackable): setiap yang match ditambah
	    atas harga SEMASA, ikut susunan yang sama.

	    KEMBALI (final_price, chain)
	    - final_price: harga berkesan (== base bila tiada rule berkesan).
	    - chain: entri setiap rule yang berkesan ikut turutan aplikasi —
	      [] bila tiada. Setiap entri:
	        {rule, label, discount_type, value, stackable,
	         original (harga SEBELUM rule ni), discounted (harga SELEPAS
	         rule ni), saved (potongan rule ni)}
	"""
	base = round(flt(base), 2)
	if base <= 0:
		return base, []
	rules = get_active_price_rules()
	if not rules:
		return base, []
	currency = ctx.get("currency") or "MYR"

	chain = []
	price = base

	best = None
	for bundle in rules:  # priority DESC, creation ASC
		if bundle["stackable"] or not rule_matches(bundle, ctx, room_category, price_key):
			continue
		disc = _unit_discount(bundle, base, currency)
		if disc is None:
			continue
		if best is None or disc > best["saved"] + 1e-9:
			best = _chain_entry(bundle, base, disc, currency)
	if best:
		chain.append(best)
		price = best["discounted"]

	for bundle in rules:  # priority DESC, creation ASC
		if not bundle["stackable"] or not rule_matches(bundle, ctx, room_category, price_key):
			continue
		disc = _unit_discount(bundle, price, currency)
		if disc is None:
			continue
		entry = _chain_entry(bundle, price, disc, currency)
		chain.append(entry)
		price = entry["discounted"]

	return price, chain


def _chain_entry(bundle, before, disc, currency):
	"""Satu entri rantaian — rule ni dipotong `disc` daripada harga
	`before` (harga semasa, BUKAN harga asal, bila ia rule tambahan)."""
	return {
		"rule": bundle["name"],
		"label": bundle["label"],
		"discount_type": bundle["discount_type"],
		"value": (
			bundle["discount_percent"]
			if bundle["discount_type"] == "Percentage"
			else bundle["amounts"].get(currency)
		),
		"stackable": bool(bundle["stackable"]),
		"original": before,
		"discounted": round(before - disc, 2),
		"saved": disc,
	}


def _unique_labels(chain):
	labels = []
	for e in chain:
		if e["label"] not in labels:
			labels.append(e["label"])
	return labels


def _unit_summary(chain):
	"""Pandangan RINGKAS satu harga seunit (sesuai bentuk satu-entri lama)
	+ rantaian penuh di 'chain'. rule/discount_type/value = rule DOMINAN
	(potongan terbesar); label = gabungan semua rule; saved = jumlah."""
	head, last = chain[0], chain[-1]
	out = dict(max(chain, key=lambda e: e["saved"]))
	out.update({
		"label": " + ".join(_unique_labels(chain)),
		"original": head["original"],
		"discounted": last["discounted"],
		"saved": round(head["original"] - last["discounted"], 2),
		"chain": chain,
	})
	return out


def apply_price_rules(pricing_map, ctx):
	"""Apply rule atas pricing map ({room_category: row harga}).

	    KEMBALI (discounted_map, applied_info):
	    - discounted_map: salinan row dengan harga seunit dah dipotong
	      (rule tunggal best-only + rule tambahan bertindih, per
	      room_category x price_key). Struktur attr sama (price_adult dsb.)
	      — sesuai terus untuk _price_selection / _build_so_items tanpa
	      perubahan.
	    - applied_info: {room_category: {price_key: {rule, label,
	      discount_type, value, original, discounted, saved, chain}}}
	      — kosong {} bila tiada rule berkesan. Medan atas ialah pandangan
	      RINGKAS harga seunit (rujuk _unit_summary); 'chain' = entri
	      setiap rule ikut turutan aplikasi (rujuk resolve_unit_price).
	"""
	rules = get_active_price_rules()
	if not rules:
		return pricing_map, {}

	discounted_map = {}
	applied_info = {}

	for room_category, price in (pricing_map or {}).items():
		row = frappe._dict(price)  # salinan — jangan mutasi row caller
		info = {}
		for key in PRICE_KEYS:
			base = round(flt(price.get(key) if hasattr(price, "get") else getattr(price, key, 0)), 2)
			if base <= 0:
				continue
			final, chain = resolve_unit_price(base, ctx, room_category, key)
			if not chain:
				continue
			row[key] = final
			info[key] = _unit_summary(chain)
		discounted_map[room_category] = row
		if info:
			applied_info[room_category] = info

	return discounted_map, applied_info


# ══════════════════════════════════════════════
# HELPER PAPARAN / SNAPSHOT
# ══════════════════════════════════════════════

def effective_unit_price(base, ctx, room_category, price_key):
	"""Harga seunit BERKESAN (promo) untuk satu room_category + price_key —
	sama corak dengan apply_price_rules() (teras kongsi
	resolve_unit_price). Untuk kiraan harga "from" di katalog/page detail
	yang tak bina pricing map penuh.

	    KEMBALI (discounted, label) — label None bila tiada rule berkesan;
	    gabungan semua rule bila bertindih ("Early Bird + Raya").
	"""
	final, chain = resolve_unit_price(base, ctx, room_category, price_key)
	if not chain:
		return final, None
	return final, " + ".join(_unique_labels(chain))


def dominant_rule_info(room_info):
	"""Info rule 'dominan' satu kabin untuk paparan badge/slash —
	utamakan price_adult (paling visible), jika tiada ambil sebarang.
	'label' = gabungan semua rule atas price_key tu (bila bertindih);
	'rules'/'labels' = senarai ikut turutan aplikasi."""
	if not room_info:
		return None
	win = room_info.get("price_adult")
	if not win:
		for key in ("price_adult_single", "price_upperberth",
		            "price_children", "price_infant", "price_toddler"):
			if room_info.get(key):
				win = room_info[key]
				break
	if not win:
		win = next(iter(room_info.values()))
	chain = win.get("chain") or []
	return {
		"rule": win["rule"],
		"label": win["label"],
		"discount_type": win["discount_type"],
		"value": win["value"],
		"rules": [e["rule"] for e in chain],
		"labels": _unique_labels(chain),
	}


def rule_snapshot(applied_info, currency=None):
	"""Snapshot JSON-able rule yang menang untuk disimpan pada Booking
	(applied_price_rules). Dedupe ikut rule — satu entri sekaligus
	senarai price_key yang dimenanginya. Rule tambahan (stack) direkod
	sebagai entri sendiri (chain per harga seunit)."""
	if not applied_info:
		return None
	by_rule = {}
	for room_category, keys in applied_info.items():
		for price_key, unit in keys.items():
			applied_to = room_category + ":" + price_key
			for win in unit.get("chain") or [unit]:
				e = by_rule.setdefault(win["rule"], {
					"rule": win["rule"],
					"label": win["label"],
					"discount_type": win["discount_type"],
					"value": win["value"],
					"applied_to": [],
				})
				if applied_to not in e["applied_to"]:
					e["applied_to"].append(applied_to)
	out = {
		"currency": currency,
		"rules": sorted(by_rule.values(), key=lambda r: r["rule"]),
	}
	return out
