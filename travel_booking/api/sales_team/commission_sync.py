# Copyright (c) 2026, WargaPrihatin and Contributors
# See license.txt

"""Ledger komisen Sales Person (modul Sales Team) — kekal selari dengan
status Sales Order / Sales Invoice / Booking. Dipasang pada hooks.py
sebagai doc_events. Tiada GL dan tiada payout di sini (payout = enjin
sales_payout.py; tutup bulan = period_close.py).

Kitar hayat (Sales Commission.status):
  Provisional  SO submitted membawa sales_team; order belum dibayar penuh.
               Amaun & anggaran mata wang HQ dikira semula pada setiap
               perubahan SO (kadar FX semasa).
  Approved     SEMUA Sales Invoice bagi SO mencapai ambang (Sales Team
               Settings.approve_commission_on_si_status) DAN invois
               meliputi jumlah penuh order. `period` ditetapkan = bulan
               kelulusan; snapshot FX (kadar semasa) disimpan — tutup bulan
               menetapkannya semula kepada kadar tarikh akhir bulan.
  In Payout / Paid  dikawal Commission Payout (sales_payout.py). Modul ini tidak
               pernah menetapkannya; hanya menghormatinya (clawback).
  Denied       SO/SI dibatalkan atau dikembalikan, atribusi sales person
               dibuang daripada SO, atau Booking dibatalkan / ditinggalkan —
               TERMASUK pembatalan selepas bayaran, yang di app ini TIDAK
               melalui on_cancel SO/SI (SO berbayar dikekalkan; refund
               manual) — lihat on_booking_update.

Model multi-syarikat (keputusan pemilik): amaun komisen dikira dalam mata
wang Sales Order (tiada FX pada jumlah payout ahli). Syarikat pada baris =
syarikat hasil (menanggung beban); paying_company = syarikat berdaftar
sales person (keluarkan tunai). Penukaran ke mata wang HQ hanya untuk
penilaian tier dan pemantauan.

Pecahan amanah: setiap handler dibalut savepoint + log ralat — kegagalan
sinkronisasi komisen TIDAK boleh menghalang simpanan SO atau pembayaran.
"""

import frappe
from frappe.utils import flt, nowdate, random_string

from travel_booking.api.sales_team import commission_writeback
from travel_booking.api.sales_team.lookup import (
	base_rate_for,
	get_rate_to_hq,
	get_settings,
	resolve_paying_company,
	resolve_sales_group,
)

# Ditetapkan, bukan boleh diatur: jualan yang dibatalkan tidak pernah
# dikira sebagai komisen yang dijana.
SO_ALWAYS_DENIED = {"Cancelled", "Closed"}
SI_ALWAYS_DENIED = {"Cancelled", "Return", "Credit Note Issued"}
SI_STATUS_ORDER = [
	"Draft",
	"Submitted",
	"Unpaid",
	"Partly Paid",
	"Overdue",
	"Unpaid and Discounted",
	"Overdue and Discounted",
	"Paid",
]

TYPE_BASE = "Base"
TYPE_TIER_BONUS = "Tier Bonus"
TYPE_HOS_BONUS = "Head of Sales Bonus"
TYPE_ADJUSTMENT = "Adjustment"
TYPE_CLAWBACK = "Clawback"

STATUS_PROVISIONAL = "Provisional"
STATUS_APPROVED = "Approved"
STATUS_IN_PAYOUT = "In Payout"
STATUS_PAID = "Paid"
STATUS_DENIED = "Denied"

ACTIVE_STATUSES = (STATUS_PROVISIONAL, STATUS_APPROVED)
SETTLED_STATUSES = (STATUS_IN_PAYOUT, STATUS_PAID)
LIVE_STATUSES = ACTIVE_STATUSES + SETTLED_STATUSES

# Booking yang tidak lagi menjadi jualan — booking Berbayar yang dibatalkan
# mengekalkan SO/SI (refund manual), jadi ini satu-satunya isyarat untuk
# menolak komisennya.
BOOKING_VOID_STATUSES = {"Cancelled", "Canceled", "Abandoned"}

# Sales Order dengan tujuan ini pada registri Booking.sales_orders tidak
# menjana komisen melainkan Sales Team Settings.commission_on_addons.
ADDON_PURPOSES = {"Addon"}


# ══════════════════════════════════════════════════
# KITAR HIDUP — pintu masuk hook
# ══════════════════════════════════════════════════

