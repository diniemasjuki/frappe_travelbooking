# Copyright (c) 2026, WargaPrihatin and contributors
# For license information, please see license.txt

import frappe
from frappe.model.document import Document
from frappe.utils import cint, flt


class TravelPriceRule(Document):
	# begin: auto-generated types
	# This code is auto-generated. Do not modify anything in this block.

	from typing import TYPE_CHECKING

	if TYPE_CHECKING:
		from frappe.types import DF
		from travel_booking.module_travel_booking.doctype.travel_price_rule_amount.travel_price_rule_amount import TravelPriceRuleAmount
		from travel_booking.module_travel_booking.doctype.travel_price_rule_group_date.travel_price_rule_group_date import TravelPriceRuleGroupDate
		from travel_booking.module_travel_booking.doctype.travel_price_rule_guest_type.travel_price_rule_guest_type import TravelPriceRuleGuestType
		from travel_booking.module_travel_booking.doctype.travel_price_rule_package.travel_price_rule_package import TravelPriceRulePackage
		from travel_booking.module_travel_booking.doctype.travel_price_rule_room_category.travel_price_rule_room_category import TravelPriceRuleRoomCategory
		from travel_booking.module_travel_booking.doctype.travel_price_rule_trip.travel_price_rule_trip import TravelPriceRuleTrip

		applicable_group_dates: DF.TableMultiSelect[TravelPriceRuleGroupDate]
		applicable_guest_types: DF.Table[TravelPriceRuleGuestType]
		applicable_packages: DF.TableMultiSelect[TravelPriceRulePackage]
		applicable_room_categories: DF.TableMultiSelect[TravelPriceRuleRoomCategory]
		applicable_trips: DF.TableMultiSelect[TravelPriceRuleTrip]
		discount_amounts: DF.Table[TravelPriceRuleAmount]
		discount_percent: DF.Percent
		discount_type: DF.Literal["Percentage", "Fixed Amount"]
		is_active: DF.Check
		is_stackable: DF.Check
		min_days_before_departure: DF.Int
		priority: DF.Int
		promo_label: DF.Data | None
		rule_name: DF.Data
		valid_from: DF.Date
		valid_until: DF.Date
	# end: auto-generated types

	_DOCTYPE_NAME = "Travel Price Rule"

	# Child table scope — susunan = komponen cap jari scope (rujuk
	# _scope_fingerprint). Fieldname dokumen, doctype child, field child.
	_STACKABLE_SCOPE_TABLES = (
		("applicable_trips", "Travel Price Rule Trip", "trip"),
		("applicable_group_dates", "Travel Price Rule Group Date", "travel_date"),
		("applicable_packages", "Travel Price Rule Package", "package_offer"),
		("applicable_room_categories", "Travel Price Rule Room Category", "room_category"),
		("applicable_guest_types", "Travel Price Rule Guest Type", "price_key"),
	)

	def validate(self):
		if self.valid_from and self.valid_until and self.valid_from > self.valid_until:
			frappe.throw("Valid From cannot be after Valid Until.", title="Invalid Validity")

		if self.discount_type == "Percentage":
			if flt(self.discount_percent) <= 0:
				frappe.throw(
					"Discount Percent is required for a Percentage price rule.",
					title="Discount Percent Required",
				)
			if flt(self.discount_percent) > 100:
				frappe.throw(
					"Discount Percent cannot exceed 100.",
					title="Discount Percent Invalid",
				)
		elif self.discount_type == "Fixed Amount":
			rows = [
				r for r in (self.discount_amounts or [])
				if r.currency and flt(r.amount) > 0
			]
			if not rows:
				frappe.throw(
					"Fixed Amount price rule must have at least one Currency + "
					"Discount Amount row.",
					title="Discount Amount Required",
				)
			self._validate_amount_currencies(rows)

		self._validate_stackable_scope()
		self._validate_stackable_scope_conflict()

		if cint(self.min_days_before_departure) < 0:
			self.min_days_before_departure = 0

		if not (self.promo_label or "").strip():
			self.promo_label = self.rule_name

	def _validate_stackable_scope(self):
		"""Rule Tambahan (stackable) WAJIB ada sekurang-kurangnya satu
		scope. Rule tanpa scope berkesan pada SEMUA harga — dibenarkan
		bertindih bermakna diskaun berganda global (rule tambahan ditolak
		atas setiap promo lain yang ada). Rule Tunggal tanpa scope kekal
		dibenarkan (best-only, tak berganda)."""
		if not cint(self.is_stackable):
			return
		if any(self.get(fieldname) for fieldname, _dt, _f in self._STACKABLE_SCOPE_TABLES):
			return
		frappe.throw(
			"A Stackable (additional) rule must have at least one scope "
			"(Trip / Group Date / Package / Room Category / Guest Type). "
			"A rule without scope applies to every price and cannot be "
			"marked Stackable — keep it a single rule or narrow its scope.",
			title="Stackable Rule Requires Scope",
		)

	def _validate_stackable_scope_conflict(self):
		"""Dua rule Tambahan AKTIF dengan scope IDENTIK sentiasa
		bertindih bersama pada harga yang sama — hampir tidak pernah
		disengajakan, jadi disekat. Rule Tambahan vs Rule Tunggal ber-
		scope sama KEKAL dibenarkan (corak biasa: rule tambahan
		"menumpang" promo tunggal yang sama)."""
		if not cint(self.is_stackable) or not cint(self.is_active):
			return
		filters = {"is_stackable": 1, "is_active": 1}
		if self.name:  # None semasa insert pertama — self belum dalam DB
			filters["name"] = ["!=", self.name]
		others = frappe.get_all("Travel Price Rule", filters=filters, pluck="name")
		if not others:
			return
		own = self._scope_fingerprint()
		fingerprints = self._stackable_scope_fingerprints(others)
		clash = sorted(n for n, fp in fingerprints.items() if fp == own)
		if clash:
			frappe.throw(
				"Another active Stackable rule already covers this exact "
				"scope: {0}. Two stackable rules with identical scope "
				"always stack together on the same prices — adjust the "
				"scope or deactivate one of them.".format(", ".join(clash)),
				title="Duplicate Stackable Scope",
			)

	def _scope_fingerprint(self):
		"""Cap jari scope dokumen ni — tuple frozenset nilai child table
		(ikut susunan _STACKABLE_SCOPE_TABLES). Scope kosong = frozenset
		kosong (= 'semua' untuk komponen itu)."""
		return tuple(
			frozenset(
				row.get(field) for row in (self.get(fieldname) or []) if row.get(field)
			)
			for fieldname, _dt, field in self._STACKABLE_SCOPE_TABLES
		)

	def _stackable_scope_fingerprints(self, names):
		"""Cap jari scope rule-rule lain (senarai docname) — baca child
		table scope sekali per doctype."""
		per = {n: [set() for _ in self._STACKABLE_SCOPE_TABLES] for n in names}
		for i, (_fn, doctype, field) in enumerate(self._STACKABLE_SCOPE_TABLES):
			for r in frappe.get_all(
				doctype, filters={"parent": ["in", names]},
				fields=["parent", field],
			):
				if r.get(field):
					per[r.parent][i].add(r[field])
		return {n: tuple(frozenset(s) for s in sets) for n, sets in per.items()}

	def _validate_amount_currencies(self, rows):
		"""Setiap currency row mesti diisytiharkan dalam paksi axis
		(Travel Settings > Multi Currency Account) — nilai fixed hanya
		bermakna pada currency yang benar-benar boleh dijual."""
		from travel_booking.api.currency_axis import get_declared_currencies

		declared = get_declared_currencies()
		if not declared:
			return
		for r in rows:
			if r.currency not in declared:
				frappe.throw(
					"Currency '{0}' is not declared in Travel Settings > Multi "
					"Currency Account. Available: {1}.".format(
						r.currency, ", ".join(sorted(declared))
					),
					title="Invalid Discount Currency",
				)
