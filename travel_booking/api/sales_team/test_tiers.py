# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

"""Ujian unit fungsi TULUS tier komisen (tiada DB).

Sempadan mengikut keputusan pemilik: ≤ 500,000 → 2%; 500,000.01 –
999,999.99 → 3%; ≥ 1,000,000 → 4%.
"""

from frappe.tests import UnitTestCase

from travel_booking.api.sales_team import tiers


class TierValidationTestCase(UnitTestCase):
	def test_default_tiers_are_valid(self):
		self.assertEqual(tiers.validate_tiers(tiers.default_tiers()), [])

	def test_empty_tiers_allowed(self):
		# Group tanpa tier = kadar base sahaja — sah.
		self.assertEqual(tiers.validate_tiers([]), [])
		self.assertEqual(tiers.validate_tiers(None), [])

	def test_first_tier_must_start_from_zero(self):
		errors = tiers.validate_tiers([{"min_amount": 100, "rate_percent": 2}])
		self.assertEqual(len(errors), 1)
		self.assertIn("0", errors[0])

	def test_tiers_must_be_ascending(self):
		errors = tiers.validate_tiers([
			{"min_amount": 0, "rate_percent": 2},
			{"min_amount": 500, "rate_percent": 3},
			{"min_amount": 500, "rate_percent": 4},
		])
		self.assertEqual(len(errors), 1)
		self.assertIn("Tier #3", errors[0])

	def test_rate_bounds(self):
		errors = tiers.validate_tiers([
			{"min_amount": 0, "rate_percent": 120},
			{"min_amount": 10, "rate_percent": -1},
		])
		self.assertEqual(len(errors), 2)


class TierResolutionTestCase(UnitTestCase):
	def test_owner_boundaries(self):
		t = tiers.default_tiers()
		self.assertEqual(tiers.resolve_tier_rate(t, 0)["rate_percent"], 2)
		self.assertEqual(tiers.resolve_tier_rate(t, 499999.99)["rate_percent"], 2)
		self.assertEqual(tiers.resolve_tier_rate(t, 500000)["rate_percent"], 2)
		self.assertEqual(tiers.resolve_tier_rate(t, 500000.01)["rate_percent"], 3)
		self.assertEqual(tiers.resolve_tier_rate(t, 999999.99)["rate_percent"], 3)
		self.assertEqual(tiers.resolve_tier_rate(t, 1000000)["rate_percent"], 4)
		self.assertEqual(tiers.resolve_tier_rate(t, 2500000)["rate_percent"], 4)

	def test_no_tiers_means_no_tier(self):
		self.assertIsNone(tiers.resolve_tier_rate([], 100))
		self.assertIsNone(tiers.resolve_tier_rate(None, 100))

	def test_unsorted_input_is_handled(self):
		t = [
			{"min_amount": 1000000, "rate_percent": 4},
			{"min_amount": 0, "rate_percent": 2},
		]
		self.assertEqual(tiers.resolve_tier_rate(t, 1500000)["rate_percent"], 4)
		self.assertEqual(tiers.resolve_tier_rate(t, 10)["rate_percent"], 2)

	def test_next_tier_gap(self):
		nxt = tiers.next_tier(tiers.default_tiers(), 400000)
		self.assertEqual(nxt["min_amount"], 500000.01)
		self.assertEqual(nxt["rate_percent"], 3)
		self.assertEqual(nxt["gap"], 100000.01)

	def test_next_tier_none_at_top(self):
		self.assertIsNone(tiers.next_tier(tiers.default_tiers(), 1500000))
