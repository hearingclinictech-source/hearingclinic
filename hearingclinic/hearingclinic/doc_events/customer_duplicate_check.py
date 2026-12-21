import frappe
from frappe import _

def before_insert(doc, method):
    """Check for potential duplicates before creating customer"""
    check_for_duplicates_before_insert(doc)

def normalise_nric(value):
    """NRIC/passport without dashes, spaces and case: '900101-14-5678' == '900101145678'"""
    return "".join(str(value or "").replace("-", "").split()).upper()


def check_nric_is_unique(doc):
    """Hard stop when another customer has the same NRIC/Passport,
    ignoring dashes, spaces and upper/lower case."""
    nric = normalise_nric(doc.get("custom_nricpassport"))
    if not nric:
        return

    matches = frappe.db.sql(
        """
        select name, customer_name, custom_date_of_birth
        from `tabCustomer`
        where name != %(name)s
          and upper(replace(replace(replace(replace(coalesce(custom_nricpassport, ''), '-', ''), ' ', ''), %(tab)s, ''), %(nl)s, '')) = %(nric)s
        limit 1
        """,
        {"name": doc.name or "", "nric": nric, "tab": "\t", "nl": "\n"},
        as_dict=True,
    )

    if matches:
        existing = matches[0]
        frappe.throw(
            _("Customer already exists with NRIC/Passport: <b>{0}</b><br><br>"
              "Existing Customer: <a href='/app/customer/{1}'>{2}</a><br>"
              "DOB: {3}").format(
                doc.custom_nricpassport,
                existing.name,
                existing.customer_name,
                frappe.format(existing.custom_date_of_birth, {"fieldtype": "Date"}) if existing.custom_date_of_birth else "Not set"
            ),
            title=_("Duplicate Customer Found")
        )


def check_for_duplicates_before_insert(doc):
    """Check for duplicates and provide helpful message"""

    # NRIC/Passport: hard stop (also checked in validate, so on edits too)
    check_nric_is_unique(doc)

    all_matches = []

    # Check by Name (similar name match - soft warning)
    if doc.get("customer_name") and str(doc.customer_name).strip():
        # Search for similar names (case-insensitive, partial match)
        name_matches = frappe.get_all(
            "Customer",
            filters={
                "customer_name": ["like", f"%{doc.customer_name}%"],
                "name": ["!=", doc.name]  # Exclude the current document
            },
            fields=["name", "customer_name", "custom_nricpassport", "custom_date_of_birth"],
            limit=5
        )

        if name_matches:
            for m in name_matches:
                dob_str = frappe.format(m.custom_date_of_birth, {"fieldtype": "Date"}) if m.custom_date_of_birth else "N/A"
                nric_str = m.custom_nricpassport or "N/A"
                all_matches.append({
                    "name": m.name,
                    "type": "Similar Name",
                    "html": f"• <a href='/app/customer/{m.name}' target='_blank'>{m.customer_name}</a> "
                            f"(NRIC: {nric_str}, DOB: {dob_str})"
                })

    # Check by Date of Birth (exact match - soft warning)
    if doc.get("custom_date_of_birth"):
        dob_matches = frappe.get_all(
            "Customer",
            filters={
                "custom_date_of_birth": doc.custom_date_of_birth,
                "name": ["!=", doc.name]  # Exclude the current document
            },
            fields=["name", "customer_name", "custom_nricpassport", "custom_date_of_birth"],
            limit=5
        )

        if dob_matches:
            for m in dob_matches:
                dob_str = frappe.format(m.custom_date_of_birth, {"fieldtype": "Date"}) if m.custom_date_of_birth else "N/A"
                nric_str = m.custom_nricpassport or "N/A"
                # Check if this match is already in the list (from name matching)
                if not any(match["name"] == m.name for match in all_matches):
                    all_matches.append({
                        "name": m.name,
                        "type": "Same Date of Birth",
                        "html": f"• <a href='/app/customer/{m.name}' target='_blank'>{m.customer_name}</a> "
                                f"(NRIC: {nric_str}, DOB: {dob_str})"
                    })

    # If we found any potential duplicates, show warning (but allow creation)
    if all_matches:
        match_html = "<br>".join([match["html"] for match in all_matches])

        frappe.msgprint(
            _("Found {0} potential duplicate customer(s):<br><br>{1}<br><br>"
              "Please verify this is not a duplicate. Customer will be created anyhow - if duplicated please DELETE immediately").format(
                len(all_matches),
                match_html
            ),
            title=_("Possible Duplicate Customers"),
            indicator="orange"
        )

def validate(doc, method):
    """NRIC must be unique, on a new customer and when it is changed on an existing one"""
    if doc.is_new() or doc.has_value_changed("custom_nricpassport"):
        check_nric_is_unique(doc)
