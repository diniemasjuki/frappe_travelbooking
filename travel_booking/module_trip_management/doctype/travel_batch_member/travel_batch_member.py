# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

"""Travel Batch Member — baris anak Travel Batch: SATU tarikh pergi
(Trip Group Date anchor legacy) dalam satu batch. Medan travel_date
(anchor struktur baharu) diisi bila wujud via legacy_tgd."""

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
		current_participants: DF.Int
		departure_date: DF.Date
		max_participants: DF.Int
		return_date: DF.Date
		status: DF.Data | None
		travel_date: DF.Link | None
		trip: DF.Data | None
		trip_group_date: DF.Link | None
	# end: auto-generated types

	pass