def _guarded(label: str, fn, *args) -> None:
	"""Jalankan fn dalam savepoint tersendiri. Sebarang ralat di-rollback ke
	savepoint dan DIILOG ke Error Log — tidak dibenarkan naik ke transaksi
	utama: sinkronisasi komisen ialah proses sampingan kepada simpanan SO
	atau pembayaran, yang mesti sentiasa berjaya.

	Sengaja TIDAK guna context manager frappe.database.savepoint(): ia
	menelan pengecualian selepas rollback tanpa memberikannya semula,
	jadi log di bawah tidak akan pernah berjalan dan kegagalan
	sinkronisasi hilang secara senyap.
	"""
	marker = "stsync" + random_string(10).lower()
	frappe.db.savepoint(marker)
	try:
		fn(*args)
	except Exception as sync_error:
		try:
			frappe.db.rollback(save_point=marker)
		except Exception:
			# Transaksi telah dimatikan pelayan (cth. deadlock) — savepoint
			# hilang. Ralat asal perlu naik: transaksi utama tidak boleh
			# dianggap berjaya atas keadaan yang tidak konsisten.
			raise sync_error from None
		frappe.log_error(title=f"Sales Team sync: {label}", message=frappe.get_traceback())
	else:
		frappe.db.release_savepoint(marker)


def sync_from_sales_order(doc, method=None) -> None:
	"""Hook Sales Order on_update / on_update_after_submit / on_cancel."""
	_guarded(f"Sales Order {doc.name}", _sync_order, doc)


def sync_from_sales_invoice(doc, method=None) -> None:
	"""Hook Sales Invoice on_update / on_cancel — status SI mengawal
	kelulusan komisen bagi setiap SO yang dirujuk itemnya."""
	so_names = list(
		dict.fromkeys(
			d.get("sales_order") for d in (doc.get("items") or []) if d.get("sales_order")
		)
	)
	for so_name in so_names:
		_guarded(f"Sales Invoice {doc.name} → {so_name}", _sync_order_status, so_name)


def sync_from_payment_entry(doc, method=None) -> None:
	"""Hook Payment Entry on_submit / on_cancel — ERPNext mengubah status SI
	secara dalaman (status_updater), yang tidak sentiasa mencetuskan
	on_update SI; semak semula setiap SI yang dirujuk."""
	for ref in doc.get("references") or []:
		if ref.get("reference_doctype") != "Sales Invoice":
			continue
		if not frappe.db.exists("Sales Invoice", ref.reference_name):
			continue
		sync_from_sales_invoice(frappe.get_doc("Sales Invoice", ref.reference_name))


def on_booking_update(doc, method=None) -> None:
	"""Hook Booking on_update — (a) booking dibatalkan / ditinggalkan →
	semua komisen aktifnya ditolak (atau clawback jika sudah masuk payout);
	(b) selain itu, isi semula medan `booking` pada baris komisen yang masih
	kosong (SO utama di-submit SEBELUM didaftar pada registri Booking, jadi
	baris yang tercipta saat submit belum kenal bookingnya)."""
	_guarded(f"Booking {doc.name}", _sync_booking_links, doc)


def _sync_booking_links(booking) -> None:
	booking_name = booking.name
	if (booking.get("status") or "") in BOOKING_VOID_STATUSES:
		_deny_for_void_booking(booking_name)
		return
	so_names = _booking_orders(booking_name)
	if not so_names:
		return
	# Baris sahaja yang masih tanpa booking — set_value ikut nama (filter
	# dict akan membersihkan cache DOKUMEN SEMUA Sales Commission pada
	# setiap simpanan Booking).
	for name in frappe.get_all(
		"Sales Commission",
		filters={"sales_order": ("in", so_names), "booking": ("is", "not set")},
		pluck="name",
	):
		frappe.db.set_value(
			"Sales Commission", name, "booking", booking_name, update_modified=False
		)
	# [v82] snapshot komisen Booking — SO utama biasanya di-submit SEBELUM
	# booking didaftar, jadi penulisan pertama snapshot berlaku di sini.
	commission_writeback.writeback_booking_totals(booking_name)


def _booking_orders(booking_name: str) -> list[str]:
	"""Semua Sales Order yang berdaftar pada booking (registri
	Booking.sales_orders) — rujukan yang sah tanpa bergantung pada medan
	`booking` baris komisen."""
	return frappe.get_all(
		"Booking Sales Order",
		filters={"parent": booking_name, "parenttype": "Booking"},
		pluck="sales_order",
	)


