# Diagnostic script untuk check data connectivity
# Run via: bench --site dev.rpwp.my execute travel_booking.api.diagnose_trip_data.check_data

import frappe

@frappe.whitelist(roles=["System Manager", "Tour Manager"])
def check_data():
	"""
	Check jika Trip, Travel Date, dan Package Offer ada data dan connect
	(hierarki Trip >> Travel Date >> Package Offer — cutover F5).
	"""
	result = {
		'trips': [],
		'connectivity': {
			'trip_with_dates': 0,
			'trip_with_offers': 0,
			'total_dates': 0,
			'total_offers': 0
		},
		'sample_data': {}
	}

	try:
		# 1. Dapatkan semua trips
		trips = frappe.get_all('Trip', fields=['name', 'trip_name', 'status'], limit=10)
		result['trips'] = trips

		for trip in trips:
			trip_name = trip.name

			# Check dates untuk trip ini (anchor tunggal — cutover F5)
			dates = frappe.get_all('Travel Date',
				fields=['name', 'travel_date_name', 'departure_date', 'status'],
				filters={'trip': trip_name},
				limit=5
			)

			if dates:
				result['connectivity']['trip_with_dates'] += 1
				result['connectivity']['total_dates'] += len(dates)

				if 'sample_dates' not in result['sample_data']:
					result['sample_data']['dates'] = dates

			# Check offers untuk trip ini
			offers = frappe.get_all('Package Offer',
				fields=['name', 'offer_name', 'status_editorial'],
				filters={'trip': trip_name},
				limit=5
			)

			if offers:
				result['connectivity']['trip_with_offers'] += 1
				result['connectivity']['total_offers'] += len(offers)

				if 'sample_offers' not in result['sample_data']:
					result['sample_data']['offers'] = offers

	except Exception as e:
		result['error'] = str(e)
		frappe.log_error(frappe.get_traceback(), 'TripCmd: Diagnose Error')

	return result
