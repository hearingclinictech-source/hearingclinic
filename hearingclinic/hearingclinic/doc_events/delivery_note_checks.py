"""
Rules for Delivery Notes:
- a note with hearing aids cannot be submitted without a standard warranty item (it drives the maintenance schedule)
- a note cannot be submitted while a hearing aid has no serial number
- an invoice item cannot be delivered more than once
- a warranty extension cannot be put on a note (it is sold on a Sales Invoice)
- cancelling a note also cancels the maintenance schedule it created
"""
import re

import frappe
from frappe import _
from frappe.utils import flt

HEARING_AIDS = "Hearing Aids"
WARRANTY = "Warranty"
WARRANTY_EXTENSION = "Warranty Extension"


def _serials(value):
    """Serial numbers in one cell: separated by new line, comma, semicolon or |."""
    return [s.strip() for s in re.split(r"[\n,;|]+", value or "") if s.strip()]


def _item_group(item_code):
    return frappe.get_cached_value("Item", item_code, "item_group")


def validate(doc, method=None):
    """A saved note may not deliver more of an invoice item than was invoiced, nor carry a warranty extension."""
    check_no_warranty_extension(doc)
    check_not_delivered_before(doc)


def before_submit(doc, method=None):
    check_warranty_item(doc)
    check_serial_numbers(doc)
    check_not_delivered_before(doc)


def standard_warranty_items():
    """The warranty items to use on a Delivery Note, as text for a message: 'WAR-0001 (12 months), ...'."""
    items = frappe.get_all(
        "Item", filters={"item_group": "Warranty", "disabled": 0}, fields=["name", "custom_warranty"], order_by="name"
    )
    return ", ".join(
        f"{i.name} ({i.custom_warranty} months)" if i.custom_warranty else i.name for i in items
    ) or _("an item of the group 'Warranty'")


def check_warranty_item(doc):
    """Hearing aids need a warranty item on the same note, otherwise no maintenance schedule is created."""
    if doc.get("is_return"):
        return
    groups = [_item_group(row.item_code) for row in doc.items if row.item_code]
    if HEARING_AIDS in groups and WARRANTY not in groups:
        frappe.throw(
            _("A Delivery Note with hearing aids needs a warranty item: it sets the warranty period and creates the "
              "maintenance visits. Add one of these items: {0}. (Not a 'Warranty Extension' item: those are only sold "
              "on a Sales Invoice.)").format(standard_warranty_items()),
            title=_("Warranty Item Missing"),
        )


def check_no_warranty_extension(doc):
    """A warranty extension is sold on a Sales Invoice; only there it gets its maintenance visits."""
    if doc.get("is_return"):
        return
    rows = [
        str(row.idx) for row in doc.items
        if row.item_code and _item_group(row.item_code) == WARRANTY_EXTENSION
    ]
    if rows:
        frappe.throw(
            _("Row {0} is a warranty EXTENSION, which cannot be put on a Delivery Note. For the warranty of the devices "
              "on this Delivery Note use a standard warranty item instead: {1}. (An extension for devices sold earlier "
              "is sold on a Sales Invoice, with the 'Create Warranty Extension' button on the customer's Maintenance "
              "Schedule.)").format(", ".join(rows), standard_warranty_items()),
            title=_("Warranty Extension Not Allowed"),
        )


def check_serial_numbers(doc):
    """Block the submission when a hearing aid has no serial number (or too few for its quantity)."""
    problems = []
    for row in doc.items:
        if not row.item_code or _item_group(row.item_code) != HEARING_AIDS:
            continue
        given = len(_serials(row.get("custom_device_serial_number")))
        wanted = max(int(flt(row.qty)), 1)
        if given == 0:
            problems.append(_("Row {0}: {1} has no serial number").format(row.idx, row.item_code))
        elif given < wanted:
            problems.append(
                _("Row {0}: {1} has {2} serial number(s) for {3} devices").format(row.idx, row.item_code, given, wanted)
            )
    if problems:
        frappe.throw(
            _("Serial number missing. Enter the serial number of every hearing aid before submitting:")
            + "<br>" + "<br>".join(problems),
            title=_("Serial Numbers Required"),
        )


def check_not_delivered_before(doc):
    """Quantity of an invoice item on all other notes (not cancelled) plus this one must not exceed the invoice."""
    for row in doc.items:
        if not row.get("against_sales_invoice") or not row.get("si_detail"):
            continue
        invoiced = frappe.db.get_value("Sales Invoice Item", row.si_detail, "qty")
        if invoiced is None:
            continue
        others = frappe.db.sql(
            """
            select coalesce(sum(dni.qty), 0)
            from `tabDelivery Note Item` dni
            join `tabDelivery Note` dn on dn.name = dni.parent
            where dni.si_detail = %s and dn.docstatus < 2 and dn.name != %s
            """,
            (row.si_detail, doc.name or ""),
        )[0][0]
        if flt(others) + flt(row.qty) > flt(invoiced):
            frappe.throw(
                _("Row {0}: {1} on invoice {2} has already been delivered (invoiced {3}, on other delivery notes {4}).").format(
                    row.idx, row.item_code, row.against_sales_invoice, flt(invoiced), flt(others)
                ),
                title=_("Already Delivered"),
            )


def on_cancel(doc, method=None):
    """End the maintenance schedule that was made when this note was submitted."""
    serials = [s.strip() for row in doc.items
               if row.item_code and _item_group(row.item_code) == HEARING_AIDS
               for s in [row.get("custom_device_serial_number")] if s and s.strip()]
    if not serials:
        return
    schedules = frappe.get_all(
        "Maintenance Schedule",
        filters={
            "customer": doc.customer,
            "custom_device_serial_number": " | ".join(serials),
            "transaction_date": doc.posting_date,
            "docstatus": 1,
        },
        pluck="name",
    )
    for name in schedules:
        try:
            frappe.get_doc("Maintenance Schedule", name).cancel()
        except frappe.LinkExistsError:
            frappe.throw(
                _("Delivery Note cannot be cancelled: its Maintenance Schedule {0} already has visits recorded. "
                  "Cancel those visits first.").format(name),
                title=_("Maintenance Visits Exist"),
            )