# ══════════════════════════════════════════════════
# SINKRONISASI SATU SALES ORDER
# ══════════════════════════════════════════════════

def _sync_order(so) -> None:
	"""Cipta / kemas kini baris Base bagi setiap sales person pada SO,
	tolak baris yatim, kemudian selesaikan status order."""
	so_name = so.name

	if so.docstatus == 2:
		_deny_rows_for_order(so_name, keep=set(), note="Sales Order dibatalkan.")
		# [v82] tulis balik: komisen direkodkan pada SO/SI/Booking → 0, dan
		# sibling group kehilangan jualan ini daripada prestasi semasa.
		commission_writeback.writeback_order_commission(so_name)
		commission_writeback.writeback_siblings_for_order(so_name)
		return
	if so.docstatus != 1:
		# Draf belum pernah di-submit: tiada baris boleh wujud (enjin hanya
		# mencipta baris pada docstatus 1).
		return

	if _is_addon_order(so_name) and not get_settings()["commission_on_addons"]:
		_deny_rows_for_order(
			so_name, keep=set(), note="Sales Order addon — komisen addon dimatikan."
		)
		# [v82] tulis balik penolakan + kaskad sibling (jualan keluar daripada
		# prestasi group semasa).
		commission_writeback.writeback_order_commission(so_name)
		commission_writeback.writeback_siblings_for_order(so_name)
		return

	present: set[str] = set()
	for row in so.get("sales_team") or []:
		sales_person = row.get("sales_person")
		if not sales_person or not _is_active_member(sales_person):
			continue
		present.add(sales_person)
		_upsert_base_row(so, row)

	_deny_rows_for_order(
		so_name, keep=present, note="Sales Person dibuang daripada Sales Order."
	)
	_sync_order_status(so_name)
	# [v82] tulis balik amaun terkini ke SO.sales_team / SI / Booking, kemudian
	# kaskad sibling — jualan order ini menambah prestasi group semasa, jadi
	# kadar tier sibling (group/bulan sama) boleh berlangsung.
	commission_writeback.writeback_order_commission(so_name)
	commission_writeback.writeback_siblings_for_order(so_name)


def _is_addon_order(so_name: str) -> bool:
	purposes = frappe.get_all(
		"Booking Sales Order",
		filters={"sales_order": so_name, "parenttype": "Booking"},
		pluck="purpose",
	)
	return any(p in ADDON_PURPOSES for p in purposes)


def _is_active_member(sales_person: str) -> bool:
	row = frappe.db.get_value(
		"Sales Person", sales_person, ["enabled", "is_group"], as_dict=True
	)
	return bool(row and row.enabled and not row.is_group)


def _allocated_base(so, row) -> tuple[float, float]:
	"""(asas komisen dalam mata wang order, peratus peruntukan).

	amount_eligible_for_commission ialah Σ base_net_amount item yang
	"Grant Commission" — dalam MATA WANG SYARIKAT (base). Tukar ke mata wang
	order melalui conversion_rate supaya jumlah payout ahli ikut mata wang SO
	(mata wang syarikat = mata wang SO, rate 1, dalam model multi-company app
	ini — tetapi dikekalkan umum).
	"""
	base_company_currency = flt(so.get("amount_eligible_for_commission"))
	conversion_rate = flt(so.get("conversion_rate")) or 1.0
	base_order_currency = base_company_currency / conversion_rate if conversion_rate else 0.0
	percentage = flt(row.get("allocated_percentage"))
	return flt(base_order_currency * percentage / 100.0, 2), percentage


def _booking_for_order(so_name: str) -> str | None:
	"""Booking pemilik SO — registri Booking.sales_orders (corak yang sama
	dengan modul Affiliate)."""
	return frappe.db.get_value(
		"Booking Sales Order",
		{"sales_order": so_name, "parenttype": "Booking"},
		"parent",
	)


