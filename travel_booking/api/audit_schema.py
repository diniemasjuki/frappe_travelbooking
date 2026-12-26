# Audit schema — kenal pasti ghost columns / table yatim / tabSingles orphans.
# Run via:
#   bench --site dev.rpwp.my execute travel_booking.api.audit_schema.get_ghost_report
#
# READ-ONLY — tiada DDL/DML. Laporan ini ialah sumber senarai untuk patch
# drop (v76 dst). Frappe TIDAK auto-drop column medan yang dibuang daripada
# doctype, jadi audit ni dijalankan selepas setiap gelombang restruktur.

import re

import frappe

APP = "travel_booking"

# Modul repo (modules.txt) — fallback bila column `app` tiada pada tabDocType.
APP_MODULES = (
	"Module Travel Booking",
	"Module Admin Portal",
	"Resources Management",
	"Module Trip Management",
)

# Column standard yang Frappe cipta/kendali di luar medan JSON.
STANDARD_COLUMNS = {
	"name", "owner", "creation", "modified", "modified_by", "docstatus",
	"idx", "parent", "parentfield", "parenttype",
	"_user_tags", "_comments", "_assign", "_liked_by", "_seen",
	"lft", "rgt", "old_parent",
}

# Fieldtype yang TIDAK mencipta column DB.
NOCOLUMN_FIELDTYPES = {
	"Section Break", "Column Break", "Tab Break", "Button", "Heading",
	"HTML", "Fold", "Table", "Table MultiSelect",
}

_IDENT = re.compile(r"^[A-Za-z0-9_ ]+$")

# Table utiliti sistem Frappe yang aktif — bukan ghost walaupun tiada DocType.
KNOWN_SYSTEM_TABLES = {"tabSingles", "tabSeries", "tabSessions"}


def _app_doctypes():
	"""Semua DocType milik app — filter `app` dahulu, fallback modul repo."""
	has_app_col = frappe.db.sql("SHOW COLUMNS FROM `tabDocType` LIKE 'app'")
	if has_app_col:
		return frappe.db.sql(
			"""SELECT name, module, issingle, istable, is_virtual
			   FROM `tabDocType`
			   WHERE app = %s OR module IN %s
			   ORDER BY name""",
			(APP, APP_MODULES),
			as_dict=True,
		)
	return frappe.db.sql(
		"""SELECT name, module, issingle, istable, is_virtual
		   FROM `tabDocType`
		   WHERE module IN %s
		   ORDER BY name""",
		(APP_MODULES,),
		as_dict=True,
	)


def _table_exists(table):
	return bool(frappe.db.sql(
		"SELECT 1 FROM information_schema.tables "
		"WHERE table_schema = DATABASE() AND table_name = %s",
		(table,),
	))


def _table_rows(table):
	if not _IDENT.match(table):
		return None
	return frappe.db.sql(f"SELECT COUNT(*) FROM `{table}`")[0][0]


def _data_count(table, column, data_type):
	"""Baris berisi data (bukan NULL/kosong) untuk satu column ghost."""
	if not (_IDENT.match(table) and _IDENT.match(column)):
		return None
	if re.search(r"int|decimal|float|double|date|time", data_type, re.I):
		return frappe.db.sql(
			f"SELECT COUNT(`{column}`) FROM `{table}` WHERE `{column}` IS NOT NULL"
		)[0][0]
	return frappe.db.sql(
		f"SELECT COUNT(`{column}`) FROM `{table}` "
		f"WHERE `{column}` IS NOT NULL AND `{column}` <> ''"
	)[0][0]


def _ghost_columns(doctype, fieldnames):
	"""Column DB yang tiada dalam meta (JSON + Custom Field)."""
	table = "tab" + doctype
	if not _table_exists(table):
		return []
	rows = frappe.db.sql(f"SHOW COLUMNS FROM `{table}`")
	ghosts = []
	for col_name, col_type, *_ in rows:
		if col_name in STANDARD_COLUMNS or col_name in fieldnames:
			continue
		ghosts.append({
			"column": col_name,
			"type": col_type,
			"rows_with_data": _data_count(table, col_name, col_type),
		})
	return ghosts


