# travel_booking/install.py
#
# before_install — Frappe panggil ni SEBELUM travel_booking dipasang ke site.
# after_install  — Frappe panggil ni SELEPAS travel_booking dipasang.
#
# Kedua-duanya idempotent (selamat dipanggil berulang — cth semama `bench
# --site xxx migrate` selepas upgrade Frappe/ERPNext). Setiap langkah
# semak kewujudan rekod dulu sebelum cipta, jadi tak akan duplikat.
#
# PENTING: TIDAK ubah/migrate mana-mana DocType JSON di sini — install hook
# cuma cipta DATA lalai (rekod-rekod individual) yang app bergantung untuk
# berfungsi penuh, BUKAN perubahan schema.

import frappe


def before_install():
	"""Sahkan ERPNext sedia ada sebelum travel_booking dipasang.

	travel_booking bergantung penuh kepada ERPNext — Customer, Sales Order,
	Payment Entry, Sales Invoice, Item, Currency Exchange, Price List, dsb.

	GUNA frappe.get_installed_apps() — BUKAN frappe.db.exists("Installed
	Application", ...) — sebab query DB terus ke Installed Application
	boleh pulangkan False palsu semasa konteks install (timing/naming
	berbeza merentasi versi Frappe), walhal ERPNext memang dah dipasang.
	frappe.get_installed_apps() baca dari cache/session yang dah stabil.

	NOTA: required_apps = ["erpnext"] dalam hooks.py dah enforce check ni
	di peringkat framework Frappe. before_install ni cuma fallback tambahan
	untuk mesej yang lebih jelas kalau somehow check framework lepas.
	"""
	if "erpnext" not in frappe.get_installed_apps():
		frappe.throw(
			"ERPNext must be installed before installing Travel Booking. "
			"Please run: bench --site <site> install-app erpnext"
		)


def after_install():
	"""Cipta rekod-rekod lalai yang travel_booking bergantung untuk berfungsi.

	Semua langkah idempotent — selamat dipanggil berulang (migrate/upgrade)
	tanpa cipta duplikat. Tidak sentuh schema DocType langsung.
	"""
	_create_customer_portal_role()
	# [v79] Module Affiliate (dipindah daripada app "affiliate") — Role
	# "Affiliate" (desk_access=0) untuk pendaftaran self-service portal.
	from travel_booking.affiliate.install import after_install as _affiliate_after_install
	_affiliate_after_install()
	_create_travel_item()
	_create_default_travel_settings()
	_create_default_travel_website()
	_create_email_templates()
	_create_b2b_email_templates()
	_seed_email_notification_settings()
	_create_print_format()
	_ensure_on_behalf_roles()
	_ensure_manual_payment_methods()


# ══════════════════════════════════════════════
# 1. ROLE — "Customer" (portal)
# ══════════════════════════════════════════════

def _create_customer_portal_role():
	"""Role untuk pengguna portal (Website User) yang buat booking.
	Role ni di-assign kepada setiap User yang dicipta oleh
	_ensure_portal_user() dalam booking_engine.py.
	"""
	if frappe.db.exists("Role", "Customer"):
		return

	role = frappe.get_doc({
		"doctype":           "Role",
		"role_name":         "Customer",
		"home_page":         "/traveller",
		"desk_access":       0,  # portal-only — tiada akses Desk
		"disabled":          0,
	})
	role.insert(ignore_permissions=True)


# ══════════════════════════════════════════════
# 2. ITEM — "TRAVEL-PKG"
# ══════════════════════════════════════════════

def _create_travel_item():
	"""Item service "TRAVEL-PKG" yang guna untuk SEMUA baris Sales Order
	booking (pax dari semua jenis — Main Guest/Extra Bed/Infant/Voucher/
	Referral — kongsi item yang sama, rate berbeza per baris).

	Ini sama dengan _get_or_create_travel_item() di so_helpers.py — cipta di
	sini sekali gus semasa install supaya SO pertama tak perlu cipta on-the-
	fly (lebih bersih untuk audit awal).
	"""
	from travel_booking.api.constants import TRAVEL_ITEM_CODE

	if frappe.db.exists("Item", TRAVEL_ITEM_CODE):
		return

	frappe.get_doc({
		"doctype":                       "Item",
		"item_code":                     TRAVEL_ITEM_CODE,
		"item_name":                     "Travel Package",
		"item_group":                    "Services",
		"stock_uom":                     "Nos",
		"is_stock_item":                 0,
		"is_sales_item":                 1,
		"include_item_in_manufacturing": 0,
	}).insert(ignore_permissions=True)


# ══════════════════════════════════════════════
# 3. TRAVEL SETTINGS — lalai
# ══════════════════════════════════════════════

def _create_default_travel_settings():
	"""Travel Settings adalah Single doctype (satu rekod sahaja). Cipta
	rekod kosong lalai supaya admin boleh terus buka & konfigurasi di
	Desk tanpa crash (beberapa field dibaca oleh app guna getattr()
	dengan fallback, jadi rekod kosong masih selamat).
	"""
	if frappe.db.exists("Travel Settings", "Travel Settings"):
		return

	settings = frappe.get_doc({
		"doctype":                   "Travel Settings",
		# Lalai-lalai yang paling selamat/umum:
		"default_deposit_percent":   20,
		"otp_expiry_minutes":        10,
		"email_verified_session_minutes": 30,
	})
	settings.insert(ignore_permissions=True)


# ══════════════════════════════════════════════
# 3b. TRAVEL WEBSITE — lalai (singleton)
# ══════════════════════════════════════════════

def _default_cruise_trip_sections():
	"""Baris lalai Trip Listing Sections homepage cruise — satu seksyen
	per Trip Category cruise (is_cruise_trip=1) yang wujud, mengikut
	kronologi kategori. Tiada kategori cruise → tiada baris (homepage
	kosong sehingga admin konfigurasi; selamat untuk install segar).
	"""
	sections = []
	sort = 10
	for cat in frappe.get_all(
		"Trip Category",
		filters={"is_cruise_trip": 1},
		fields=["name", "description"],
		order_by="creation asc",
	):
		sections.append({
			"section_label": "Featured Voyages",
			"section_title": cat.name,
			"section_subtitle": (cat.description or "").strip(),
			"travel_date_category": cat.name,
			"max_listings": 6,
			"cta_label": "View All Cruises",
			"cta_url": "/cruises",
			"sort_order": sort,
			"is_active": 1,
		})
		sort += 10
	return sections



