import frappe


def execute():
	"""The Value Add Card field on Sales Invoice is read-only now and needs no dropdown filter.

	The stored filter is in a form that ERPNext rejects on migrate, so this has to run
	before the model sync.
	"""
	frappe.db.delete("Property Setter", {"name": "Sales Invoice-value_add_card-link_filters"})
	frappe.clear_cache(doctype="Sales Invoice")
