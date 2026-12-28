"""Export company configuration (no customers or transactions) from a site.

Run in `bench console` on the source site; prints one line of JSON after "CONFIG ".
"""
import json

import frappe

DOCTYPES = [
    "Currency", "Company", "Fiscal Year", "Account", "Cost Center", "Warehouse Type", "Warehouse",
    "Price List", "Customer Group", "Territory", "Item Group", "UOM", "UOM Conversion Factor",
    "Brand", "Manufacturer", "Gender", "Salutation", "Mode of Payment",
    "Sales Taxes and Charges Template", "Tax Category", "Payment Terms Template",
    "Terms and Conditions", "Address Template", "Stock Entry Type", "Supplier Group", "State", "Relationship",
]
SINGLES = [
    "Global Defaults", "System Settings", "Selling Settings", "Accounts Settings",
    "Stock Settings", "Buying Settings",
]

data = {"tables": {}, "singles": {}, "defaults": []}
for doctype in DOCTYPES:
    data["tables"][doctype] = frappe.db.sql(f"select * from `tab{doctype}`", as_dict=True)
    for field in frappe.get_meta(doctype).get_table_fields():
        rows = frappe.db.sql(f"select * from `tab{field.options}` where parenttype=%s", doctype, as_dict=True)
        data["tables"].setdefault(field.options, []).extend(rows)
for single in SINGLES:
    data["singles"][single] = frappe.db.sql(
        "select field, value from tabSingles where doctype=%s", single, as_dict=True
    )
data["defaults"] = frappe.db.sql(
    "select * from tabDefaultValue where parent='__default'", as_dict=True
)
print("CONFIG " + json.dumps(data, default=str, sort_keys=True))
