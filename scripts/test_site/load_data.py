"""Import items, prices, packages and test customers from the load files.

Run in `bench console`. LOADFILES is the folder with master-data/ and test-data/.
"""
import csv
import os
import tempfile

import frappe
from frappe.core.doctype.data_import.importer import Importer
from frappe.utils.xlsxutils import read_xlsx_file_from_attached_file

assert frappe.conf.get("allow_tests"), "refusing: allow_tests is not set, this is not a test site"
ROOT = os.environ["LOADFILES"]
FILES = [
    ("Item", "master-data/01_item.xlsx", "Insert New Records"),
    ("Item Price", "master-data/02_item_price.xlsx", "Insert New Records"),
    ("Product Bundle", "master-data/03_product_bundle.xlsx", "Insert New Records"),
    ("Customer", "test-data/01_customers.xlsx", "Insert New Records"),
    ("Address", "test-data/02_customer_addresses.xlsx", "Insert New Records"),
    ("Contact", "test-data/03_customer_contacts.xlsx", "Insert New Records"),
    ("Customer", "test-data/04_customers_update.xlsx", "Update Existing Records"),
]



def as_csv(path):
    """The importer reads a file given by path as text, so convert the workbook."""
    with open(path, "rb") as workbook:
        rows = read_xlsx_file_from_attached_file(fcontent=workbook.read())
    with tempfile.NamedTemporaryFile("w", suffix=".csv", delete=False, encoding="utf-8", newline="") as out:
        csv.writer(out).writerows([["" if v is None else v for v in row] for row in rows])
    return out.name




def link_contacts(path):
    """The contact file has no customer links; the update file says which contact is whose."""
    with open(as_csv(path), encoding="utf-8") as file:
        for row in csv.DictReader(file):
            contact = frappe.get_doc("Contact", row["Customer Primary Contact"])
            if not any(link.link_name == row["ID"] for link in contact.links):
                contact.append("links", {"link_doctype": "Customer", "link_name": row["ID"]})
                contact.save()
    frappe.db.commit()


frappe.flags.in_import = True
for doctype, path, import_type in FILES:
    if import_type == "Update Existing Records":
        link_contacts(f"{ROOT}/{path}")
    # A record per file: without one, rows of the previous file count as already imported
    record = frappe.get_doc({"doctype": "Data Import", "reference_doctype": doctype, "import_type": import_type})
    record.insert()
    importer = Importer(doctype, data_import=record, file_path=as_csv(f"{ROOT}/{path}"), console=True)
    log = importer.import_data() or []
    frappe.db.commit()
    failed = [entry for entry in log if not entry.get("success")]
    print(f"LOAD {path}: {len(log) - len(failed)} ok, {len(failed)} failed")
    for entry in failed[:3]:
        print("LOAD    ", str(entry.get("messages") or entry.get("exception"))[-300:].replace("\n", " "))
    warnings = importer.import_file.get_warnings()
    for warning in warnings[:3]:
        print("LOAD     warning:", warning.get("message"))

print("LOAD totals", {d: frappe.db.count(d) for d in ("Item", "Item Price", "Product Bundle", "Customer", "Address", "Contact")})
