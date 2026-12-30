# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

"""Integration tests untuk CRUD master Crew di direktori Crew
(resources_api.py — create_crew / save_crew / delete_crew).

Corak IntegrationTestCase (rollback automatik antara test):
- create_crew: wajib crew_name (autoname field:crew_name — nama unik);
  status lalai Active; nilai Select tidak sah ditolak.
- Gate tulis: Tour Operator boleh cipta/simpan (DocPerm Crew); Guest
  ditolak. Gate padam: Operator ditolak (DocPerm Crew tiada delete).
- delete_crew: DITOLAK bila Crew Allocation masih berpaut.
"""

import frappe
from frappe.tests import IntegrationTestCase

from travel_booking.resources_management.api import resources_api


class CrewAdminCrudTestCase(IntegrationTestCase):
	def setUp(self):
		super().setUp()
		frappe.set_user("Administrator")
		if not frappe.db.exists("Role", "Tour Operator"):
			frappe.get_doc({"doctype": "Role", "role_name": "Tour Operator"}).insert()
		self.operator = "test-crew-operator@example.test"
		if not frappe.db.exists("User", self.operator):
			frappe.get_doc({
				"doctype": "User",
				"email": self.operator,
				"first_name": "Test",
				"last_name": "Operator",
				"send_welcome_email": 0,
				"roles": [{"role": "Tour Operator"}],
			}).insert(ignore_permissions=True)

	def tearDown(self):
		frappe.set_user("Administrator")
		super().tearDown()

	def test_create_crew_happy_path(self):
		out = resources_api.create_crew({
			"crew_name": "Test Crew Member",
			"role_position": "Guide",
			"department": "Operations",
			"email": "crew@example.test",
		})
		# Autoname field:crew_name — docname = nama penuh.
		self.assertEqual(out["name"], "Test Crew Member")
		status, role = frappe.db.get_value("Crew", out["name"],
			["status", "role_position"])
		self.assertEqual(status, "Active")  # lalai doctype diisi server
		self.assertEqual(role, "Guide")

	def test_create_crew_requires_name_and_unique(self):
		with self.assertRaises(frappe.ValidationError):
			resources_api.create_crew({"role_position": "Guide"})
		resources_api.create_crew({"crew_name": "Test Duplicate Crew"})
		with self.assertRaises(frappe.ValidationError):
			# Autoname field:crew_name — nama mesti unik.
			resources_api.create_crew({"crew_name": "Test Duplicate Crew"})

	def test_create_crew_invalid_select_throws(self):
		with self.assertRaises(frappe.ValidationError):
			resources_api.create_crew({"crew_name": "Test Bad Select",
				"status": "Retired"})

	def test_save_crew_updates_fields(self):
		resources_api.create_crew({"crew_name": "Test Save Crew"})
		out = resources_api.save_crew("Test Save Crew", {
			"status": "On Leave", "grade": "Captain",
			"phone": "+60-123456789"})
		self.assertEqual(out["status"], "On Leave")
		status, grade = frappe.db.get_value("Crew", "Test Save Crew",
			["status", "grade"])
		self.assertEqual(status, "On Leave")
		self.assertEqual(grade, "Captain")

	def test_write_gate(self):
		frappe.set_user("Guest")
		with self.assertRaises(frappe.PermissionError):
			resources_api.create_crew({"crew_name": "Guest Crew"})
		frappe.set_user("Administrator")
		# Operator boleh cipta/simpan (DocPerm Crew ada create/write).
		frappe.set_user(self.operator)
		out = resources_api.create_crew({"crew_name": "Operator Crew"})
		self.assertEqual(out["name"], "Operator Crew")
		out = resources_api.save_crew("Operator Crew", {"status": "Inactive"})
		self.assertEqual(out["status"], "Inactive")

	def test_delete_gate_and_link_block(self):
		resources_api.create_crew({"crew_name": "Test Delete Crew"})
		# Operator TIADA delete (DocPerm Crew).
		frappe.set_user(self.operator)
		with self.assertRaises(frappe.PermissionError):
			resources_api.delete_crew("Test Delete Crew")
		frappe.set_user("Administrator")
		# Crew Slot berpaut (allocation child) MENYEKAT padaman — anchor
		# Travel Batch (wajib: slot mesti berpaut batch ATAU travel date).
		batch = frappe.get_doc({
			"doctype": "Travel Batch",
			"naming_series": "BT-.YYYY.-.####",
			"status": "Planned",
		}).insert(ignore_permissions=True)
		frappe.get_doc({
			"doctype": "Crew Slot",
			"__newname": "TEST-SLOT-DELETE-CREW",
			"batch": batch.name,
			"start_date": frappe.utils.add_days(frappe.utils.nowdate(), 7),
			"end_date": frappe.utils.add_days(frappe.utils.nowdate(), 9),
			"max_crew": 1,
			"status": "Planned",
			"notes": "Test slot blocking deletion",
			"crew_allocations": [{
				"crew": "Test Delete Crew",
				"crew_name": "Test Delete Crew",
				"role_in_slot": "Guide",
				"allocation_status": "Assigned",
			}],
		}).insert(ignore_permissions=True)
		with self.assertRaises(frappe.ValidationError):
			resources_api.delete_crew("Test Delete Crew")
		# Bersih daripada allocation → padam berjaya.
		frappe.delete_doc("Crew Slot", "TEST-SLOT-DELETE-CREW",
			ignore_permissions=True)
		out = resources_api.delete_crew("Test Delete Crew")
		self.assertEqual(out["deleted"], "Test Delete Crew")
		self.assertFalse(frappe.db.exists("Crew", "Test Delete Crew"))

	def test_delete_crew_not_found_throws(self):
		with self.assertRaises(frappe.DoesNotExistError):
			resources_api.delete_crew("ZZZ-NO-SUCH-CREW")
