"""Create the front-desk staff user on a test site, with the roles of the real staff account.

Run in `bench console` with STAFF_USER and STAFF_PASSWORD set. Safe to run twice.
The account matters because the staff role sees fewer records than Administrator,
and several bugs only show up with it (missing permissions on forms).
"""
import os

import frappe

assert frappe.conf.get("allow_tests"), "refusing: allow_tests is not set, this is not a test site"
email = os.environ["STAFF_USER"]
password = os.environ["STAFF_PASSWORD"]

if frappe.db.exists("User", email):
    user = frappe.get_doc("User", email)
else:
    user = frappe.new_doc("User")
    user.email = email
    user.first_name = "Customer"
    user.last_name = "Care"
    user.send_welcome_email = 0
user.enabled = 1
user.user_type = "System User"
user.new_password = password
if frappe.db.exists("Module Profile", "Hearing Clinic"):
    user.module_profile = "Hearing Clinic"
have = {r.role for r in user.roles}
for role in ("Hearing Clinic User", "Inbox User", "System Manager"):
    if role not in have and frappe.db.exists("Role", role):
        user.append("roles", {"role": role})
user.flags.ignore_password_policy = True
user.save(ignore_permissions=True)
frappe.db.commit()
print("LOAD staff user ready:", email, sorted(r.role for r in user.roles))
