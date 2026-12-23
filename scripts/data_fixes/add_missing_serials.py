"""Add device serial numbers that were missing on submitted Delivery Notes, and create the maintenance schedule
that was never made because of it.

Run inside `bench console` (staging first, production only with a backup and explicit approval):

    import os
    os.environ["SERIALS_CSV"] = "/tmp/serials.csv"       # the list, see below
    os.environ["APPLY"] = "0"                            # 0 = only report (default), 1 = write
    exec(open("/tmp/add_missing_serials.py").read(), {"frappe": frappe})

The CSV is NOT in git (customer names). Header and rows:

    customer,right,left,warranty_months
    <customer name as in the system>,<serial of the right device>,<serial of the left device>,
    ...

`warranty_months` is optional: leave it empty to use the warranty item of the note. A customer is matched on the
exact customer name (case and surrounding blanks ignored). One CSV row = one Delivery Note: a customer with
several candidate notes is skipped and reported, add the note name as a fifth column `delivery_note` then.

Per row the script, for the one submitted non-return Delivery Note of that customer with hearing aid rows
without a serial number:
  1. puts the right serial on the row with ear R and the left serial on the row with ear L,
  2. creates the Maintenance Schedule exactly as submitting the note would have done (unless one exists).
Rows that already have a serial number are never changed. Safe to run again: finished notes are skipped.
"""
import csv
import os

import frappe

from hearingclinic.hearingclinic.doc_events.create_maintenance_schedule import (
    create_maintenance_schedule_doc,
    extract_sale_information,
)

APPLY = os.environ.get("APPLY") == "1"
SOURCE = os.environ["SERIALS_CSV"]


def say(*parts):
    print("FIX", *parts)


def find_customer(name):
    wanted = " ".join(name.split()).lower()
    hits = [
        c.name for c in frappe.get_all("Customer", fields=["name", "customer_name"])
        if " ".join((c.customer_name or "").split()).lower() == wanted or " ".join(c.name.split()).lower() == wanted
    ]
    return hits


def candidate_notes(customer, only=None):
    notes = frappe.get_all(
        "Delivery Note", filters={"customer": customer, "docstatus": 1, "is_return": 0}, pluck="name", order_by="posting_date"
    )
    found = []
    for note in notes:
        if only and note != only:
            continue
        rows = frappe.get_all(
            "Delivery Note Item",
            filters={"parent": note, "item_group": "Hearing Aids"},
            fields=["name", "custom_device_serial_number", "custom_for_ear", "qty"],
            order_by="idx",
        )
        if any(not (r.custom_device_serial_number or "").strip() for r in rows):
            found.append((note, rows))
    return found


def serial_in_use(serial, note):
    return frappe.db.exists(
        "Delivery Note Item", {"custom_device_serial_number": ["like", f"%{serial}%"], "parent": ["!=", note], "docstatus": 1}
    )


def process(row):
    who = (row.get("customer") or "").strip()
    right, left = (row.get("right") or "").strip(), (row.get("left") or "").strip()
    if not (who and right and left):
        return say("SKIP row without customer, right and left serial:", who or "?")
    customers = find_customer(who)
    if len(customers) != 1:
        return say("SKIP", who, "- customers found:", customers or "none")
    customer = customers[0]
    notes = candidate_notes(customer, (row.get("delivery_note") or "").strip() or None)
    if not notes:
        return say("DONE/NONE", who, "- no submitted delivery note with a hearing aid lacking a serial number")
    if len(notes) > 1:
        return say("SKIP", who, "- several candidate notes, add the column delivery_note:", [n for n, _ in notes])
    note, rows = notes[0]
    by_ear = {r.custom_for_ear: r for r in rows}
    if sorted(by_ear) != ["L", "R"] or len(rows) != 2:
        return say("SKIP", who, note, "- expected exactly one R and one L hearing aid row, found:", [(r.custom_for_ear, r.qty) for r in rows])
    if any((r.custom_device_serial_number or "").strip() for r in rows):
        return say("SKIP", who, note, "- one of the two rows already has a serial number, check by hand")
    for serial in (right, left):
        if serial_in_use(serial, note):
            return say("SKIP", who, note, "- serial number", serial, "is already on another delivery note")

    doc = frappe.get_doc("Delivery Note", note)
    for item in doc.items:
        if item.name == by_ear["R"].name:
            item.custom_device_serial_number = right
        if item.name == by_ear["L"].name:
            item.custom_device_serial_number = left
    info = extract_sale_information(doc)
    months = int(row.get("warranty_months") or 0) or (info and info["warranty_months"])
    warranties = sorted({i.item_code for i in doc.items if frappe.get_cached_value("Item", i.item_code, "item_group") == "Warranty"})
    if not info or not months:
        return say("SKIP", who, note, "- no warranty months found, warranty items on the note:", warranties)
    already = frappe.db.exists(
        "Maintenance Schedule",
        {"customer": customer, "custom_device_serial_number": info["serial_numbers"], "transaction_date": doc.posting_date, "docstatus": 1},
    )
    say("PLAN" if not APPLY else "WRITE", who, "|", note, "| posted", doc.posting_date, "| R", right, "L", left,
        "|", months, "months", "(warranty items:", ", ".join(warranties) + ")",
        "| schedule exists" if already else "| schedule will be created")
    if len(warranties) > 1 and not row.get("warranty_months"):
        say("  NOTE more than one warranty item on the note; the last one counts. Fill warranty_months to decide.")
    if not APPLY:
        return
    for item in doc.items:
        if item.name in (by_ear["R"].name, by_ear["L"].name):
            frappe.db.set_value("Delivery Note Item", item.name, "custom_device_serial_number", item.custom_device_serial_number)
    if not already:
        schedule = create_maintenance_schedule_doc(doc, info["serial_numbers"], months, doc.posting_date, info["reference_item"])
        say("  created", schedule.name, "with", len(schedule.schedules), "visits")


with open(SOURCE, newline="", encoding="utf-8-sig") as handle:
    for entry in csv.DictReader(handle):
        process(entry)
if APPLY:
    frappe.db.commit()
    say("committed")
else:
    say("nothing written (APPLY is not 1)")
