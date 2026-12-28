import { test, expect } from '@playwright/test';
import { FrappeHelper } from './helpers/frappe-helpers';
import * as flow from './helpers/sales-flow';

/** Two hearing aids and a warranty item sold one by one, without a package. */
test.describe('Sale without a package', () => {
  test.describe.configure({ timeout: 180000 });

  for (const [warranty, months, visitMonths] of [
    ['WAR-0001', 12, [1, 4, 6, 12]],
    ['WAR-0006', 48, [1, 4, 6, 12, 18, 24, 30, 36, 42, 48]],
  ] as const) {
    test(`a ${months}-month warranty plans visits at ${visitMonths.join(', ')} months`, async ({ page }) => {
      const frappe = new FrappeHelper(page);
      await frappe.login();
      const stamp = Date.now();
      const customer = `E2E NoPackage ${months} ${stamp}`;
      const serials = [`NP-${stamp}-R`, `NP-${stamp}-L`];
      await flow.createCustomer(page, frappe, customer);
      await flow.createInvoice(page, frappe, customer, [
        { item_code: warranty },
        { item_code: flow.ITEMS.hearingAid, qty: 1 },
        { item_code: flow.ITEMS.hearingAid, qty: 1 },
        { item_code: flow.ITEMS.accessory },
      ]);
      await flow.saveAndSubmit(page);
      await flow.makeDeliveryNote(page, await flow.docName(page));
      await flow.addSerialNumbers(page, serials);
      await flow.saveAndSubmit(page);
      const postingDate: string = await page.evaluate(() => (window as any).cur_frm.doc.posting_date);

      const [found] = await flow.getList(page, 'Maintenance Schedule', { customer }, ['name']);
      expect(found, 'no maintenance schedule was created').toBeTruthy();
      const schedule = await flow.getDoc(page, 'Maintenance Schedule', found.name);
      expect(schedule.docstatus).toBe(1);
      expect(schedule.custom_device_serial_number).toBe(serials.join(' | '));
      expect(schedule.schedules.map((s: any) => s.scheduled_date)).toEqual(visitMonths.map((m) => flow.addMonths(postingDate, m)));
    });
  }
});
