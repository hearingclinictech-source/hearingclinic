"""Load config.json into a test site. Replaces the listed configuration tables.

Run in `bench console`; safe to run twice (app doctypes exist only after install-app).
"""
import json
import os

import frappe

assert frappe.conf.get("allow_tests"), "refusing: allow_tests is not set, this is not a test site"
data = json.load(open(os.environ["CONFIG_JSON"]))

# The standard records the setup wizard would create, such as Party Type. The
# tables listed in config.json are replaced below.
if not frappe.db.count("Party Type"):
    from erpnext.setup.setup_wizard.operations.install_fixtures import install

    install(country="Malaysia")
    frappe.db.commit()


def insert(table, rows):
    columns = [c for c in frappe.db.get_table_columns(table) if c in rows[0]]
    frappe.db.bulk_insert(table, columns, [[r[c] for c in columns] for r in rows])


for table, rows in data["tables"].items():
    if not frappe.db.table_exists(table):
        print("LOAD skipped, not installed yet:", table)
        continue
    if frappe.get_meta(table).istable:
        for parenttype in {r["parenttype"] for r in rows}:
            frappe.db.delete(table, {"parenttype": parenttype})
    else:
        frappe.db.delete(table)
    if rows:
        insert(table, rows)

for single, rows in data["singles"].items():
    for row in rows:
        frappe.db.delete("Singles", {"doctype": single, "field": row["field"]})
        frappe.db.sql("insert into tabSingles (doctype, field, value) values (%s, %s, %s)",
                      (single, row["field"], row["value"]))

for row in data["defaults"]:
    frappe.db.delete("DefaultValue", {"parent": "__default", "defkey": row["defkey"]})
if data["defaults"]:
    insert("DefaultValue", data["defaults"])

frappe.db.sql("update `tabInstalled Application` set is_setup_complete=1")
zone = next(r["value"] for r in data["singles"]["System Settings"] if r["field"] == "time_zone")
frappe.db.set_value("User", "Administrator", "time_zone", zone)
frappe.db.commit()
frappe.clear_cache()
print("LOAD config done")