def _upsert_base_row(so, row) -> str | None:
	sales_person = row.get("sales_person")
	sales_amount, percentage = _allocated_base(so, row)
	group = resolve_sales_group(sales_person)
	rate = base_rate_for(group)
	amount = flt(sales_amount * rate / 100.0, 2)

	existing = frappe.db.get_value(
		"Sales Commission",
		{
			"sales_order": so.name,
			"sales_person": sales_person,
			"commission_type": TYPE_BASE,
			"is_reversal": 0,
			"status": ("!=", STATUS_DENIED),
		},
		["name", "status", "booking"],
		as_dict=True,
	)
	stacked = so.get("sales_partner") or None

	if existing:
		if existing.status in SETTLED_STATUSES:
			# Sudah dikunci payout — amaun tidak diubah; clawback mengurus.
			return existing.name
		frappe.db.set_value(
			"Sales Commission",
			existing.name,
			{
				"sales_amount": sales_amount,
				"rate_percent": rate,
				"commission_amount": amount,
				"currency": so.get("currency"),
				"company": so.get("company"),
				"stacked_affiliate": stacked,
			},
		)
		if not existing.booking:
			frappe.db.set_value(
				"Sales Commission", existing.name, "booking",
				_booking_for_order(so.name), update_modified=False,
			)
		_refresh_hq(existing.name, live=(existing.status == STATUS_PROVISIONAL))
		return existing.name

	company, payout_currency = resolve_paying_company(sales_person)
	doc = frappe.get_doc(
		{
			"doctype": "Sales Commission",
			"sales_person": sales_person,
			# Snapshot group SEMASA penciptaan — bertukar group kemudian tidak
			# menulis semula sejarah.
			"sales_group": group,
			"commission_type": TYPE_BASE,
			"status": STATUS_PROVISIONAL,
			"sales_order": so.name,
			"booking": _booking_for_order(so.name),
			"company": so.get("company"),
			"currency": so.get("currency"),
			"paying_company": company,
			"payout_currency": payout_currency,
			"stacked_affiliate": stacked,
			"sales_amount": sales_amount,
			"rate_percent": rate,
			"commission_amount": amount,
			"notes": _note(None, f"Dicipta daripada Sales Order (peruntukan {percentage:g}%)."),
		}
	).insert(ignore_permissions=True)
	_refresh_hq(doc.name, live=True)
	return doc.name


def _deny_rows_for_order(so_name: str, keep: set[str], note: str) -> None:
	"""Tolak baris Base aktif SO yang sales personnya tidak lagi dalam
	`keep` (kosong = semua → SO dibatalkan)."""
	rows = frappe.get_all(
		"Sales Commission",
		filters={
			"sales_order": so_name,
			"commission_type": TYPE_BASE,
			"is_reversal": 0,
			"status": ("in", list(LIVE_STATUSES)),
		},
		fields=["name", "status", "sales_person", "notes", "currency",
			"sales_amount", "commission_amount", "period"],
	)
	for row in rows:
		if row.sales_person in keep:
			continue
		_apply_status(row, STATUS_DENIED, note)


def _deny_for_void_booking(booking_name: str) -> None:
	"""Tolak semua komisen aktif booking — dipilih melalui MEDAN booking ATAU
	registri Booking.sales_orders (SO utama di-submit sebelum didaftarkan,
	jadi medan `booking` boleh sahaja masih kosong)."""
	so_names = _booking_orders(booking_name)
	or_filters = [["booking", "=", booking_name]]
	if so_names:
		or_filters.append(["sales_order", "in", so_names])
	rows = frappe.get_all(
		"Sales Commission",
		filters={"is_reversal": 0, "status": ("in", list(LIVE_STATUSES))},
		or_filters=or_filters,
		fields=["name", "status", "notes", "currency", "sales_amount",
			"commission_amount", "period", "sales_order", "sales_group", "creation"],
	)
	for row in rows:
		_apply_status(
			row, STATUS_DENIED, "Booking dibatalkan / ditinggalkan (refund manual)."
		)
	# [v82] komisen direkodkan pada dokumen turut disifar — semua SO terjejas
	# (registri + baris bermedan booking), snapshot booking, dan sibling group
	# (jualan keluar daripada prestasi semasa).
	affected = {r.sales_order for r in rows if r.sales_order} | set(so_names)
	for so_name in affected:
		commission_writeback.writeback_order_commission(so_name)
	commission_writeback.writeback_booking_totals(booking_name)
	commission_writeback.writeback_siblings(
		commission_writeback._pairs_for_orders(list(affected)), exclude_sos=affected
	)


# ══════════════════════════════════════════════════
# STATUS ORDER — daripada Sales Invoice
# ══════════════════════════════════════════════════