def _create_default_travel_website():
	"""Travel Website adalah Single doctype (satu rekod). Seed dengan
	keseluruhan kandungan hardcoded yang asal daripada cruise.html,
	tour.html, public_nav.html, public_footer.html — supaya halaman
	awam kelihatan sama sebelum dan selepas refactor config-driven.

	Footer link /destinations (404 lama) dibetulkan → /cruises + /tours.
	"""
	doc = frappe.get_doc("Travel Website", "Travel Website")
	if doc.cruise_hero_tag:
		return  # sudah di-seed

	menu = [
		{"label": "Tour", "url": "/tour", "active_nav_key": "tour",
		 "open_in_new_tab": 0, "is_active": 1, "sort_order": 1},
		{"label": "Cruise", "url": "/cruise", "active_nav_key": "cruise",
		 "open_in_new_tab": 0, "is_active": 1, "sort_order": 2},
		{"label": "All Trip", "url": "/trips", "active_nav_key": "trips",
		 "open_in_new_tab": 0, "is_active": 1, "sort_order": 3},
	]
	nav_cta_label = "Manage Booking"
	nav_cta_url = "/traveller"

	footer_links = [
		{"column_title": "Explore", "label": "All Trips", "url": "/trips",
		 "is_active": 1, "sort_order": 1},
		{"column_title": "Explore", "label": "Cruises", "url": "/cruises",
		 "is_active": 1, "sort_order": 2},
		{"column_title": "Explore", "label": "Tours", "url": "/tours",
		 "is_active": 1, "sort_order": 3},
		{"column_title": "Explore", "label": "My Bookings", "url": "/traveller",
		 "is_active": 1, "sort_order": 4},
	]

	cruise_benefits = [
		{"icon": "ti-utensils", "title": "All-Inclusive Dining",
		 "description": "Gourmet meals from around the world. Specialty restaurants, casual buffets, and 24-hour room service included in every package.",
		 "is_active": 1, "sort_order": 1},
		{"icon": "ti-theater", "title": "World-Class Entertainment",
		 "description": "Broadway-style shows, live music, casinos, and themed parties every night. Entertainment that rivals top land resorts.",
		 "is_active": 1, "sort_order": 2},
		{"icon": "ti-building-arch", "title": "Luxury Accommodations",
		 "description": "From cozy interior staterooms to expansive suites with private balconies. Your floating hotel offers unparalleled comfort at sea.",
		 "is_active": 1, "sort_order": 3},
		{"icon": "ti-map-2", "title": "Multiple Destinations",
		 "description": "Wake up in a new port every day. Visit multiple countries without repacking. The most efficient way to see the world.",
		 "is_active": 1, "sort_order": 4},
		{"icon": "ti-kids", "title": "Kids Cruise Free*",
		 "description": "Select voyages offer complimentary passage for children. Dedicated kids' clubs and family activities keep everyone entertained.",
		 "is_active": 1, "sort_order": 5},
		{"icon": "ti-headset", "title": "24/7 Concierge",
		 "description": "Our travel specialists support you before, during, and after your voyage. Shore excursion bookings, special requests — we handle it all.",
		 "is_active": 1, "sort_order": 6},
	]
	cruise_testimonials = [
		{"rating": 5, "quote": "The Mediterranean cruise exceeded all expectations. The ship was immaculate, food phenomenal, and the Greek island stops were absolutely magical.",
		 "author": "Amina & Family", "context_label": "Mediterranean Voyage · Aug 2025", "sort_order": 1},
		{"rating": 5, "quote": "First-time cruisers here — Rarecation made everything seamless. The kids club was a lifesaver! Already booked our Alaska cruise for next year.",
		 "author": "The Tan Family", "context_label": "Caribbean Explorer · Jul 2025", "sort_order": 2},
		{"rating": 5, "quote": "Anniversary trip of a lifetime. Balcony cabin, specialty dining every night, and the Northern Lights from deck — unforgettable.",
		 "author": "David & Sarah M.", "context_label": "Norwegian Fjords · Jun 2025", "sort_order": 3},
	]

	tour_benefits = [
		{"icon": "ti-user-heart", "title": "Expert Local Guides",
		 "description": "Knowledgeable, passionate guides who bring each destination to life. Gain insights only locals know — from hidden gems to cultural context.",
		 "is_active": 1, "sort_order": 1},
		{"icon": "ti-building-hotel", "title": "Handpicked Hotels",
		 "description": "From boutique stays to 5-star resorts, we select accommodations for comfort, location, and character. Rest well after every adventure.",
		 "is_active": 1, "sort_order": 2},
		{"icon": "ti-world", "title": "Cultural Immersion",
		 "description": "Go beyond tourist spots. Cook with locals, visit artisans, and experience traditions that define each destination's soul.",
		 "is_active": 1, "sort_order": 3},
		{"icon": "ti-users-group", "title": "Small Group Sizes",
		 "description": "Intimate groups of 8–16 travellers mean personal attention, flexible pacing, and authentic interactions — never a herd.",
		 "is_active": 1, "sort_order": 4},
		{"icon": "ti-route", "title": "Flexible Itineraries",
		 "description": "Balanced schedules with free time to explore. Optional excursions let you customise each day to your interests and energy.",
		 "is_active": 1, "sort_order": 5},
		{"icon": "ti-headset", "title": "24/7 Support",
		 "description": "From pre-departure planning to on-the-ground assistance, our team is one call away — anytime, anywhere in the world.",
		 "is_active": 1, "sort_order": 6},
	]
	tour_testimonials = [
		{"rating": 5, "quote": "The Japan cultural tour was beyond expectations. Our guide knew every hidden temple and the best local restaurants. The ryokan stay was unforgettable.",
		 "author": "Mei Ling & Family", "context_label": "Japan Cultural Journey · Apr 2025", "sort_order": 1},
		{"rating": 5, "quote": "Turkey exceeded all our expectations. From hot air balloons in Cappadocia to the markets of Istanbul — every day was a new adventure. Perfectly organised.",
		 "author": "The Rahman Family", "context_label": "Turkey Explorer · May 2025", "sort_order": 2},
		{"rating": 5, "quote": "Our Europe multi-country tour was seamless. Hotels were centrally located, guides were knowledgeable, and the small group felt like travelling with friends.",
		 "author": "Aisha & Kamal", "context_label": "European Grand Tour · Jun 2025", "sort_order": 3},
	]

	data = {
		"doctype": "Travel Website",

		# ── Common tab ──
		"website_logo": "",
		"footer_tagline": "Cruise & travel experiences, curated.",
		"footer_links": footer_links,
		"support_email": "contact@rpwp.my",
		"copyright_text": "Rarecation. All rights reserved.",
		"social_facebook": "",
		"social_instagram": "",
		"social_whatsapp": "",

		# ── Cruise tab ──
		"cruise_menu": menu,
		"cruise_nav_cta_label": nav_cta_label,
		"cruise_nav_cta_url": nav_cta_url,
		"cruise_hero_tag": "✦ Set Sail on Extraordinary Voyages",
		"cruise_hero_title": "Discover Your Perfect<br/><em>Cruise Adventure</em>",
		"cruise_hero_intro": "Explore breathtaking destinations aboard world-class luxury liners. All-inclusive dining, entertainment, and unforgettable experiences await.",
		"cruise_trip_sections": _default_cruise_trip_sections(),
		"cruise_whyus_tag": "Why Choose Us",
		"cruise_whyus_title": "The Rarecation Difference",
		"cruise_whyus_subtitle": "Everything you need, all included — no hidden surprises",
		"cruise_benefits": cruise_benefits,
		"cruise_dest_tag": "Explore",
		"cruise_dest_title": "Sought-After Destinations",
		"cruise_dest_subtitle": "Discover the world's most spectacular ports of call",
		"cruise_testi_tag": "Traveller Stories",
		"cruise_testi_title": "What Our Guests Say",
		"cruise_testi_subtitle": "Real experiences from real cruisers",
		"cruise_testimonials": cruise_testimonials,
		"cruise_cta_icon": "ti-sail-boat",
		"cruise_cta_tag": "Your Voyage Awaits",
		"cruise_cta_title": "Ready to Set Sail?",
		"cruise_cta_body": "Your perfect cruise is just a few clicks away. Start exploring today.",
		"cruise_cta_primary_label": "Browse Cruises",
		"cruise_cta_primary_url": "/cruises",
		"cruise_cta_secondary_label": "View All Trips",
		"cruise_cta_secondary_url": "/trips",

		# ── Tour tab ──
		"tour_menu": menu,
		"tour_nav_cta_label": nav_cta_label,
		"tour_nav_cta_url": nav_cta_url,
		"tour_hero_tag": "✦ Discover the World, One Journey at a Time",
		"tour_hero_title": "Explore the World<br/><em>Beyond the Seas</em>",
		"tour_hero_intro": "From ancient cities to breathtaking landscapes — curated international tours designed for the curious traveller. Expert guides, handpicked hotels, and authentic local experiences.",
		"tour_hero_search_label": "Search Tours",
		"tour_hero_stats": [
			{"stat_value": "300+", "stat_label": "Tours", "sort_order": 1},
			{"stat_value": "40+", "stat_label": "Countries", "sort_order": 2},
			{"stat_value": "95%", "stat_label": "Happy Travellers", "sort_order": 3},
		],
		"tour_featured_tag": "Featured Journeys",
		"tour_featured_title": "Most Popular Tours",
		"tour_featured_subtitle": "Hand-picked itineraries loved by our travellers worldwide",
		"tour_featured_cta_label": "View All Tours →",
		"tour_featured_cta_url": "/tours",
		"tour_whyus_tag": "Why Choose Us",
		"tour_whyus_title": "The Rarecation Difference",
		"tour_whyus_subtitle": "Thoughtfully crafted tours with authentic experiences at every stop",
		"tour_benefits": tour_benefits,
		"tour_dest_tag": "Explore",
		"tour_dest_title": "Sought-After Destinations",
		"tour_dest_subtitle": "Discover the world's most captivating travel destinations",
		"tour_testi_tag": "Traveller Stories",
		"tour_testi_title": "What Our Guests Say",
		"tour_testi_subtitle": "Real experiences from real travellers",
		"tour_testimonials": tour_testimonials,
		"tour_cta_icon": "ti-mountain",
		"tour_cta_tag": "Your Adventure Awaits",
		"tour_cta_title": "Ready to Explore?",
		"tour_cta_body": "Your next adventure is just a few clicks away. Start discovering today.",
		"tour_cta_primary_label": "Browse Tours",
		"tour_cta_primary_url": "/tours",
		"tour_cta_secondary_label": "View All Trips",
		"tour_cta_secondary_url": "/trips",
	}
	data.pop("doctype", None)
	doc.update(data)
	doc.flags.ignore_mandatory = True
	doc.save(ignore_permissions=True)

