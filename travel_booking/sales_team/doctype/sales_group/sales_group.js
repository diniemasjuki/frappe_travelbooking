// Sales Group — master kumpulan jualan. Hanya penapis link di klien; validasi
// tier & node pokok dibuat server-side (sales_group.py).
frappe.ui.form.on("Sales Group", {
	setup(frm) {
		// HoS mesti Sales Person sebenar (bukan node group) yang aktif.
		frm.set_query("head_of_sales", () => ({ filters: { is_group: 0, enabled: 1 } }));
		// Node keahlian mesti node GROUP dalam pokok Sales Person.
		frm.set_query("sales_person_node", () => ({ filters: { is_group: 1 } }));
	},
});