def _order_invoices(so_name: str) -> list[dict]:
	"""Sales Invoice SUBMITTED yang itemnya merujuk SO ini (pembayaran
	ansuran = beberapa invois). Invois yang dibatalkan diabaikan — invois
	yang di-amend kekal sebagai dokumen cancel lama, dan bukan lagi bukti
	bahawa order itu batal."""
	names = frappe.get_all(
		"Sales Invoice Item",
		filters={"sales_order": so_name, "docstatus": 1},
		pluck="parent",
		distinct=True,
		order_by=None,
	)
	if not names:
		return []
	return frappe.get_all(
		"Sales Invoice",
		filters={"name": ("in", names)},
		fields=["name", "status", "grand_total", "currency", "is_return"],
	)


def _reached(status: str, threshold: str) -> bool:
	if status not in SI_STATUS_ORDER or threshold not in SI_STATUS_ORDER:
		return False
	return SI_STATUS_ORDER.index(status) >= SI_STATUS_ORDER.index(threshold)


def _invoices_cover_order(so_name: str, invoices: list[dict]) -> bool:
	"""Invois yang ada menambah sekurang-kurangnya jumlah penuh SO — tiada
	invois lagi yang dijangka (cth. baki belum dibil)."""
	order_total = flt(frappe.db.get_value("Sales Order", so_name, "grand_total"))
	invoiced = sum(flt(i.grand_total) for i in invoices if not i.is_return)
	return flt(invoiced, 2) >= flt(order_total, 2)


def resolve_order_status(so_name: str, invoices: list[dict] | None = None) -> str:
	"""Status komisen bagi satu SO daripada status SO + semua invoisnya.

	Denied jika SO cancel/closed, atau mana-mana invois return / credit note.
	Approved hanya bila SEMUA invois mencapai ambang DAN invois meliputi
	order penuh (deposit yang dibayar sahaja tidak mencukupi). Selain itu
	Provisional.
	"""
	so_status = frappe.db.get_value("Sales Order", so_name, "status")
	if so_status in SO_ALWAYS_DENIED:
		return STATUS_DENIED

	invoices = _order_invoices(so_name) if invoices is None else invoices
	if not invoices:
		return STATUS_PROVISIONAL
	if any(i.status in SI_ALWAYS_DENIED or i.is_return for i in invoices):
		return STATUS_DENIED

	threshold = get_settings()["approve_commission_on_si_status"] or "Paid"
	if all(_reached(i.status, threshold) for i in invoices) and _invoices_cover_order(
		so_name, invoices
	):
		return STATUS_APPROVED
	return STATUS_PROVISIONAL


def _sync_order_status(so_name: str) -> None:
	"""Segarkan baris invois + status semua baris Base aktif bagi satu SO."""
	rows = frappe.get_all(
		"Sales Commission",
		filters={
			"sales_order": so_name,
			"commission_type": TYPE_BASE,
			"is_reversal": 0,
			"status": ("in", list(LIVE_STATUSES)),
		},
		fields=["name", "status", "notes", "currency", "sales_amount",
			"commission_amount", "period", "released_early"],
	)
	if not rows:
		return

	new_status = resolve_order_status(so_name)
	invoices = [] if new_status == STATUS_DENIED else _order_invoices(so_name)
	status_changed = False
	for row in rows:
		_sync_invoice_rows(row["name"], invoices)
		if row["status"] == new_status:
			continue
		# Baris yang sudah masuk payout / dibayar hanya bergerak ke Denied
		# (→ clawback); status lain kekal dikunci payout.
		if row["status"] in SETTLED_STATUSES and new_status != STATUS_DENIED:
			continue
		# Baris DILEPASKAN AWAL oleh admin kekal Approved — auto-sync tidak
		# menurunkannya ke Provisional walaupun invois belum dibayar penuh
		# (batal SO/SI/booking tetap Denied melalui cabang di bawah).
		if row.get("released_early") and new_status == STATUS_PROVISIONAL:
			continue
		if new_status == STATUS_APPROVED:
			note = "Diluluskan: semua invois dibayar & meliputi order."
		elif new_status == STATUS_PROVISIONAL:
			note = "Diturunkan ke Provisional: invois dibatalkan / bayaran berubah."
		else:
			note = "Ditolak: Sales Order / Sales Invoice dibatalkan atau dikembalikan."
		_apply_status(row, new_status, note)
		status_changed = True
	# [v82] peralihan status (kelulusan / penolakan / kaskad bonus) mengubah
	# bersih komisen → tulis balik rekod dokumen. Penolakan turut mengeluarkan
	# jualan daripada prestasi group semasa → kaskad sibling.
	if status_changed:
		commission_writeback.writeback_order_commission(so_name)
		if new_status == STATUS_DENIED:
			commission_writeback.writeback_siblings_for_order(so_name)