def _create_email_templates():
	"""Template lalai untuk semua e-mel yang app hantar. Semua nama
	telegram dipanggil terus dalam email_service.py — kalau nama template
	berubah di sini, kemas kini pemetaan di _send_status_email() juga.

	Template ni cuma lalai — admin boleh (dan patut) edit/replace di Desk
	(Settings > Email Template) dengan HTML/branding sebenar Rarecruise.
	"""
	templates = [
		{
			"name":    "Set Your Password",
			"subject": "Set Your Password — Rarecruise",
			"use_html": 1,
			"response_html": _TPL_SET_PASSWORD,
		},
		{
			"name":    "Booking Pending",
			"subject": "Booking Pending — {{ booking_number }}",
			"use_html": 1,
			"response_html": _TPL_PENDING,
		},
		{
			"name":    "Booking Accepted",
			"subject": "Booking Confirmed — {{ booking_number }}",
			"use_html": 1,
			"response_html": _TPL_ACCEPTED,
		},
		{
			"name":    "Booking Processing",
			"subject": "Booking Update — {{ booking_number }}",
			"use_html": 1,
			"response_html": _TPL_PROCESSING,
		},
		{
			"name":    "Booking Confirmed",
			"subject": "Trip Confirmed — {{ booking_number }}",
			"use_html": 1,
			"response_html": _TPL_CONFIRMED,
		},
		{
			"name":    "Booking Completed",
			"subject": "Thank You for Travelling — {{ booking_number }}",
			"use_html": 1,
			"response_html": _TPL_COMPLETED,
		},
		{
			# Pembatalan self-service portal (Pending terus / permohonan
			# Approved admin) — dihantar oleh
			# api.portal_cancellation._send_cancellation_email.
			"name":    "Booking Cancelled",
			"subject": "Booking Cancelled — {{ booking_number }}",
			"use_html": 1,
			"response_html": _TPL_CANCELLED,
		},
		{
			"name":    "Payment Receipt",
			"subject": "Payment Receipt — {{ booking_number }}",
			"use_html": 1,
			"response_html": _TPL_RECEIPT,
		},
		{
			# Fasa A (G4) — scheduler send_payment_schedule_reminders (T-30/
			# T-7/T-1 sebelum due date baki). Site sedia ada di-seed oleh
			# patch v43_email_template_payment_reminder.
			"name":    "Final Payment Reminder",
			"subject": "Payment Due {{ due_date }} — {{ booking_number }}",
			"use_html": 1,
			"response_html": _TPL_PAYMENT_REMINDER,
		},
	]

	for tpl in templates:
		if frappe.db.exists("Email Template", tpl["name"]):
			continue
		doc = frappe.get_doc({
			"doctype":    "Email Template",
			"name":       tpl["name"],
			"subject":    tpl["subject"],
			"use_html":   tpl.get("use_html", 1),
			"response_html": tpl["response_html"],
		})
		doc.insert(ignore_permissions=True)


