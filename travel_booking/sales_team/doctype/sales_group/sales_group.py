# Copyright (c) 2026, Warga Prihatin and contributors
# For license information, please see license.txt

import frappe
from frappe import _
from frappe.model.document import Document
from frappe.utils import flt

from travel_booking.api.sales_team.lookup import get_settings
from travel_booking.api.sales_team.tiers import resolve_tier_rate, validate_tiers


class SalesGroup(Document):
	_DOCTYPE_NAME = "Sales Group"

	def validate(self):
		# Snapshot mata wang penilaian — rujukan options Currency pada child tier.
		self.evaluation_currency = get_settings()["evaluation_currency"]

		errors = validate_tiers(
			[{"min_amount": t.min_amount, "rate_percent": t.rate_percent} for t in self.tiers]
		)
		if errors:
			frappe.throw("<br>".join(errors))

		if not (0 <= flt(self.base_rate_percent) <= 100):
			frappe.throw(_("Base Rate must be between 0 and 100."))
		if not (0 <= flt(self.head_bonus_percent) <= 100):
			frappe.throw(_("Head of Sales Bonus must be between 0 and 100."))

		if self.sales_person_node:
			node = frappe.db.get_value(
				"Sales Person", self.sales_person_node, ["is_group", "enabled"], as_dict=True
			)
			if not node:
				frappe.throw(_("Sales Person Tree Node {0} not found.").format(self.sales_person_node))
			if not node.is_group:
				frappe.throw(_("Sales Person Tree Node must be a group node (Is Group checked)."))
			clash = frappe.db.get_value(
				"Sales Group",
				{"sales_person_node": self.sales_person_node, "name": ("!=", self.name or "")},
				"name",
			)
			if clash:
				frappe.throw(
					_("Tree Node {0} is already used by Sales Group {1}.").format(
						self.sales_person_node, clash
					)
				)

		if self.head_of_sales:
			head = frappe.db.get_value(
				"Sales Person", self.head_of_sales, ["is_group", "enabled", "lft", "rgt"], as_dict=True
			)
			if not head:
				frappe.throw(_("Head of Sales {0} not found.").format(self.head_of_sales))
			if head.is_group:
				frappe.throw(_("Head of Sales must be an individual Sales Person, not a group node."))
			if not head.enabled:
				frappe.throw(
					_("Head of Sales {0} is disabled — a group Head of Sales must be an active member.").format(
						self.head_of_sales
					)
				)
			# HoS MESTI ahli group ini — kedudukannya dalam pokok Sales Person
			# mesti berada di bawah node group (subtree lft/rgt), sama dengan
			# takrifan keahlian yang dipakai untuk kiraan prestasi & bonus HoS.
			if self.sales_person_node:
				node_bounds = frappe.db.get_value(
					"Sales Person", self.sales_person_node, ["lft", "rgt"], as_dict=True
				)
				if (
					node_bounds
					and node_bounds.lft is not None
					and head.lft is not None
					and not (node_bounds.lft <= head.lft and head.rgt <= node_bounds.rgt)
				):
					frappe.throw(
						_("Head of Sales {0} is not a member of this group — choose a Sales Person under tree node {1}.").format(
							self.head_of_sales, self.sales_person_node
						)
					)

	def get_base_rate(self) -> float:
		"""Kadar base ahli: tetapan group, jika kosong lalai Sales Team Settings."""
		rate = flt(self.base_rate_percent)
		return rate if rate > 0 else flt(get_settings()["default_base_rate"])

	def get_tier_rate(self, total: float) -> dict | None:
		"""Tier yang tercapai bagi jumlah jualan group (mata wang HQ)."""
		return resolve_tier_rate(
			[{"min_amount": t.min_amount, "rate_percent": t.rate_percent} for t in self.tiers],
			total,
		)