def _sync_invoice_rows(commission_name: str, invoices: list[dict]) -> None:
	"""Tulis semula child sales_invoices hanya bila kandungannya berubah."""
	existing = frappe.get_all(
		"Sales Commission Invoice",
		filters={"parent": commission_name, "parenttype": "Sales Commission"},
		fields=["sales_invoice", "currency", "invoice_amount", "invoice_status"],
	)
	desired = sorted(
		(
			{
				"sales_invoice": i.name,
				"currency": i.currency,
				"invoice_amount": flt(i.grand_total, 2),
				"invoice_status": i.status,
			}
			for i in invoices
		),
		key=lambda x: x["sales_invoice"],
	)

	def fingerprint(items):
		return sorted(
			(r.get("sales_invoice"), r.get("currency"), flt(r.get("invoice_amount"), 2), r.get("invoice_status"))
			for r in items
		)

	if fingerprint(existing) == fingerprint(desired):
		return

	frappe.db.delete(
		"Sales Commission Invoice",
		{"parent": commission_name, "parenttype": "Sales Commission", "parentfield": "sales_invoices"},
	)
	for idx, row in enumerate(desired, start=1):
		frappe.get_doc(
			{
				"doctype": "Sales Commission Invoice",
				"parent": commission_name,
				"parenttype": "Sales Commission",
				"parentfield": "sales_invoices",
				"idx": idx,
				**row,
			}
		).db_insert()
	frappe.db.set_value(
		"Sales Commission",
		commission_name,
		"sales_invoice",
		desired[0]["sales_invoice"] if desired else None,
		update_modified=False,
	)


# ══════════════════════════════════════════════════
# PERALIHAN STATUS, SNAPSHOT HQ & CLAWBACK
# ══════════════════════════════════════════════════

def _note(existing: str | None, text: str) -> str:
	"""Log ringkas bertarikh pada baris — 20 baris terakhir dikekalkan."""
	lines = [line for line in (existing or "").split("\n") if line.strip()]
	lines.append(f"{nowdate()} {text}")
	return "\n".join(lines[-20:])


def _refresh_hq(commission_name: str, live: bool = False, as_of: str | None = None) -> None:
	"""Kira semula amaun mata wang HQ. `live` = ambil kadar semasa
	(anggaran Provisional) atau kadar setakat `as_of` (snapshot tutup bulan);
	jika tidak, kekalkan snapshot kadar sedia ada dan guna semula untuk
	amaun yang berubah."""
	row = frappe.db.get_value(
		"Sales Commission",
		commission_name,
		["currency", "sales_amount", "commission_amount", "fx_rate_to_hq"],
		as_dict=True,
	)
	if not row:
		return
	rate = None
	if live:
		rate, _rate_date = get_rate_to_hq(row.currency, as_of)
	if not rate:
		rate = flt(row.fx_rate_to_hq)
	if not rate:
		rate, _rate_date = get_rate_to_hq(row.currency)
	frappe.db.set_value(
		"Sales Commission",
		commission_name,
		{
			"hq_currency": get_settings()["evaluation_currency"],
			"fx_rate_to_hq": rate,
			"sales_amount_hq": flt(flt(row.sales_amount) * rate, 2) if rate else 0,
			"commission_amount_hq": flt(flt(row.commission_amount) * rate, 2) if rate else 0,
		},
		update_modified=False,
	)


def _apply_status(row: dict, new_status: str, note: str | None = None) -> None:
	"""Peralihan status satu baris. Baris yang sudah masuk payout / dibayar
	tidak ditulis semula — keadaan dunia sebenar kekal; jualan yang void
	menghasilkan clawback berasingan."""
	current = row.get("status")
	if current == new_status:
		return
	if current in SETTLED_STATUSES:
		if new_status == STATUS_DENIED:
			_maybe_create_clawback(row["name"])
			_cascade_dependents(row["name"], clawback=True)
		return

	updates = {"status": new_status}
	if note:
		updates["notes"] = _note(row.get("notes"), note)
	if new_status == STATUS_APPROVED and not row.get("period"):
		updates["period"] = nowdate()[:7]
	frappe.db.set_value("Sales Commission", row["name"], updates)
	if new_status == STATUS_APPROVED:
		_refresh_hq(row["name"], live=True)
	if new_status in (STATUS_DENIED, STATUS_PROVISIONAL):
		_cascade_dependents(row["name"], clawback=False)