def _create_b2b_email_templates():
	"""Varian TRAVELLER (tanpa harga) bagi 5 emel status — untuk tempahan
	saluran B2B di mana pelanggan end-customer TIDAK boleh nampak sebarang
	maklumat harga/billing (bil adalah urusan partner). Dipanggil oleh
	_send_status_email() (email_service.py) melalui sufiks " (Traveller)".

	Context tersedia: booking_number, first_name, trip_name, group_name,
	agent_name (nama Travel B2B Partner), booking_url. TIADA total_fmt /
	amount_paid_fmt / payment_status — memang tidak dihantar.
	"""
	templates = [
		{
			"name":    "Booking Pending (Traveller)",
			"subject": "Your Trip Booking — {{ booking_number }}",
			"response_html": _TPL_B2B_PENDING,
		},
		{
			"name":    "Booking Accepted (Traveller)",
			"subject": "Booking Accepted — {{ booking_number }}",
			"response_html": _TPL_B2B_ACCEPTED,
		},
		{
			"name":    "Booking Processing (Traveller)",
			"subject": "Booking Update — {{ booking_number }}",
			"response_html": _TPL_B2B_PROCESSING,
		},
		{
			"name":    "Booking Confirmed (Traveller)",
			"subject": "Trip Confirmed — {{ booking_number }}",
			"response_html": _TPL_B2B_CONFIRMED,
		},
		{
			"name":    "Booking Completed (Traveller)",
			"subject": "Thank You for Travelling — {{ booking_number }}",
			"response_html": _TPL_B2B_COMPLETED,
		},
	]

	for tpl in templates:
		if frappe.db.exists("Email Template", tpl["name"]):
			continue
		doc = frappe.get_doc({
			"doctype":       "Email Template",
			"name":          tpl["name"],
			"subject":       tpl["subject"],
			"use_html":      1,
			"response_html": tpl["response_html"],
		})
		doc.insert(ignore_permissions=True)


# ══════════════════════════════════════════════
# 4b. TRAVEL SETTINGS — baris tab "Email Notifications"
# ══════════════════════════════════════════════

def _seed_email_notification_settings():
	"""Seed 8 baris lalai tab "Email Notifications" (Travel Settings >
	child table Travel Email Notification). Semua aktif, menunjuk template
	lalai yang dicipta oleh _create_email_templates() /
	_create_b2b_email_templates() — MESTI dipanggil SELEPAS kedua-duanya
	supaya Link sah semasa save.

	Idempotent & hormat keputusan admin: langkau jika senarai TAK kosong —
	bagi site sedia ada, admin mungkin dah padam/susun semula baris dan
	seed TAK boleh timpa itu. Nama baris dipadankan keys yang dibaca
	_email_notification_config() di email_service.py (KEEP IN SYNC).
	"""
	settings = frappe.get_doc("Travel Settings", "Travel Settings")
	if settings.email_notifications:
		return

	# Baris passport ikut keadaan SEMASA rekod Notification yang
	# mencetuskannya — admin mungkin dah disable sebelum ni, jangan paksa
	# hidup semula secara senyap.
	passport_enabled = frappe.db.get_value(
		"Notification", "Passport Submission", "enabled")

	rows = [
		("booking_status_pending", "Booking Status — Pending",
		 "Booking Pending", "Booking Pending (Traveller)",
		 "Dihantar semasa booking dicipta (Manual Transfer / Pay Later) dan bila pembayaran Stripe gagal atau checkout tamat masa."),
		("booking_status_accepted", "Booking Status — Accepted",
		 "Booking Accepted", "Booking Accepted (Traveller)",
		 "Dihantar bila bayaran pertama diterima (Pending → Accepted)."),
		("booking_status_processing", "Booking Status — Processing",
		 "Booking Processing", "Booking Processing (Traveller)",
		 "Dihantar bila admin tukar status Sales Order ke Processing."),
		("booking_status_confirmed", "Booking Status — Confirmed",
		 "Booking Confirmed", "Booking Confirmed (Traveller)",
		 "Dihantar bila admin tukar status Sales Order ke Confirmed."),
		("booking_status_completed", "Booking Status — Completed",
		 "Booking Completed", "Booking Completed (Traveller)",
		 "Dihantar oleh scheduler harian bila trip tamat (auto-complete)."),
		("payment_receipt", "Payment Receipt",
		 "Payment Receipt", None,
		 "Resit untuk setiap Payment Entry berkaitan booking — PDF resit dilampirkan."),
		("set_password", "Set Your Password",
		 "Set Your Password", None,
		 "Dihantar SEKALI kepada customer baharu selepas User portal dicipta. Dinyahaktif = link set-password tak sampai dan customer mungkin terkunci."),
		("passport_submission", "Passport Submission",
		 None, None,
		 "Notification standard (Traveller → New) yang minta customer hantar maklumat passport. Toggle ni menyelaraskan flag enabled rekod Notification 'Passport Submission'. Kandungan diedit di rekod Notification itu sendiri."),
	]
	for key, label, template, traveller_template, desc in rows:
		settings.append("email_notifications", {
			"notification_key":         key,
			"label":                    label,
			"enabled":                  1,
			"email_template":           template if (
											template and frappe.db.exists(
												"Email Template", template)) else None,
			"traveller_email_template": traveller_template if (
											traveller_template and frappe.db.exists(
												"Email Template", traveller_template)) else None,
			"description":              desc,
		})

	if passport_enabled is not None:
		settings.email_notifications[-1].enabled = int(bool(passport_enabled))

	settings.save(ignore_permissions=True)


# ══════════════════════════════════════════════
# 5. PRINT FORMAT — "Rarecation Receipt"
# ══════════════════════════════════════════════

def _create_print_format():
	"""Print Format untuk PDF resit — dipanggil oleh _receipt_pdf() di
	email_service.py dan get_document_pdf() di portal_payment.py.

	Cipta sebagai Custom Print Format (html-based) supaya admin boleh
	edit langsung di Desk (Print Format > Rarecation Receipt).
	"""
	from travel_booking.api.constants import PRINT_FORMAT_RECEIPT, PRINT_FORMAT_PROFORMA

	if not frappe.db.exists("Print Format", PRINT_FORMAT_RECEIPT):
		frappe.get_doc({
			"doctype":         "Print Format",
			"name":            PRINT_FORMAT_RECEIPT,
			"doc_type":        "Payment Entry",
			"print_format_type": "Jinja",
			"html": _PF_RECEIPT_HTML,
		}).insert(ignore_permissions=True)

	# Proforma (Sales Order) — download customer dari page Billing portal.
	if not frappe.db.exists("Print Format", PRINT_FORMAT_PROFORMA):
		frappe.get_doc({
			"doctype":         "Print Format",
			"name":            PRINT_FORMAT_PROFORMA,
			"doc_type":        "Sales Order",
			"print_format_type": "Jinja",
			"html": _PF_PROFORMA_HTML,
		}).insert(ignore_permissions=True)


