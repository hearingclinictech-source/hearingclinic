import frappe
from frappe.tests.utils import FrappeTestCase

from hearingclinic.hearingclinic.doc_events.delivery_note_checks import (
	_serials,
	check_no_warranty_extension,
	check_warranty_item,
	check_serial_numbers,
)


class TestDeliveryNoteChecks(FrappeTestCase):
	def _note(self, *rows):
		note = type("Note", (), {})()
		note.items = [frappe._dict(idx=i + 1, **row) for i, row in enumerate(rows)]
		note.get = lambda key, default=None: getattr(note, key, default)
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

	def _extension_item(self):
		return frappe.db.get_value("Item", {"item_group": "Warranty Extension"}, "name")

	def test_warranty_extension_on_delivery_note_is_refused(self):
		note = self._note({"item_code": self._extension_item(), "qty": 1})
		with self.assertRaises(frappe.ValidationError):
			check_no_warranty_extension(note)

	def test_other_items_and_returns_pass_the_extension_rule(self):
		other = frappe.db.get_value("Item", {"item_group": "Hearing Aids"}, "name")
		check_no_warranty_extension(self._note({"item_code": other, "qty": 1}))
		returned = self._note({"item_code": self._extension_item(), "qty": -1})
		returned.is_return = 1
		check_no_warranty_extension(returned)

	def test_hearing_aids_without_warranty_item_are_refused(self):
		note = self._note({"item_code": self._hearing_aid(), "qty": 1})
		with self.assertRaises(frappe.ValidationError):
			check_warranty_item(note)

	def test_hearing_aids_with_warranty_item_and_other_notes_pass(self):
		warranty = frappe.db.get_value("Item", {"item_group": "Warranty"}, "name")
		check_warranty_item(self._note({"item_code": self._hearing_aid(), "qty": 1}, {"item_code": warranty, "qty": 1}))
		other = frappe.db.get_value("Item", {"item_group": ["not in", ["Hearing Aids", "Warranty"]]}, "name")
		check_warranty_item(self._note({"item_code": other, "qty": 1}))
		returned = self._note({"item_code": self._hearing_aid(), "qty": -1})
		returned.is_return = 1
		check_warranty_item(returned)
