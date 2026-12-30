# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

"""Unit test enjin Travel Price Rule (api/price_rule.py).

Model:
- Rule TUNGGAL (is_stackable = 0, lalai): best-only — hanya potongan
  terbesar menang (seri → yang pertama dalam susunan priority DESC,
  creation ASC).
- Rule TAMBAHAN (is_stackable = 1): TIDAK bersaing — ditambah ATAS harga
  selepas rule tunggal (peratus atas harga semasa; Fixed Amount ditolak
  terus; harga tak jatuh bawah 0). Setiap rule tambahan yang match
  ditambah, ikut susunan priority DESC, creation ASC.

Algoritma diuji secara terpencil — get_active_price_rules() di-patch
supaya hasil tak tercemar rule sebenar yang aktif dalam DB. Pemuatan
bundle daripada doctype (is_stackable → bundle["stackable"] + susunan
priority) diuji dengan insert doctype sebenar (rollback automatik).
"""

import json
from unittest.mock import patch

import frappe
from frappe.tests import IntegrationTestCase

from travel_booking.api import price_rule


def _bundle(name, percent=None, amounts=None, stackable=0,
		guest_types=(), priority=0, label=None):
	"""Bundle rule — bentuk sama dengan get_active_price_rules()."""
	return {
		"name": name,
		"label": label or name,
		"discount_type": "Percentage" if percent is not None else "Fixed Amount",
		"discount_percent": float(percent or 0),
		"amounts": amounts or {},
		"trips": set(),
		"travel_dates": set(),
		"packages": set(),
		"room_categories": set(),
		"guest_types": set(guest_types),
		"priority": float(priority),
		"min_days": 0,
		"stackable": bool(stackable),
	}


def _rules(*bundles):
	"""Patch senarai rule aktif — susunan senarai = susunan aplikasi
	(pengisian mengikut priority ialah tugas get_active_price_rules)."""
	return patch.object(
		price_rule, "get_active_price_rules", return_value=list(bundles))


def _unit(base, rules, ctx=None, room_category="Deluxe",
		price_key="price_adult"):
	"""(final, chain) satu harga seunit dengan senarai rule di-patch."""
	with _rules(*rules):
		return price_rule.resolve_unit_price(
			base, ctx or {}, room_category, price_key)