# ══════════════════════════════════════════════
# TEMPLATE HTML CONSTANTS (lalai ringkas — ganti dengan branding sebenar)
# ══════════════════════════════════════════════

# Setiap template guna Jinja variable yang disediakan oleh
# _send_status_email() / _send_set_password_email() di email_service.py.
# Rujuk context dict di situ untuk senarai variable yang tersedia.

_TPL_SET_PASSWORD = """\
<div style="font-family: sans-serif; max-width: 480px; margin: 0 auto;">
  <h2 style="color: #B8860B;">Set Your Password</h2>
  <p>Hi {{ first_name }},</p>
  <p>Welcome to Rarecruise! Your portal account is ready. Please set your password to access your bookings and traveller details.</p>
  <p style="margin: 24px 0;">
    <a href="{{ set_password_url }}" style="display: inline-block; padding: 12px 32px; background: #B8860B; color: #fff; text-decoration: none; border-radius: 6px; font-weight: bold;">Set Your Password</a>
  </p>
  <p style="color: #666; font-size: 12px;">If you did not create a booking, please ignore this email.</p>
</div>
"""

_TPL_PENDING = """\
<div style="font-family: sans-serif; max-width: 480px; margin: 0 auto;">
  <h2 style="color: #B8860B;">Booking Pending — {{ booking_number }}</h2>
  <p>Hi {{ first_name }},</p>
  <p>We've received your booking for <strong>{{ trip_name }}{% if group_name %} · {{ group_name }}{% endif %}</strong>.</p>
  <p>Your booking is currently pending payment. You can complete your payment at any time through the portal.</p>
  <p><strong>Total:</strong> {{ total_fmt }}</p>
  <p style="margin: 24px 0;">
    <a href="{{ booking_url }}" style="display: inline-block; padding: 10px 28px; background: #B8860B; color: #fff; text-decoration: none; border-radius: 6px;">View Booking</a>
  </p>
</div>
"""

_TPL_ACCEPTED = """\
<div style="font-family: sans-serif; max-width: 480px; margin: 0 auto;">
  <h2 style="color: #B8860B;">Booking Confirmed — {{ booking_number }}</h2>
  <p>Hi {{ first_name }},</p>
  <p>Great news! We've received your payment for <strong>{{ trip_name }}{% if group_name %} · {{ group_name }}{% endif %}</strong>.</p>
  <p><strong>Amount Paid:</strong> {{ amount_paid_fmt }}<br><strong>Payment Status:</strong> {{ payment_status }}</p>
  <p style="margin: 24px 0;">
    <a href="{{ booking_url }}" style="display: inline-block; padding: 10px 28px; background: #B8860B; color: #fff; text-decoration: none; border-radius: 6px;">View Booking</a>
  </p>
</div>
"""

_TPL_PROCESSING = """\
<div style="font-family: sans-serif; max-width: 480px; margin: 0 auto;">
  <h2 style="color: #B8860B;">Booking Update — {{ booking_number }}</h2>
  <p>Hi {{ first_name }},</p>
  <p>Your booking for <strong>{{ trip_name }}{% if group_name %} · {{ group_name }}{% endif %}</strong> is now being processed. Our team is arranging your flights and cabin assignments.</p>
  <p style="margin: 24px 0;">
    <a href="{{ booking_url }}" style="display: inline-block; padding: 10px 28px; background: #B8860B; color: #fff; text-decoration: none; border-radius: 6px;">View Booking</a>
  </p>
</div>
"""

_TPL_CONFIRMED = """\
<div style="font-family: sans-serif; max-width: 480px; margin: 0 auto;">
  <h2 style="color: #B8860B;">Trip Confirmed — {{ booking_number }}</h2>
  <p>Hi {{ first_name }},</p>
  <p>Your trip <strong>{{ trip_name }}{% if group_name %} · {{ group_name }}{% endif %}</strong> has been fully confirmed! Flight and cabin details are finalized.</p>
  <p style="margin: 24px 0;">
    <a href="{{ booking_url }}" style="display: inline-block; padding: 10px 28px; background: #B8860B; color: #fff; text-decoration: none; border-radius: 6px;">View Booking</a>
  </p>
</div>
"""

_TPL_CANCELLED = """\
<div style="font-family: sans-serif; max-width: 480px; margin: 0 auto;">
  <h2 style="color: #B8860B;">Booking Cancelled — {{ booking_number }}</h2>
  <p>Hi {{ first_name }},</p>
  <p>Your booking for <strong>{{ trip_name }}{% if group_name %} · {{ group_name }}{% endif %}</strong> has been cancelled as requested.</p>
  <p><strong>Reason:</strong> {{ cancellation_reason }}</p>
  {% if payment_status == "Request Refund" %}
  <p>Our team will process your refund and contact you regarding the refund details. No further action is needed from you at this time.</p>
  {% endif %}
  <p>If this was a mistake or you have any questions, please contact our support team.</p>
</div>
"""

_TPL_COMPLETED = """\
<div style="font-family: sans-serif; max-width: 480px; margin: 0 auto;">
  <h2 style="color: #B8860B;">Thank You for Travelling — {{ booking_number }}</h2>
  <p>Hi {{ first_name }},</p>
  <p>We hope you enjoyed your trip <strong>{{ trip_name }}{% if group_name %} · {{ group_name }}{% endif %}</strong>!</p>
  <p>Thank you for choosing Rarecruise. We look forward to seeing you on your next adventure.</p>
</div>
"""

