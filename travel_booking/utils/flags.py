# travel_booking/utils/flags.py
# Cutover F5 SELESAI — struktur baharu (Travel Date / Package Offer) ialah
# satu-satunya laluan. Fungsi ini dikekalkan sebagai stub True supaya import
# sedia ada tidak pecah; suis Travel Settings.use_package_offers telah
# dibuang (patch v73 set 1, v74 buang medan/kolum).


def use_package_offers() -> bool:
	"""F5: sentiasa True — struktur baharu ialah satu-satunya laluan."""
	return True
