# Copyright (c) 2026, Thomas Roch and Contributors
# Test cases for the visit dates of maintenance schedules
# @S Devices and Warranty

from types import SimpleNamespace

from frappe.tests.utils import FrappeTestCase
from frappe.utils import add_months, getdate

from hearingclinic.hearingclinic.doc_events import create_maintenance_schedule as initial
from hearingclinic.hearingclinic.doc_events import create_warranty_extension as extension

# The tests use the site's own data. ERPNext's test records are not loaded.
test_dependencies = []

# The warranty lengths of the clinic's items (WAR-0001 to WAR-0006)
WARRANTY_MONTHS = [12, 15, 18, 24, 36, 48]
# Sales on the last days of a month are the ones where month arithmetic goes wrong
START_DATES = ["2026-01-31", "2026-03-31", "2026-08-31", "2026-12-31", "2028-02-29", "2026-06-15"]


def planned(module, count_visits, set_dates, start, months, rows):
	"""Run the app's own date logic on empty schedule rows; returns the dates it sets."""
	schedule = SimpleNamespace(schedules=[SimpleNamespace(scheduled_date=None, description=None) for _ in range(rows)])
	set_dates(schedule, start, months)
	return schedule.schedules


class TestInitialVisitDates(FrappeTestCase):
	"""Sale of a hearing aid: visits at 1 and 4 months, then every 6 months, and at warranty end"""

	def visits(self, months):
		return 2 + initial.calculate_recurring_visits(months, 4)

	def test_visit_months_for_each_warranty_length(self):
		expected = {
			12: [1, 4, 6, 12],
			15: [1, 4, 6, 12, 15],
			18: [1, 4, 6, 12, 18],
			24: [1, 4, 6, 12, 18, 24],
			36: [1, 4, 6, 12, 18, 24, 30, 36],
			48: [1, 4, 6, 12, 18, 24, 30, 36, 42, 48],
		}
		for months, visit_months in expected.items():
			with self.subTest(months=months):
				start = "2026-06-15"
				rows = planned(initial, self.visits(months), initial.set_initial_visit_dates, start, months, self.visits(months))
				self.assertEqual([r.scheduled_date for r in rows], [add_months(start, m) for m in visit_months])

	def test_every_visit_gets_a_date_in_order_and_the_last_is_at_warranty_end(self):
		for months in WARRANTY_MONTHS:
			for start in START_DATES:
				with self.subTest(months=months, start=start):
					rows = planned(initial, self.visits(months), initial.set_initial_visit_dates, start, months, self.visits(months))
					dates = [r.scheduled_date for r in rows]
					self.assertTrue(all(dates), "a visit has no date")
					self.assertEqual(dates, sorted(dates))
					self.assertEqual(len(set(dates)), len(dates), "two visits on the same day")
					self.assertEqual(getdate(dates[-1]), getdate(add_months(start, months)))

	def test_a_sale_at_the_end_of_a_month_stays_in_the_right_month(self):
		rows = planned(initial, self.visits(12), initial.set_initial_visit_dates, "2026-01-31", 12, self.visits(12))
		self.assertEqual(str(rows[0].scheduled_date), "2026-02-28")
		self.assertEqual(str(rows[1].scheduled_date), "2026-05-31")

	def test_the_number_of_visits_matches_the_dates_that_are_set(self):
		for months in WARRANTY_MONTHS:
			with self.subTest(months=months):
				# one row too many would stay without a date, one too few would lose a visit
				rows = planned(initial, self.visits(months), initial.set_initial_visit_dates, "2026-06-15", months, self.visits(months) + 1)
				self.assertEqual(sum(1 for r in rows if r.scheduled_date), self.visits(months))


class TestExtensionVisitDates(FrappeTestCase):
	"""Warranty extension: no 1 and 4 month visits, every 6 months from the start, and at the end"""

	def visits(self, months):
		return extension.calculate_extension_recurring_visits(months)

	def test_visit_months_for_each_extension_length(self):
		expected = {12: [6, 12], 15: [6, 12, 15], 18: [6, 12, 18], 24: [6, 12, 18, 24]}
		for months, visit_months in expected.items():
			with self.subTest(months=months):
				start = "2026-06-15"
				rows = planned(extension, self.visits(months), extension.set_extension_visit_dates, start, months, self.visits(months))
				self.assertEqual([r.scheduled_date for r in rows], [add_months(start, m) for m in visit_months])

	def test_every_visit_gets_a_date_in_order_and_the_last_is_at_the_end(self):
		for months in [12, 15, 18, 24]:
			for start in START_DATES:
				with self.subTest(months=months, start=start):
					rows = planned(extension, self.visits(months), extension.set_extension_visit_dates, start, months, self.visits(months))
					dates = [r.scheduled_date for r in rows]
					self.assertTrue(all(dates), "a visit has no date")
					self.assertEqual(dates, sorted(dates))
					self.assertEqual(getdate(dates[-1]), getdate(add_months(start, months)))
