# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

import frappe
from frappe import _
from frappe.model.document import Document
from frappe.utils import cint, flt


class SalesTeamSettings(Document):
	_DOCTYPE_NAME = "Sales Team Settings"

	def validate(self):
		if not self.evaluation_currency:
			frappe.throw(_("Evaluation Currency is required."))
		if not frappe.db.exists("Currency", self.evaluation_currency):
			frappe.throw(_("Evaluation Currency {0} does not exist.").format(self.evaluation_currency))

		if self.hq_company and not frappe.db.exists("Company", self.hq_company):
			frappe.throw(_("HQ Company {0} does not exist.").format(self.hq_company))

		if not (0 <= flt(self.default_base_rate) <= 100):
			frappe.throw(_("Default Base Rate must be between 0 and 100."))

		if not (0 <= cint(self.fx_max_age_days) <= 3650):
			frappe.throw(_("Max Exchange Rate Age must be between 0 and 3650 days."))

		self.validate_company_accounts()

	def validate_company_accounts(self):
		seen = set()
		for row in self.company_accounts or []:
			if not row.company:
				continue
			if row.company in seen:
				frappe.throw(_("Company {0} muncul lebih daripada sekali pada Payout Accounts.").format(row.company))
			seen.add(row.company)
			for fieldname in ("commission_account", "payable_account", "inter_company_account"):
				account = row.get(fieldname)
				if account and frappe.db.get_value("Account", account, "company") != row.company:
					frappe.throw(
						_("Account {0} bukan milik syarikat {1}.").format(account, row.company)
					)
