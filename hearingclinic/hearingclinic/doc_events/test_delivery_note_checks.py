import frappe
from frappe.tests.utils import FrappeTestCase

from hearingclinic.hearingclinic.doc_events.delivery_note_checks import _serials, check_serial_numbers


class TestDeliveryNoteChecks(FrappeTestCase):
	def _note(self, *rows):
		note = type("Note", (), {})()
		note.items = [frappe._dict(idx=i + 1, **row) for i, row in enumerate(rows)]
		return note

	def _hearing_aid(self):
		return frappe.db.get_value("Item", {"item_group": "Hearing Aids"}, "name")

	def test_serial_splitting(self):
		self.assertEqual(_serials("A1 | B2"), ["A1", "B2"])
		self.assertEqual(_serials("A1,B2\nC3"), ["A1", "B2", "C3"])
		self.assertEqual(_serials("  "), [])
		self.assertEqual(_serials(None), [])

	def test_missing_serial_blocks_submission(self):
		item = self._hearing_aid()
		for value in (None, "", "   "):
			with self.assertRaises(frappe.ValidationError):
				check_serial_numbers(self._note({"item_code": item, "qty": 1, "custom_device_serial_number": value}))

	def test_too_few_serials_for_quantity_blocks_submission(self):
		with self.assertRaises(frappe.ValidationError):
			check_serial_numbers(self._note({"item_code": self._hearing_aid(), "qty": 2, "custom_device_serial_number": "ONE"}))

	def test_serials_present_pass(self):
		item = self._hearing_aid()
		check_serial_numbers(self._note({"item_code": item, "qty": 1, "custom_device_serial_number": "A1"}))
		check_serial_numbers(self._note({"item_code": item, "qty": 2, "custom_device_serial_number": "A1 | B2"}))

	def test_other_items_need_no_serial(self):
		other = frappe.db.get_value("Item", {"item_group": ["!=", "Hearing Aids"]}, "name")
		check_serial_numbers(self._note({"item_code": other, "qty": 3, "custom_device_serial_number": None}))