_TPL_RECEIPT = """\
<div style="font-family: sans-serif; max-width: 480px; margin: 0 auto;">
  <h2 style="color: #B8860B;">Payment Receipt</h2>
  <p>Hi {{ first_name }},</p>
  <p>We've received your payment of <strong>{{ amount_fmt }}</strong> for booking <strong>{{ booking_number }}</strong>.</p>
  {% if trip_title %}
  <div style="background:#F5F3EE;border-radius:8px;padding:14px 18px;margin:16px 0;">
    <div style="font-size:11px;color:#7D7A70;margin-bottom:6px;">Booking Details</div>
    <table style="width:100%;font-size:13px;border-collapse:collapse;">
      <tr><td style="padding:3px 0;color:#7D7A70;">Trip</td><td style="text-align:right;font-weight:600;">{{ trip_title }}</td></tr>
      {% if package_title %}<tr><td style="padding:3px 0;color:#7D7A70;">Package</td><td style="text-align:right;font-weight:600;">{{ package_title }}</td></tr>{% endif %}
      {% if group_date_name %}<tr><td style="padding:3px 0;color:#7D7A70;">Group Date</td><td style="text-align:right;font-weight:600;">{{ group_date_name }}</td></tr>{% endif %}
      {% if departure_fmt %}<tr><td style="padding:3px 0;color:#7D7A70;">Departure</td><td style="text-align:right;font-weight:600;">{{ departure_fmt }}{% if return_fmt %} &ndash; {{ return_fmt }}{% endif %}</td></tr>{% endif %}
      {% if total_fmt %}<tr><td style="padding:3px 0;color:#7D7A70;">Total</td><td style="text-align:right;font-weight:600;">{{ total_fmt }}</td></tr>{% endif %}
      {% if balance_fmt %}<tr><td style="padding:3px 0;color:#7D7A70;">Outstanding Balance</td><td style="text-align:right;font-weight:600;">{{ balance_fmt }}</td></tr>{% endif %}
    </table>
  </div>
  {% endif %}
  <p>A detailed PDF receipt is attached to this email for your records.</p>
</div>
"""

# ── FASA A (G4): peringatan bayaran baki (T-30/T-7/T-1) ──────────────
# Context: first_name, booking_number, trip_name, group_name, due_date,
# balance_amount, currency, days_left, portal_url, grand_total,
# advance_paid. Dihantar oleh scheduler
# booking_engine.send_payment_schedule_reminders() — penerima contact bil.

_TPL_PAYMENT_REMINDER = """\
<div style="font-family: sans-serif; max-width: 480px; margin: 0 auto;">
  <h2 style="color: #B8860B;">Payment Reminder — {{ booking_number }}</h2>
  <p>Hi {{ first_name }},</p>
  <p>This is a friendly reminder that the <strong>balance payment</strong> for your booking
    <strong>{{ booking_number }}</strong>{% if trip_name %} — <strong>{{ trip_name }}{% if group_name %} &middot; {{ group_name }}{% endif %}</strong>{% endif %}
    is due on <strong>{{ due_date }}</strong> ({{ days_left }} day{{ "s" if days_left != 1 else "" }} from now).</p>
  <div style="background:#F5F3EE;border-radius:8px;padding:14px 18px;margin:16px 0;">
    <div style="font-size:11px;color:#7D7A70;margin-bottom:6px;">Payment Summary</div>
    <table style="width:100%;font-size:13px;border-collapse:collapse;">
      <tr><td style="padding:3px 0;color:#7D7A70;">Outstanding Balance</td><td style="text-align:right;font-weight:600;">{{ currency }} {{ "%.2f"|format(balance_amount) }}</td></tr>
      <tr><td style="padding:3px 0;color:#7D7A70;">Due Date</td><td style="text-align:right;font-weight:600;">{{ due_date }}</td></tr>
    </table>
  </div>
  <p>To avoid automatic cancellation of your booking, please complete the payment before the due date.</p>
  <p style="margin: 24px 0;">
    <a href="{{ portal_url }}" style="display: inline-block; padding: 10px 28px; background: #B8860B; color: #fff; text-decoration: none; border-radius: 6px;">Pay Now</a>
  </p>
</div>
"""

# ── Varian TRAVELLER (B2B) — TIADA harga/billing ─────────────────────
# Context: booking_number, first_name, trip_name, group_name, agent_name,
# booking_url. Varian ini sentiasa menyebut "travel agent" supaya pelanggan
# end-customer tahu urusan bayaran bukan pada mereka.

_TPL_B2B_PENDING = """\
<div style="font-family: sans-serif; max-width: 480px; margin: 0 auto;">
  <h2 style="color: #B8860B;">Your Trip Booking — {{ booking_number }}</h2>
  <p>Hi {{ first_name }},</p>
  <p>Your booking for <strong>{{ trip_name }}{% if group_name %} · {{ group_name }}{% endif %}</strong>, arranged by your travel agent{% if agent_name %} <strong>{{ agent_name }}</strong>{% endif %}, has been received.</p>
  <p>We will keep you updated on your booking progress here. Payment arrangements are handled by your travel agent.</p>
  <p style="margin: 24px 0;">
    <a href="{{ booking_url }}" style="display: inline-block; padding: 10px 28px; background: #B8860B; color: #fff; text-decoration: none; border-radius: 6px;">View Booking</a>
  </p>
</div>
"""

_TPL_B2B_ACCEPTED = """\
<div style="font-family: sans-serif; max-width: 480px; margin: 0 auto;">
  <h2 style="color: #B8860B;">Booking Accepted — {{ booking_number }}</h2>
  <p>Hi {{ first_name }},</p>
  <p>Good news! Your booking for <strong>{{ trip_name }}{% if group_name %} · {{ group_name }}{% endif %}</strong> has been accepted.</p>
  <p>Payment arrangements are handled by your travel agent{% if agent_name %} ({{ agent_name }}){% endif %}. You can follow your booking progress anytime in the portal.</p>
  <p style="margin: 24px 0;">
    <a href="{{ booking_url }}" style="display: inline-block; padding: 10px 28px; background: #B8860B; color: #fff; text-decoration: none; border-radius: 6px;">View Booking</a>
  </p>
</div>
"""

_TPL_B2B_PROCESSING = """\
<div style="font-family: sans-serif; max-width: 480px; margin: 0 auto;">
  <h2 style="color: #B8860B;">Booking Update — {{ booking_number }}</h2>
  <p>Hi {{ first_name }},</p>
  <p>Your booking for <strong>{{ trip_name }}{% if group_name %} · {{ group_name }}{% endif %}</strong> is now being processed. Our team is arranging your flights and cabin assignments.</p>
  <p style="margin: 24px 0;">
    <a href="{{ booking_url }}" style="display: inline-block; padding: 10px 28px; background: #B8860B; color: #fff; text-decoration: none; border-radius: 6px;">View Booking</a>
  </p>
</div>
"""

_TPL_B2B_CONFIRMED = """\
<div style="font-family: sans-serif; max-width: 480px; margin: 0 auto;">
  <h2 style="color: #B8860B;">Trip Confirmed — {{ booking_number }}</h2>
  <p>Hi {{ first_name }},</p>
  <p>Your trip <strong>{{ trip_name }}{% if group_name %} · {{ group_name }}{% endif %}</strong> has been fully confirmed! Flight and cabin details are finalized.</p>
  <p style="margin: 24px 0;">
    <a href="{{ booking_url }}" style="display: inline-block; padding: 10px 28px; background: #B8860B; color: #fff; text-decoration: none; border-radius: 6px;">View Booking</a>
  </p>
</div>
"""

