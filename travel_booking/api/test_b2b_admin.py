# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

"""Integration tests untuk API direktori Customers B2B (b2b_admin.py).

Corak IntegrationTestCase (rollback automatik antara test):
- Bentuk respons direktori + pilihan customer_options (dialog create —
  Select, bukan Link, kerana DocPerm Customer ERPNext tiada role custom).
- create_b2b_partner: wajib partner_name + customer; manager-gated
  (Operator ditolak — corak save_b2b_partner).
- delete_b2b_partner: manager-gated; child users/discounts terpadam
  sekali dengan dokumen.
"""

import frappe
from frappe.tests import IntegrationTestCase

from travel_booking.api import b2b_admin


class B2BAdminDirectoryTestCase(IntegrationTestCase):
	def setUp(self):
		super().setUp()
		frappe.set_user("Administrator")
		# Customer untuk Billing Customer partner (autoname naming series —
		# tangkap docname sebenar; rollback antara test memadamkannya).
		doc = frappe.get_doc({
			"doctype": "Customer",
			"customer_name": "Test B2B Billing Customer",
			"customer_type": "Company",
			"customer_group": frappe.db.get_value(
				"Customer Group", {"is_group": 0}, "name") or "Individual",
		})
		doc.insert(ignore_permissions=True)
		self.customer_name = doc.name
		# User Operator — gate create/delete mesti menolaknya.
		if not frappe.db.exists("Role", "Tour Operator"):
			frappe.get_doc({"doctype": "Role", "role_name": "Tour Operator"}).insert()
		self.operator = "test-b2b-operator@example.test"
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

	def test_directory_shape_and_customer_options(self):
		out = b2b_admin.get_b2b_partners()
		self.assertIsInstance(out, dict)
		for key in ("rows", "total", "truncated", "by_status",
				"customer_options"):
			self.assertIn(key, out)
		# Pilihan customer dialog create memuatkan customer ujian.
		self.assertTrue(any(o["name"] == self.customer_name
			for o in out["customer_options"]))

	def test_create_partner_happy_path(self):
		out = b2b_admin.create_b2b_partner({
			"partner_name": "Test Travel Partner",
			"customer": self.customer_name,
			"contact_email": "partner@example.test",
			"default_discount_percent": 10,
		})
		# Autoname naming series B2BP.YY.### — nama bukan partner_name.
		self.assertTrue(frappe.db.exists("Travel B2B Partner", out["name"]))
		pn, cust, disc = frappe.db.get_value("Travel B2B Partner",
			out["name"], ["partner_name", "customer",
			"default_discount_percent"])
		self.assertEqual(pn, "Test Travel Partner")
		self.assertEqual(cust, self.customer_name)
		self.assertEqual(disc, 10)
		# Direktori kini memaparkan partner baharu.
		out = b2b_admin.get_b2b_partners(search="Test Travel Partner")
		self.assertEqual(out["total"], 1)

	def test_create_partner_requires_name_and_customer(self):
		with self.assertRaises(frappe.ValidationError):
			b2b_admin.create_b2b_partner({"customer": self.customer_name})
		with self.assertRaises(frappe.ValidationError):
			b2b_admin.create_b2b_partner({"partner_name": "X",
				"customer": "ZZZ-NO-SUCH-CUSTOMER"})

	def test_create_partner_requires_manager(self):
		frappe.set_user(self.operator)
		# Operator TIADA akses tulis partner (struktur harga B2B).
		with self.assertRaises(frappe.PermissionError):
			b2b_admin.create_b2b_partner({
				"partner_name": "Operator Partner",
				"customer": self.customer_name})


class B2BAdminDeleteTestCase(IntegrationTestCase):
	def setUp(self):
		super().setUp()
		frappe.set_user("Administrator")
		doc = frappe.get_doc({
			"doctype": "Customer",
			"customer_name": "Test B2B Delete Customer",
			"customer_type": "Company",
			"customer_group": frappe.db.get_value(
				"Customer Group", {"is_group": 0}, "name") or "Individual",
		})
		doc.insert(ignore_permissions=True)
		self.customer_name = doc.name
		if not frappe.db.exists("Role", "Tour Operator"):
			frappe.get_doc({"doctype": "Role", "role_name": "Tour Operator"}).insert()
		self.operator = "test-b2b-operator@example.test"
		if not frappe.db.exists("User", self.operator):
			frappe.get_doc({
				"doctype": "User",
				"email": self.operator,
				"first_name": "Test",
				"last_name": "Operator",
				"send_welcome_email": 0,
				"roles": [{"role": "Tour Operator"}],
			}).insert(ignore_permissions=True)
		# User portal partner — child user Link wajib User sebenar.
		self.portal_user = "test-b2b-portal@example.test"
		if not frappe.db.exists("User", self.portal_user):
			frappe.get_doc({
				"doctype": "User",
				"email": self.portal_user,
				"first_name": "Test",
				"last_name": "Portal",
				"send_welcome_email": 0,
			}).insert(ignore_permissions=True)
		# Partner dengan satu child user — mesti terpadam sekali dengan
		# dokumen.
		partner = frappe.get_doc({
			"doctype": "Travel B2B Partner",
			"partner_name": "Test Delete Partner",
			"customer": self.customer_name,
			"status": "Active",
			"default_discount_percent": 5,
			"users": [{"user": self.portal_user, "access_level": "Full"}],
			"package_discounts": [],
		})
		partner.insert(ignore_permissions=True)
		self.partner_name = partner.name

	def tearDown(self):
		frappe.set_user("Administrator")
		super().tearDown()

	def test_delete_partner_happy_path(self):
		out = b2b_admin.delete_b2b_partner(self.partner_name)
		self.assertEqual(out["deleted"], self.partner_name)
		self.assertFalse(frappe.db.exists("Travel B2B Partner",
			self.partner_name))
		# Child rows turut terpadam (cascade dokumen).
		self.assertEqual(frappe.db.count("Travel B2B Partner User",
			{"parent": self.partner_name}), 0)
		# Customer billing TIDAK terjejas.
		self.assertTrue(frappe.db.exists("Customer", self.customer_name))

	def test_delete_partner_requires_manager(self):
		frappe.set_user(self.operator)
		with self.assertRaises(frappe.PermissionError):
			b2b_admin.delete_b2b_partner(self.partner_name)

	def test_delete_partner_not_found_throws(self):
		with self.assertRaises(frappe.DoesNotExistError):
			b2b_admin.delete_b2b_partner("ZZZ-NO-SUCH-PARTNER")