def _cascade_dependents(base_name: str, clawback: bool) -> None:
	"""Baris bonus yang berasaskan baris ini (base_commission, dicipta oleh
	tutup bulan) mengikut nasib baris asasnya: yang belum diselesaikan →
	Denied; yang sudah masuk payout / dibayar hanya ditarik balik melalui
	clawback apabila jualan asas betul-betul void (clawback=True)."""
	for dep in frappe.get_all(
		"Sales Commission",
		filters={
			"base_commission": base_name,
			"is_reversal": 0,
			"status": ("in", list(LIVE_STATUSES)),
		},
		fields=["name", "status", "notes", "currency", "sales_amount",
			"commission_amount", "period"],
	):
		if dep.status in SETTLED_STATUSES and not clawback:
			continue
		_apply_status(dep, STATUS_DENIED, "Baris asas ditolak / tidak lagi diluluskan.")


def _maybe_create_clawback(commission_name: str) -> None:
	"""Komisen yang sudah dalam payout / dibayar, kemudian jualannya void →
	cipta baris Clawback negatif (status Approved, bulan semasa) supaya
	diselesaikan dalam payout berikutnya. Idempoten melalui `reverses`."""
	if not get_settings()["clawback_on_cancel"]:
		return
	if frappe.db.exists("Sales Commission", {"reverses": commission_name}):
		return
	original = frappe.db.get_value(
		"Sales Commission",
		commission_name,
		["sales_person", "sales_group", "sales_order", "booking", "company", "currency",
			"paying_company", "payout_currency", "commission_amount", "fx_rate_to_hq"],
		as_dict=True,
	)
	if not original:
		return

	ratio = 100.0
	amount = flt(-flt(original.commission_amount) * ratio / 100.0, 2)
	rate = flt(original.fx_rate_to_hq) or get_rate_to_hq(original.currency)[0]
	doc = frappe.get_doc(
		{
			"doctype": "Sales Commission",
			"sales_person": original.sales_person,
			"sales_group": original.sales_group,
			"commission_type": TYPE_CLAWBACK,
			"status": STATUS_APPROVED,
			"period": nowdate()[:7],
			"sales_order": original.sales_order,
			"booking": original.booking,
			"company": original.company,
			"currency": original.currency,
			"paying_company": original.paying_company,
			"payout_currency": original.payout_currency,
			"sales_amount": 0.0,
			"rate_percent": 0.0,
			"commission_amount": amount,
			"is_reversal": 1,
			"reverses": commission_name,
			"clawback_ratio": ratio,
			"notes": _note(None, f"Clawback penuh bagi {commission_name} (jualan void selepas payout)."),
		}
	).insert(ignore_permissions=True)
	_refresh_hq(doc.name, live=not rate)
	# [v82] bersih komisen order berubah (ditarik balik) → tulis balik; jualan
	# keluar daripada prestasi group semasa → kaskad sibling.
	if original.sales_order:
		commission_writeback.writeback_order_commission(original.sales_order)
		commission_writeback.writeback_siblings_for_order(original.sales_order)


# ══════════════════════════════════════════════════
# TINDAKAN ADMIN
# ══════════════════════════════════════════════════

def resync_sales_order(so_name: str) -> list[dict]:
	"""Jalankan semula sinkronisasi penuh bagi SATU Sales Order (tindakan
	"Semak semula" pada ledger) — jangan percaya bahawa setiap hook dah
	tangkap setiap perubahan. Pulangkan peralihan status
	[{"commission", "from", "to"}]."""
	def snapshot():
		return dict(
			frappe.get_all(
				"Sales Commission",
				filters={"sales_order": so_name, "is_reversal": 0},
				fields=["name", "status"],
				as_list=True,
			)
		)

	before = snapshot()
	if not frappe.db.exists("Sales Order", so_name):
		return []
	_sync_order(frappe.get_doc("Sales Order", so_name))
	after = snapshot()
	return [
		{"commission": name, "from": old, "to": after.get(name)}
		for name, old in before.items()
		if after.get(name) != old
	]
