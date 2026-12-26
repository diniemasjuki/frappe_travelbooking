# Copyright (c) 2026, WargaPrihatin and contributors
# For license information, please see license.txt

# Batch manifest Aroya — satu fail Excel yang diupload = satu batch.
# Baris manifest (Rooming Aroya) terlink melalui medan `batch`.
# Logik upload/assign/export hidup dalam travel_booking/api/aroya_manifest.py.

import frappe
from frappe.model.document import Document


class AroyaManifestBatch(Document):
	# begin: auto-generated types
	# This code is auto-generated. Do not modify anything in this block.

	from typing import TYPE_CHECKING

	if TYPE_CHECKING:
		from frappe.types import DF

		aroya_group_no: DF.Data | None
		batch_title: DF.Data | None
		column_kinds: DF.LongText | None
		column_order: DF.LongText | None
		cruise_schedule: DF.Link | None
		header_row_index: DF.Int
		manifest_file: DF.Attach | None
		original_filename: DF.Data | None
		package_type: DF.Data | None
		sail_date_from: DF.Date | None
		sail_date_to: DF.Date | None
		ship: DF.Data | None
		sheet_name: DF.Data | None
		status: DF.Literal[None, "In Progress", "Completed", "Archived"]
		total_rows: DF.Int
		upload_defaults: DF.LongText | None
		voyage_no: DF.Data | None
		assigned_rows: DF.Int
	# end: auto-generated types

	_DOCTYPE_NAME = "Aroya Manifest Batch"