class PriceRuleEngineTestCase(IntegrationTestCase):
	CTX = {"currency": "MYR"}

	def tearDown(self):
		# Cache per-request enjin — jangan bocor ke test lain dalam proses ni.
		frappe.local._travel_price_rules = None
		super().tearDown()

	# ── Rule tunggal (tingkah laku lama kekal) ──

	def test_no_rules_keeps_base(self):
		final, chain = _unit(1000, [], self.CTX)
		self.assertEqual((final, chain), (1000, []))
		# Tiada rule aktif → objek map ASAL dipulangkan (guard aliasing
		# addon yang dipakai caller: booking_engine / cabin_sharing).
		pricing_map = {"Deluxe": frappe._dict(price_adult=1000)}
		with _rules():
			out, info = price_rule.apply_price_rules(pricing_map, self.CTX)
		self.assertIs(out, pricing_map)
		self.assertEqual(info, {})

	def test_single_rules_best_only(self):
		# Dua rule tunggal → potongan terbesar menang, tiada stacking.
		a = _bundle("PR.A", percent=10, label="A")
		b = _bundle("PR.B", percent=15, label="B")
		final, chain = _unit(1000, [a, b], self.CTX)
		self.assertEqual(final, 850)
		self.assertEqual([e["rule"] for e in chain], ["PR.B"])

	def test_single_tie_keeps_first_in_order(self):
		a = _bundle("PR.A", percent=10)
		b = _bundle("PR.B", percent=10)
		final, chain = _unit(1000, [a, b], self.CTX)
		self.assertEqual(final, 900)
		self.assertEqual([e["rule"] for e in chain], ["PR.A"])

	def test_non_matching_single_leaves_base(self):
		# Scope guest type tak padan → tiada rule berkesan.
		a = _bundle("PR.A", percent=10, guest_types=("price_infant",))
		final, chain = _unit(1000, [a], self.CTX)
		self.assertEqual((final, chain), (1000, []))

	def test_zero_base_skipped(self):
		s = _bundle("PR.S", percent=10, stackable=1)
		self.assertEqual(_unit(0, [s], self.CTX), (0, []))

	# ── Rule tambahan (stack) ──

	def test_stackable_added_on_top_of_single(self):
		a = _bundle("PR.A", percent=20, label="Early Bird")
		s = _bundle("PR.S", percent=10, label="Raya", stackable=1)
		final, chain = _unit(1000, [a, s], self.CTX)
		# 1000 → 800 (A atas harga asal) → 720 (S atas harga SEMASA 800).
		self.assertEqual(final, 720)
		self.assertEqual(
			[(e["rule"], e["original"], e["discounted"], e["saved"])
			 for e in chain],
			[("PR.A", 1000, 800, 200), ("PR.S", 800, 720, 80)],
		)
		self.assertEqual([e["stackable"] for e in chain], [False, True])

	def test_stackable_alone_when_no_single_matches(self):
		# Tiada rule tunggal → rule tambahan terus atas harga asal.
		s = _bundle("PR.S", percent=10, stackable=1)
		final, chain = _unit(1000, [s], self.CTX)
		self.assertEqual(final, 900)
		self.assertEqual([e["rule"] for e in chain], ["PR.S"])

	def test_stackable_bigger_than_single_still_stacks(self):
		# Rule tunggal TIDAK dibuang walau rule tambahan lebih besar:
		# 1000 → 950 (A 5%) → 855 (S 10% atas 950).
		a = _bundle("PR.A", percent=5)
		s = _bundle("PR.S", percent=10, stackable=1)
		final, chain = _unit(1000, [a, s], self.CTX)
		self.assertEqual(final, 855)
		self.assertEqual([e["rule"] for e in chain], ["PR.A", "PR.S"])

	def test_all_stackables_apply_in_list_order(self):
		# Setiap rule tambahan yang match ditambah, ikut susunan senarai
		# (priority DESC): 1000 → 950 (S2 dulu) → 855 (S1).
		s1 = _bundle("PR.S1", percent=10, stackable=1, priority=1)
		s2 = _bundle("PR.S2", percent=5, stackable=1, priority=5)
		final, chain = _unit(1000, [s2, s1], self.CTX)
		self.assertEqual(final, 855)
		self.assertEqual(
			[(e["rule"], e["original"], e["discounted"]) for e in chain],
			[("PR.S2", 1000, 950), ("PR.S1", 950, 855)],
		)

	def test_fixed_amount_stackable_on_running_price(self):
		a = _bundle("PR.A", percent=10)
		s = _bundle("PR.S", amounts={"MYR": 100}, stackable=1)
		# 1000 → 900 → 800 (tolak terus RM100).
		final, chain = _unit(1000, [a, s], self.CTX)
		self.assertEqual(final, 800)
		self.assertEqual(chain[1]["value"], 100)
		self.assertEqual(chain[1]["discount_type"], "Fixed Amount")

	def test_fixed_amount_other_currency_skipped(self):
		# Guard sama macam rule tunggal: tiada row currency ctx → diabaikan.
		a = _bundle("PR.A", percent=10)
		s = _bundle("PR.S", amounts={"SGD": 100}, stackable=1)
		final, chain = _unit(1000, [a, s], self.CTX)
		self.assertEqual(final, 900)
		self.assertEqual([e["rule"] for e in chain], ["PR.A"])

	def test_price_exhausted_skips_further_rules(self):
		s1 = _bundle("PR.S1", amounts={"MYR": 1200}, stackable=1)
		s2 = _bundle("PR.S2", percent=10, stackable=1)
		# 1000 → 0 (tolak terhad, tak negative) → S2 dilewati (harga dah 0).
		final, chain = _unit(1000, [s1, s2], self.CTX)
		self.assertEqual(final, 0)
		self.assertEqual([e["rule"] for e in chain], ["PR.S1"])

	def test_guest_type_scope_respected_for_stackable(self):
		a = _bundle("PR.A", percent=10)
		s = _bundle("PR.S", percent=50, stackable=1,
			guest_types=("price_infant",))
		_, chain_adult = _unit(1000, [a, s], self.CTX,
			price_key="price_adult")
		self.assertEqual([e["rule"] for e in chain_adult], ["PR.A"])
		final_infant, chain_infant = _unit(1000, [a, s], self.CTX,
			price_key="price_infant")
		# 1000 → 900 → 450.
		self.assertEqual(final_infant, 450)
		self.assertEqual([e["rule"] for e in chain_infant], ["PR.A", "PR.S"])

	# ── Peta harga, ringkasan, paparan & snapshot ──

	def test_apply_price_rules_map_and_summary(self):
		a = _bundle("PR.A", percent=20, label="Early Bird")
		s = _bundle("PR.S", percent=10, label="Raya", stackable=1)
		pricing_map = {
			"Deluxe": frappe._dict(price_adult=1000, price_adult_single=1500,
				price_infant=0),
			"Suite": frappe._dict(price_adult=2000, price_infant=100),
		}
		with _rules(a, s):
			out, info = price_rule.apply_price_rules(pricing_map, self.CTX)
			# Katalog (harga "from") SERASI dengan peta — teras kongsi.
			self.assertEqual(
				price_rule.effective_unit_price(
					2000, self.CTX, "Suite", "price_adult"),
				(1440, "Early Bird + Raya"),
			)
			self.assertEqual(
				price_rule.effective_unit_price(0, self.CTX, "Suite", "price_adult"),
				(0, None),
			)
		# Row caller TIDAK termutasi (salinan).
		self.assertEqual(pricing_map["Deluxe"].price_adult, 1000)
		self.assertEqual(out["Deluxe"].price_adult, 720)
		self.assertEqual(out["Deluxe"].price_adult_single, 1080)
		self.assertEqual(out["Deluxe"].price_infant, 0)  # harga kosong di-skip
		self.assertEqual(out["Suite"].price_adult, 1440)
		self.assertEqual(out["Suite"].price_infant, 72)
		unit = info["Deluxe"]["price_adult"]
		# Ringkasan: rule dominan (potongan terbesar) + label gabungan +
		# jumlah, rantaian penuh dalam 'chain'.
		self.assertEqual(unit["rule"], "PR.A")
		self.assertEqual(unit["label"], "Early Bird + Raya")
		self.assertEqual(unit["original"], 1000)
		self.assertEqual(unit["discounted"], 720)
		self.assertEqual(unit["saved"], 280)
		self.assertEqual(len(unit["chain"]), 2)
		self.assertNotIn("price_infant", info["Deluxe"])

	def test_single_rule_summary_shape_unchanged(self):
		# Satu rule sahaja → bentuk ringkasan sama seperti sebelum ni
		# (medan tambahan: chain + stackable sahaja).
		a = _bundle("PR.A", percent=10, label="A")
		pricing_map = {"Deluxe": frappe._dict(price_adult=1000)}
		with _rules(a):
			_, info = price_rule.apply_price_rules(pricing_map, self.CTX)
		unit = info["Deluxe"]["price_adult"]
		self.assertEqual(
			{key: unit[key] for key in ("rule", "label", "discount_type",
				"value", "original", "discounted", "saved")},
			{"rule": "PR.A", "label": "A", "discount_type": "Percentage",
			 "value": 10, "original": 1000, "discounted": 900, "saved": 100},
		)

	def test_rule_snapshot_records_every_rule(self):
		a = _bundle("PR.A", percent=20, label="Early Bird")
		s = _bundle("PR.S", percent=10, label="Raya", stackable=1)
		pricing_map = {"Deluxe": frappe._dict(price_adult=1000,
			price_adult_single=1500)}
		with _rules(a, s):
			_, info = price_rule.apply_price_rules(pricing_map, self.CTX)
		snap = price_rule.rule_snapshot(info, "MYR")
		self.assertEqual(snap["currency"], "MYR")
		# Urutan applied_to ikut PRICE_KEYS (price_adult_single mendahului
		# price_adult) — setiap rule direkod dengan senarai penuh.
		self.assertEqual(
			[(r["rule"], r["label"], r["value"], r["applied_to"])
			 for r in snap["rules"]],
			[
				("PR.A", "Early Bird", 20,
				 ["Deluxe:price_adult_single", "Deluxe:price_adult"]),
				("PR.S", "Raya", 10,
				 ["Deluxe:price_adult_single", "Deluxe:price_adult"]),
			],
		)
		# JSON-able — disimpan pada Booking.applied_price_rules.
		self.assertEqual(json.loads(json.dumps(snap)), snap)
		self.assertIsNone(price_rule.rule_snapshot({}))

	def test_dominant_rule_info_combined_label(self):
		a = _bundle("PR.A", percent=20, label="Early Bird")
		s = _bundle("PR.S", percent=10, label="Raya", stackable=1)
		pricing_map = {"Deluxe": frappe._dict(price_adult=1000)}
		with _rules(a, s):
			_, info = price_rule.apply_price_rules(pricing_map, self.CTX)
		dom = price_rule.dominant_rule_info(info["Deluxe"])
		self.assertEqual(dom["label"], "Early Bird + Raya")
		self.assertEqual(dom["rule"], "PR.A")
		self.assertEqual(dom["rules"], ["PR.A", "PR.S"])
		self.assertEqual(dom["labels"], ["Early Bird", "Raya"])

	def test_same_label_deduped(self):
		# Dua rule berkongsi label sama → papar sekali.
		a = _bundle("PR.A", percent=20, label="Promo")
		s = _bundle("PR.S", percent=10, label="Promo", stackable=1)
		with _rules(a, s):
			self.assertEqual(
				price_rule.effective_unit_price(1000, self.CTX, "Deluxe", "price_adult"),
				(720, "Promo"),
			)

	# ── Pemuatan bundle daripada doctype (DB sebenar) ──

	def _insert_rule(self, stackable, percent=10, priority=0, guest_types=()):
		frappe.set_user("Administrator")
		doc = frappe.get_doc({
			"doctype": "Travel Price Rule",
			"rule_name": "ENGINE TEST " + frappe.utils.random_string(6),
			"discount_type": "Percentage",
			"discount_percent": percent,
			"priority": priority,
			"is_active": 1,
			"is_stackable": stackable,
			"valid_from": frappe.utils.add_days(frappe.utils.nowdate(), -1),
			"valid_until": frappe.utils.add_days(frappe.utils.nowdate(), 30),
			# Guard doctype: rule Tambahan WAJIB ada scope. Dua rule
			# Tambahan AKTIF ber scope identik turut disekat — pemanggil
			# memberi scope berbeza per rule.
			"applicable_guest_types": (
				[{"price_key": k} for k in guest_types] if guest_types else []
			),
		})
		doc.insert(ignore_permissions=True)
		# Cache per-request enjin — kosongkan supaya dibaca semula.
		frappe.local._travel_price_rules = None
		return doc.name

	def test_loader_marks_stackable_flag_and_priority_order(self):
		single = self._insert_rule(0)
		low = self._insert_rule(1, percent=5, priority=1,
			guest_types=("price_infant",))
		high = self._insert_rule(1, percent=7, priority=9,
			guest_types=("price_adult",))
		names = [b["name"] for b in price_rule.get_active_price_rules()]
		bundles = {b["name"]: b for b in price_rule.get_active_price_rules()}
		self.assertIn(single, bundles)
		self.assertIn(low, bundles)
		self.assertIn(high, bundles)
		self.assertFalse(bundles[single]["stackable"])
		self.assertTrue(bundles[low]["stackable"])
		self.assertTrue(bundles[high]["stackable"])
		# Susunan priority DESC → rule tambahan priority tinggi ditambah dulu.
		self.assertLess(names.index(high), names.index(low))

	def test_doctype_default_not_stackable(self):
		frappe.set_user("Administrator")
		doc = frappe.get_doc({
			"doctype": "Travel Price Rule",
			"rule_name": "ENGINE DEFAULT " + frappe.utils.random_string(6),
			"discount_type": "Percentage",
			"discount_percent": 10,
			"valid_from": frappe.utils.add_days(frappe.utils.nowdate(), -1),
			"valid_until": frappe.utils.add_days(frappe.utils.nowdate(), 30),
		})
		doc.insert(ignore_permissions=True)
		self.assertEqual(doc.is_stackable, 0)

	# ── Validasi doctype: guard scope rule Tambahan ──

	def _stackable_args(self, **kw):
		args = {
			"doctype": "Travel Price Rule",
			"rule_name": "ENGINE GUARD " + frappe.utils.random_string(6),
			"discount_type": "Percentage",
			"discount_percent": 5,
			"is_active": 1,
			"valid_from": frappe.utils.add_days(frappe.utils.nowdate(), -1),
			"valid_until": frappe.utils.add_days(frappe.utils.nowdate(), 30),
		}
		args.update(kw)
		return args

	def test_stackable_requires_scope(self):
		# Guard: rule Tambahan TANPA sebarang scope ditolak...
		frappe.set_user("Administrator")
		with self.assertRaises(frappe.ValidationError):
			frappe.get_doc(self._stackable_args(is_stackable=1)).insert(
				ignore_permissions=True)
		# ...rule Tunggal tanpa scope kekal sah (promo umum best-only)...
		doc = frappe.get_doc(self._stackable_args(is_stackable=0))
		doc.insert(ignore_permissions=True)
		self.assertEqual(doc.is_stackable, 0)
		# ...dan rule Tambahan DENGAN scope diterima.
		doc = frappe.get_doc(self._stackable_args(is_stackable=1,
			applicable_guest_types=[{"price_key": "price_infant"}]))
		doc.insert(ignore_permissions=True)
		self.assertEqual(doc.is_stackable, 1)

	def test_stackable_identical_scope_blocked(self):
		frappe.set_user("Administrator")
		scope = {"applicable_guest_types": [{"price_key": "price_children"}]}
		first = frappe.get_doc(self._stackable_args(
			is_stackable=1, **scope))
		first.insert(ignore_permissions=True)
		# Rule Tambahan AKTIF kedua, scope IDENTIK → disekat.
		with self.assertRaises(frappe.ValidationError):
			frappe.get_doc(self._stackable_args(is_stackable=1, **scope)).insert(
				ignore_permissions=True)
		# Scope berbeza (guest type lain) → diterima.
		other = frappe.get_doc(self._stackable_args(is_stackable=1,
			applicable_guest_types=[{"price_key": "price_infant"}]))
		other.insert(ignore_permissions=True)
		# Rule Tambahan TIDAK AKTIF ber scope identik → diterima (enjin
		# hanya baca rule aktif; pengaktifan kemudian yang akan disemak).
		inactive = frappe.get_doc(self._stackable_args(
			is_stackable=1, is_active=0, **scope))
		inactive.insert(ignore_permissions=True)
		# Rule TUNGGAL ber scope sama → diterima (corak biasa: rule
		# tambahan "menumpang" promo tunggal yang sama).
		single = frappe.get_doc(self._stackable_args(is_stackable=0, **scope))
		single.insert(ignore_permissions=True)
		# Pengaktifan rule tak aktif ber scope identik (kini dua AKTIF)
		# turut disekat melalui toggle doc.save().
		inactive.is_active = 1
		with self.assertRaises(frappe.ValidationError):
			inactive.save(ignore_permissions=True)
