"""A Sales Invoice extension row needs serial numbers, start date and a warranty length."""

import frappe
from frappe.tests.utils import FrappeTestCase

from hearingclinic.hearingclinic.doc_events.create_warranty_extension import validate_extension_rows


class TestExtensionRows(FrappeTestCase):
	def _invoice(self, *rows, is_return=0):
		invoice = type("Invoice", (), {})()
		invoice.items = [frappe._dict(idx=i + 1, **row) for i, row in enumerate(rows)]
		invoice.is_return = is_return
		invoice.get = lambda key, default=None: getattr(invoice, key, default)
		return invoice

	def _extension_item(self):
		return frappe.db.get_value("Item", {"item_group": "Warranty Extension", "custom_warranty": ["is", "set"]}, "name")

	def test_extension_without_serial_is_refused(self):
		for serial in (None, "", "   "):
			row = {"item_code": self._extension_item(), "custom_warranty_serial_number": serial,
				"custom_extension_start_date": "2026-12-01"}
			with self.assertRaises(frappe.ValidationError):
				validate_extension_rows(self._invoice(row))

	def test_extension_without_start_date_is_refused(self):
		row = {"item_code": self._extension_item(), "custom_warranty_serial_number": "A1 | B2",
			"custom_extension_start_date": None}
		with self.assertRaises(frappe.ValidationError):
			validate_extension_rows(self._invoice(row))

	def test_complete_extension_passes(self):
		row = {"item_code": self._extension_item(), "custom_warranty_serial_number": "A1 | B2",
			"custom_extension_start_date": "2026-12-01"}
		validate_extension_rows(self._invoice(row))

	def test_other_items_and_returns_pass(self):
		other = frappe.db.get_value("Item", {"item_group": "Hearing Aids"}, "name")
		validate_extension_rows(self._invoice({"item_code": other}))
		incomplete = {"item_code": self._extension_item(), "custom_warranty_serial_number": None}
		validate_extension_rows(self._invoice(incomplete, is_return=1))
