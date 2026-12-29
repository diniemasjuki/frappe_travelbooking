// Ledger komisen sales person — semua medan read-only (ditulis oleh enjin
// travel_booking.api.sales_team.commission_sync). Tiada logik klien.
frappe.ui.form.on("Sales Commission", {
	refresh() {
		// Sengaja kosong: bentuk standard sahaja (senarai + track changes).
	},
});
