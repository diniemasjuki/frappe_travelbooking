# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

"""Travel Batch Member — baris anak Travel Batch: SATU tarikh pergi
(Travel Date anchor tunggal, cutover F5) dalam satu batch."""

# No document methods - simple child table


import frappe
from frappe.model.document import Document


class TravelBatchMember(Document):
	# begin: auto-generated types
	# This code is auto-generated. Do not modify anything in this block.

	from typing import TYPE_CHECKING

	if TYPE_CHECKING:
		from frappe.types import DF

		cruise_schedule: DF.Data | None
		departure_date: DF.Date
		return_date: DF.Date
		status: DF.Data | None
		travel_date: DF.Link
		trip: DF.Data | None
	# end: auto-generated types

	pass