_TPL_B2B_COMPLETED = """\
<div style="font-family: sans-serif; max-width: 480px; margin: 0 auto;">
  <h2 style="color: #B8860B;">Thank You for Travelling — {{ booking_number }}</h2>
  <p>Hi {{ first_name }},</p>
  <p>We hope you enjoyed your trip <strong>{{ trip_name }}{% if group_name %} · {{ group_name }}{% endif %}</strong>!</p>
  <p>Thank you for choosing Rarecruise{% if agent_name %} and {{ agent_name }}{% endif %}. We look forward to seeing you on your next adventure.</p>
</div>
"""

_PF_RECEIPT_HTML = """\
<div style="font-family: sans-serif; max-width: 600px; margin: 0 auto;">
  <h2 style="color: #B8860B; text-align: center;">Rarecruise — Payment Receipt</h2>
  <hr>
  <p><strong>Receipt No:</strong> {{ doc.name }}</p>
  <p><strong>Date:</strong> {{ frappe.format_date(doc.posting_date) }}</p>
  <p><strong>Customer:</strong> {{ doc.party }}</p>
  <hr>
  <h3>Payment Details</h3>
  <p><strong>Amount:</strong> {{ frappe.format_value(doc.paid_amount, currency=doc.paid_to_account_currency) }}</p>
  <p><strong>Mode of Payment:</strong> {{ doc.mode_of_payment or 'N/A' }}</p>
  <p><strong>Reference No:</strong> {{ doc.reference_no or 'N/A' }}</p>
  <hr>
  <p style="color: #999; font-size: 12px; text-align: center;">This is a computer-generated receipt.</p>
</div>
"""

_PF_PROFORMA_HTML = """\
<div style="font-family: sans-serif; max-width: 720px; margin: 0 auto; padding: 18px; color: #1E1C18;">
  <div style="text-align:center;border-bottom:3px solid #C9A84C;padding-bottom:12px;margin-bottom:10px;">
    <div style="font-family:'DM Serif Display',serif;font-size:26px;color:#C9A84C;">{{ doc.company or 'Rarecation' }}</div>
    <div style="font-size:18px;font-weight:bold;letter-spacing:2px;margin-top:6px;">PROFORMA INVOICE</div>
    <div style="font-size:11px;color:#991B1B;font-weight:bold;margin-top:4px;">THIS IS NOT A TAX INVOICE</div>
  </div>

  <table style="width:100%;font-size:12.5px;margin:14px 0;border-collapse:collapse;">
    <tr>
      <td style="vertical-align:top;width:52%;padding:0 12px 0 0;">
        <strong>Bill To:</strong><br/>
        {{ doc.customer_name or doc.customer }}
        {% if doc.address_display %}<div style="font-size:11.5px;color:#57534E;margin-top:3px;">{{ doc.address_display }}</div>{% endif %}
      </td>
      <td style="vertical-align:top;width:48%;padding:0;">
        <strong>Proforma No:</strong> {{ doc.proforma_no or doc.name }}<br/>
        <strong>Sales Order:</strong> {{ doc.name }}<br/>
        <strong>Date:</strong> {{ frappe.format_date(doc.proforma_date or doc.transaction_date) }}<br/>
        {% set _bk = frappe.db.get_value("Booking Sales Order", {"sales_order": doc.name, "parenttype": "Booking"}, "parent") %}
        {% if _bk %}
        {% set _bk_info = frappe.db.get_value("Booking", _bk, ["booking_number", "departure_date", "return_date", "terms_reference"], as_dict=True) %}
        {% if _bk_info and _bk_info.booking_number %}<strong>Booking Ref:</strong> {{ _bk_info.booking_number }}<br/>{% endif %}
        {% if _bk_info and _bk_info.departure_date %}<strong>Travel Date:</strong> {{ frappe.format_date(_bk_info.departure_date) }}{% if _bk_info.return_date %} &ndash; {{ frappe.format_date(_bk_info.return_date) }}{% endif %}<br/>{% endif %}
        {% endif %}
        <strong>Currency:</strong> {{ doc.currency }}
      </td>
    </tr>
  </table>

  <table style="width:100%;border-collapse:collapse;font-size:12px;">
    <thead>
      <tr style="background:#C9A84C;color:#fff;">
        <th style="padding:8px;text-align:left;">Description</th>
        {% if not doc.hide_item_qty %}<th style="padding:8px;text-align:center;">Qty</th>{% endif %}
        {% if not doc.hide_item_qty %}<th style="padding:8px;text-align:right;">Rate</th>{% endif %}
        <th style="padding:8px;text-align:right;">Amount</th>
      </tr>
    </thead>
    <tbody>
      {% for item in doc.items %}
      <tr style="border-bottom:1px solid #E8E5DF;">
        <td style="padding:8px;">
          <strong>{{ item.item_name }}</strong>
          {% if item.description and (item.description | striptags) != item.item_name %}
          <div style="font-size:11px;color:#6E6A5F;margin-top:2px;">{{ item.description }}</div>
          {% endif %}
        </td>
        {% if not doc.hide_item_qty %}<td style="padding:8px;text-align:center;">{{ item.qty|int }}</td>{% endif %}
        {% if not doc.hide_item_qty %}<td style="padding:8px;text-align:right;">{{ frappe.format_value(item.rate, currency=doc.currency) }}</td>{% endif %}
        <td style="padding:8px;text-align:right;">{{ frappe.format_value(item.amount, currency=doc.currency) }}</td>
      </tr>
      {% endfor %}
    </tbody>
  </table>

  <table style="width:100%;font-size:12.5px;margin-top:12px;border-collapse:collapse;">
    <tr>
      <td style="text-align:right;padding:4px 0;width:70%;"><strong>Grand Total:</strong></td>
      <td style="text-align:right;padding:4px 0;"><strong>{{ frappe.format_value(doc.grand_total, currency=doc.currency) }}</strong></td>
    </tr>
    {% if doc.advance_paid %}
    <tr>
      <td style="text-align:right;padding:4px 0;"><strong>Amount Paid:</strong></td>
      <td style="text-align:right;padding:4px 0;">{{ frappe.format_value(doc.advance_paid, currency=doc.currency) }}</td>
    </tr>
    <tr>
      <td style="text-align:right;padding:4px 0;"><strong>Balance Due:</strong></td>
      <td style="text-align:right;padding:4px 0;">{{ frappe.format_value(doc.grand_total - doc.advance_paid, currency=doc.currency) }}</td>
    </tr>
    {% endif %}
  </table>

  {% if doc.payment_schedule %}
  <div style="margin-top:16px;padding:10px 12px;background:#F7F5F0;border:1px solid #E8E5DF;border-radius:6px;">
    <div style="font-size:11px;font-weight:bold;text-transform:uppercase;letter-spacing:0.8px;color:#4A4740;margin-bottom:6px;">Payment Schedule</div>
    <table style="width:100%;font-size:11.5px;border-collapse:collapse;">
      <thead>
        <tr style="border-bottom:1px solid #DDD8CE;color:#6E6A5F;">
          <th style="padding:4px 0;text-align:left;">Term</th>
          <th style="padding:4px 0;text-align:left;">Due Date</th>
          <th style="padding:4px 0;text-align:right;">Amount</th>
        </tr>
      </thead>
      <tbody>
        {% for ps in doc.payment_schedule %}
        <tr>
          <td style="padding:4px 0;">{{ ps.description or ps.payment_term or 'Installment' }}</td>
          <td style="padding:4px 0;">{{ frappe.format_date(ps.due_date) }}</td>
          <td style="padding:4px 0;text-align:right;font-weight:600;">{{ frappe.format_value(ps.payment_amount, currency=doc.currency) }}</td>
        </tr>
        {% endfor %}
      </tbody>
    </table>
  </div>
  {% endif %}

  <p style="font-size:11px;color:#7D7A70;margin-top:14px;line-height:1.6;">
    This proforma invoice is issued for booking and advance payment reference purposes only.
    A formal tax invoice will be issued upon full payment confirmation.
    Prices are quoted in {{ doc.currency }} and are valid for this booking only.
  </p>

  {% set _terms_html = doc.terms %}
  {% if not _terms_html and _bk and _bk_info and _bk_info.terms_reference %}
    {% set _terms_html = frappe.db.get_value("Terms and Conditions", _bk_info.terms_reference, "terms") %}
  {% endif %}
  {% if _terms_html %}
  <div style="margin-top:18px;padding-top:12px;border-top:1px solid #E8E5DF;page-break-inside:avoid;">
    <div style="font-size:11px;font-weight:bold;text-transform:uppercase;letter-spacing:0.8px;color:#4A4740;margin-bottom:6px;">
      Terms &amp; Conditions{% if doc.tc_name %} &mdash; {{ doc.tc_name }}{% endif %}
    </div>
    <div style="font-size:10.5px;color:#57534E;line-height:1.55;">
      {{ _terms_html }}
    </div>
  </div>
  {% endif %}
</div>
"""


