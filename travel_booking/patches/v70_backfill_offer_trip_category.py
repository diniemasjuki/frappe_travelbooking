# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

"""Backfill Package Offer.trip_category daripada Travel Date induk."""

import frappe


def execute():
	if not frappe.db.has_column("Package Offer", "trip_category"):
		return
	if not frappe.db.has_column("Travel Date", "trip_category"):
		return

	frappe.db.sql(
		"""
		UPDATE `tabPackage Offer` po
		INNER JOIN `tabTravel Date` td ON td.name = po.travel_date
		SET po.trip_category = td.trip_category
		WHERE IFNULL(po.trip_category, '') = ''
		  AND IFNULL(td.trip_category, '') != ''
		"""
	)
	frappe.db.commit()
