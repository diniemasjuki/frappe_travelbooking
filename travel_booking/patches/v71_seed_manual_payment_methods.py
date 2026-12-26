# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

"""Seed Mode of Payment (Bank Transfer, Cash, Card Terminal, Other) dan
jadual Travel Settings > Manual Payment Methods."""

import frappe


def execute():
	from travel_booking.install import _ensure_manual_payment_methods

	_ensure_manual_payment_methods()
	frappe.db.commit()