# ══════════════════════════════════════════════
# N. TRAVEL SETTINGS — seed role on-behalf (wizard booking desk)
# ══════════════════════════════════════════════

def _ensure_on_behalf_roles():
	"""Seed Travel Settings.on_behalf_roles dengan role staf desk
	(MANAGE_TRIP_ROLES → channel "Staff", akses Full / All Bookings) bagi
	role yang BELUM berada dalam senarai.

	Wrapper booking desk (travel_booking.api.desk_booking.create_desk_booking)
	beringin confirm_booking melalui on_behalf=True — gate OTP dalam
	booking_engine._confirm_booking_impl hanya dilangkau bila
	resolve_booking_actor() jumpa role session user dalam senarai ni
	(default seed sedia ada hanya Affiliate/Sales User). Tanpa seed, staf
	desk (Tour Manager dsb.) gagal dengan mesej "email verification session
	expired" walaupun sudah login desk.

	Idempotent & hormati konfigurasi admin — role yang sudah berada dalam
	senarai (pada mana-mana channel) TIDAK disentuh/didupkan. Site lama:
	panggil melalui maintenance.ensure_default_records() selepas deploy.
	"""
	from travel_booking.api.manage_trip_booking import MANAGE_TRIP_ROLES

	settings = frappe.get_doc("Travel Settings")
	existing = {row.role for row in (settings.get("on_behalf_roles") or [])}
	created = []
	for role in MANAGE_TRIP_ROLES:
		if role in existing:
			continue
		if not frappe.db.exists("Role", role):
			# Role belum wujud pada site ni (cth site tanpa ERPNext penuh)
			# — jangan buat baris rosak.
			continue
		settings.append("on_behalf_roles", {
			"role": role,
			"booking_channel": "Staff",
			"access_level": "Full",
			"access_scope": "All Bookings",
		})
		created.append(role)
		if created:
			settings.save(ignore_permissions=True)
		return created


def _ensure_manual_payment_methods():
	"""Seed Mode of Payment standard ERPNext (Bank Transfer, Cash, Card Terminal,
	Other) dan baris lalai Travel Settings.manual_payment_methods sekiranya
	jadual masih kosong. Idempoten — tidak menimpa konfigurasi admin sedia ada."""
	modes_to_seed = [
		("Bank Transfer", "Bank"),
		("Cash", "Cash"),
		("Card Terminal", "Bank"),
		("Other", "General"),
	]
	for mop_name, mop_type in modes_to_seed:
		if not frappe.db.exists("Mode of Payment", mop_name):
			frappe.get_doc({
				"doctype": "Mode of Payment",
				"mode_of_payment": mop_name,
				"type": mop_type,
				"enabled": 1,
			}).insert(ignore_permissions=True)

	if not frappe.db.exists("DocType", "Travel Manual Payment Method"):
		return []

	settings = frappe.get_doc("Travel Settings")
	if settings.get("manual_payment_methods"):
		return []

	defaults = [
		{
			"mode_of_payment": "Bank Transfer",
			"display_label": "Bank Transfer / DuitNow",
			"enabled": 1,
			"show_bank_details": 1,
			"require_receipt": 1,
			"cashback_eligible": 1,
			"reference_placeholder": "e.g. FPX1234567 / DuitNow Ref",
		},
		{
			"mode_of_payment": "Cash",
			"display_label": "Cash",
			"enabled": 1,
			"show_bank_details": 0,
			"require_receipt": 1,
			"cashback_eligible": 0,
			"reference_placeholder": "e.g. Official Receipt No. / Cash Voucher",
		},
		{
			"mode_of_payment": "Card Terminal",
			"display_label": "Card Terminal (EDC)",
			"enabled": 1,
			"show_bank_details": 0,
			"require_receipt": 1,
			"cashback_eligible": 0,
			"reference_placeholder": "e.g. Terminal Approval / Trace No.",
		},
		{
			"mode_of_payment": "Other",
			"display_label": "Other Manual Method",
			"enabled": 1,
			"show_bank_details": 0,
			"require_receipt": 1,
			"cashback_eligible": 0,
			"reference_placeholder": "e.g. Cheque / Reference No.",
		},
	]
	for row in defaults:
		settings.append("manual_payment_methods", row)
	settings.save(ignore_permissions=True)
	return [r["mode_of_payment"] for r in defaults]

