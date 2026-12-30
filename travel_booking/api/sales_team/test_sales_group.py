# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

"""Ujian integrasi peraturan Sales Group — Head of Sales MESTI ahli group
itu sendiri.

Keahlian = kedudukan dalam pokok Sales Person DI BAWAH node group (subtree
lft/rgt), individu dan aktif — takrifan yang sama dipakai untuk kiraan
ahli (`_member_count`) dan bonus Head of Sales. Yang disahkan: ketua dalam
group diterima (termasuk yang berada dalam sub-node bersarang), ketua luar
subtree ditolak, ketua yang dilumpuhkan ditolak, group tanpa ketua
dibenarkan, dan group sedia ada tidak boleh menukar ketua kepada bukan
ahli.
"""

import frappe
from frappe.exceptions import ValidationError
from frappe.tests import IntegrationTestCase

from travel_booking.api.sales_team._test_support import SalesTeamTestMixin
from travel_booking.api.sales_team.tiers import default_tiers


class SalesGroupHeadMembershipTestCase(SalesTeamTestMixin, IntegrationTestCase):
	def _group(self, head=None, node=None):
		"""Group ujian dengan NODE SENDIRI (node mixin dipakai group mixin —
		node Sales Group unik antara group)."""
		tag = frappe.utils.random_string(6).upper()
		node = node or self._make_person(
			f"ST HR Node {tag}", is_group=1, parent=self.node
		)
		doc = frappe.get_doc({
			"doctype": "Sales Group",
			"group_name": f"ST Head Rule {tag}",
			"sales_person_node": node,
			"head_of_sales": head,
			"tiers": default_tiers(),
		})
		doc.insert(ignore_permissions=True)
		return doc

	def _node_with_member(self, prefix="ST HR"):
		"""(node, ahli) — node baharu dengan SATU individu di dalamnya."""
		tag = frappe.utils.random_string(6).upper()
		node = self._make_person(f"{prefix} Node {tag}", is_group=1, parent=self.node)
		member = self._make_person(f"{prefix} Member {tag}", parent=node)
		return node, member

	# ── diterima ──
	def test_head_inside_group_is_accepted(self):
		node, member = self._node_with_member()
		doc = self._group(head=member, node=node)
		self.assertEqual(doc.head_of_sales, member)

	def test_head_in_nested_subnode_is_still_a_member(self):
		node, _member = self._node_with_member()
		sub = self._make_person(f"ST HR Sub {frappe.utils.random_string(4).upper()}",
			is_group=1, parent=node)
		deep = self._make_person(f"ST HR Deep {frappe.utils.random_string(4).upper()}",
			parent=sub)
		doc = self._group(head=deep, node=node)
		self.assertEqual(doc.head_of_sales, deep)

	def test_headless_group_is_allowed(self):
		doc = self._group(head=None)
		self.assertIsNone(doc.head_of_sales)

	# ── ditolak ──
	def test_head_outside_group_is_rejected(self):
		node, member = self._node_with_member()
		outsider = self._make_person(f"ST Outsider {frappe.utils.random_string(4).upper()}")
		with self.assertRaises(ValidationError):
			self._group(head=outsider, node=node)

	def test_disabled_head_is_rejected(self):
		node, member = self._node_with_member()
		frappe.db.set_value("Sales Person", member, "enabled", 0)
		with self.assertRaises(ValidationError):
			self._group(head=member, node=node)

	def test_existing_group_cannot_switch_head_outside(self):
		node, member = self._node_with_member()
		doc = self._group(head=member, node=node)
		doc.head_of_sales = self._make_person(
			f"ST Outsider {frappe.utils.random_string(4).upper()}"
		)
		with self.assertRaises(ValidationError):
			doc.save(ignore_permissions=True)
