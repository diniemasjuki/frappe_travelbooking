# Copyright (c) 2026, WargaPrihatin and contributors
# For license information, please see license.txt

# import frappe
from frappe.model.document import Document


class RoomingAroya(Document):
	# begin: auto-generated types
	# This code is auto-generated. Do not modify anything in this block.

	from typing import TYPE_CHECKING

	if TYPE_CHECKING:
		from frappe.types import DF

		batch: DF.Link | None
		birthdate: DF.Date | None
		city: DF.Data | None
		country_of_birth: DF.Data | None
		cruise_schedule: DF.Link | None
		delegrate_no: DF.Data | None
		email: DF.Data | None
		first_name: DF.Data | None
		gender: DF.Data | None
		guest_no: DF.Data | None
		int_code: DF.Data | None
		intcode_country: DF.Data | None
		language: DF.Data | None
		last_name: DF.Data | None
		localized_first_name: DF.Data | None
		localized_last_name: DF.Data | None
		package_type: DF.Data | None
		reservation_contact: DF.Data | None
		residency: DF.Data | None
		raw_values: DF.LongText | None
		pristine_values: DF.LongText | None
		row_index: DF.Int
		sail_date_from: DF.Date | None
		sail_date_to: DF.Date | None
		ship: DF.Data | None
		sms_can_contact: DF.Data | None
		state: DF.Data | None
		stateroom_category: DF.Data | None
		stateroom_no: DF.Data | None
		telephone: DF.Data | None
		traveller_link: DF.Link | None
		voyage_no: DF.Data | None
	# end: auto-generated types

	_DOCTYPE_NAME = "Rooming Aroya"
