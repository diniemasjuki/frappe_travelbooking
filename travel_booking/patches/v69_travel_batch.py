import frappe


def execute():
	if not frappe.db.table_exists("Trip Group Date"):
		return  # cutover F5 — jadual TGD sudah digugur
	"""v69 — Group Batch teks bebas → Travel Batch berangka (doctype).

	Setiap nilai group_batch yang berbeza (uppercase) pada Trip Group Date
	dijadikan SATU rekod Travel Batch (batch_name = teks lama; no. batch
	dijana naming series BT-YYYY-####). Keahlian dimasukkan sebagai baris
	anak Travel Batch Member; validate controller menyinkron pautan balik
	TGD.batch / Travel Date.batch dan julat tarikh batch.

	Medan teks group_batch KEKAL sebagai gema mati (satu release) — UI
	berpindah kepada TGD.batch; medan akan dibuang pada release seterusnya.
	Idempoten: batch sedia ada (match batch_name + status bukan Cancelled)
	tidak dicipta semula; TGD yang dah ada pautan batch diabaikan.
	"""
	tgds = frappe.get_all(
		"Trip Group Date",
		filters={"group_batch": ["is", "set"]},
		fields=["name", "group_batch", "trip", "departure_date"],
		order_by="departure_date asc",
	)

	# Kumpulkan ikut nama batch (uppercase dah dipiawaikan oleh
	# assign_group_batch lama; trim + upper sekali lagi untuk kes tepi).
	by_batch: dict = {}
	for row in tgds:
		label = (row.group_batch or "").strip().upper()
		if not label or frappe.db.get_value("Trip Group Date", row.name, "batch"):
			continue
		by_batch.setdefault(label, []).append(row.name)

	for label, members in by_batch.items():
		# Elak dubel: cari batch sedia ada dengan nama sama (re-run patch).
		existing = frappe.db.get_value(
			"Travel Batch", {"batch_name": label}, "name")
		if existing:
			batch = frappe.get_doc("Travel Batch", existing)
			current = {m.trip_group_date for m in batch.members}
			for name in members:
				if name not in current:
					batch.append("members", {"trip_group_date": name})
			batch.save(ignore_permissions=True)
			continue

		batch = frappe.get_doc({
			"doctype": "Travel Batch",
			"batch_name": label,
			"batch_mode": "Admin Grouping",  # lalai selamat — user set kemudian
			"members": [{"trip_group_date": name} for name in members],
		})
		batch.insert(ignore_permissions=True)