def _fields_without_column(doctype, table):
	"""Field JSON ber-column-worthy tapi column DB tiada (laporan sahaja)."""
	if not _table_exists(table):
		return []
	col_names = {r[0] for r in frappe.db.sql(f"SHOW COLUMNS FROM `{table}`")}
	return [
		df.fieldname
		for df in frappe.get_meta(doctype).get("fields")
		if df.fieldname
		and df.fieldtype not in NOCOLUMN_FIELDTYPES
		and not df.get("is_virtual")
		and df.fieldname not in col_names
	]


def _singles_orphans(doctype):
	"""Field EAV dalam tabSingles yang tiada dalam meta semasa."""
	rows = frappe.db.sql(
		"SELECT DISTINCT field FROM `tabSingles` WHERE doctype = %s",
		(doctype,),
	)
	fieldnames = {
		df.fieldname for df in frappe.get_meta(doctype).get("fields") if df.fieldname
	}
	return [
		r[0] for r in rows
		if r[0] not in fieldnames and r[0] not in STANDARD_COLUMNS
	]


def _orphan_tables():
	"""Table `tabX` yang tiada DocType row (metadata dah dipadam, data tinggal)."""
	all_doctypes = {r[0] for r in frappe.db.sql("SELECT name FROM `tabDocType`")}
	tables = [
		r[0] for r in frappe.db.sql(
			"SELECT table_name FROM information_schema.tables "
			"WHERE table_schema = DATABASE() AND table_name LIKE 'tab%%' "
			"ORDER BY table_name"
		)
	]
	orphan = []
	for t in tables:
		if t in KNOWN_SYSTEM_TABLES or t[3:] in all_doctypes:
			continue
		orphan.append({"table": t, "rows": _table_rows(t)})
	return orphan


@frappe.whitelist()
def get_ghost_report():
	"""Laporan ghost schema penuh untuk app travel_booking (read-only)."""
	report = {"ghost_columns": {}, "orphan_tables": [], "singles_orphans": {},
			  "fields_without_column": {}, "totals": {}}

	doctypes = _app_doctypes()
	report["doctypes_scanned"] = len(doctypes)

	for d in doctypes:
		name = d.name
		table = "tab" + name
		fieldnames = {
			df.fieldname
			for df in frappe.get_meta(name).get("fields")
			if df.fieldname
		}

		if d.issingle:
			orphans = _singles_orphans(name)
			if orphans:
				report["singles_orphans"][name] = orphans
			continue
		if d.is_virtual or not _table_exists(table):
			continue

		ghosts = _ghost_columns(name, fieldnames)
		if ghosts:
			report["ghost_columns"][name] = ghosts

		missing = _fields_without_column(name, table)
		if missing:
			report["fields_without_column"][name] = missing

	report["orphan_tables"] = _orphan_tables()

	report["totals"] = {
		"ghost_columns": sum(len(v) for v in report["ghost_columns"].values()),
		"orphan_tables": len(report["orphan_tables"]),
		"singles_orphans": sum(len(v) for v in report["singles_orphans"].values()),
		"fields_without_column": sum(
			len(v) for v in report["fields_without_column"].values()),
	}
	print(f"""
=== GHOST SCHEMA REPORT (app: {APP}) ===
DocType diimbas          : {report['doctypes_scanned']}
Ghost columns            : {report['totals']['ghost_columns']}
Table yatim              : {report['totals']['orphan_tables']}
tabSingles orphans       : {report['totals']['singles_orphans']}
Field JSON tanpa column  : {report['totals']['fields_without_column']}
""")
	for dt, ghosts in report["ghost_columns"].items():
		print(f"[GHOST COLS] {dt}:")
		for g in ghosts:
			print(f"   - {g['column']} ({g['type']}) berisi data: "
				  f"{g['rows_with_data']}")
	for o in report["orphan_tables"]:
		print(f"[TABLE YATIM] {o['table']}: {o['rows']} rows")
	for dt, fields in report["singles_orphans"].items():
		print(f"[SINGLES ORPHAN] {dt}: {fields}")
	for dt, fields in report["fields_without_column"].items():
		print(f"[JSON TANPA COLUMN] {dt}: {fields}")
	return report
