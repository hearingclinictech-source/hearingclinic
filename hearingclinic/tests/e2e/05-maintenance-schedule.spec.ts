import { test, expect, Page } from '@playwright/test';
import { FrappeHelper } from './helpers/frappe-helpers';
import * as flow from './helpers/sales-flow';

/**
 * Selling a package with hearing aids and delivering it must create a
 * maintenance schedule (hook on Delivery Note submit).
 */
test.describe('Maintenance Schedule Creation', () => {
  test.describe.configure({ mode: 'serial' });

  const stamp = Date.now();
  const customer = `E2E Maintenance ${stamp}`;
  const serials = `E2E-${stamp}-R`;
  let page: Page;
  let postingDate: string;
  let schedule: any;

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(180000);
    page = await browser.newPage();
    const frappe = new FrappeHelper(page);
    await frappe.login();

    ({ postingDate } = await flow.sellAndDeliver(page, frappe, customer, [serials]));
  });

  test.afterAll(async () => {
    await page.close();
  });

  test('should create a submitted schedule when the delivery note is submitted', async () => {
    const found = await flow.getList(page, 'Maintenance Schedule', { customer }, [
      'name', 'docstatus', 'custom_device_serial_number',
    ]);
    expect(found, 'no maintenance schedule was created, see the Error Log').toHaveLength(1);
    expect(found[0].docstatus).toBe(1);
    expect(found[0].custom_device_serial_number).toBe(serials);
    schedule = await page.evaluate(async (name) => {
      const r = await (window as any).frappe.call('frappe.client.get', { doctype: 'Maintenance Schedule', name });
      return r.message;
    }, found[0].name);
  });

  test('should plan visits at 1, 4, 6, 12 months and at warranty expiry', async () => {
    const months = (n: number) => {
      const [y, m, d] = postingDate.split('-').map(Number);
      const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
      return new Date(Date.UTC(y, m - 1 + n, Math.min(d, last))).toISOString().slice(0, 10);
    };
    // PACK-BRONZE carries a 15 month warranty
    expect(schedule.schedules.map((s: any) => s.scheduled_date)).toEqual([1, 4, 6, 12, 15].map(months));
  });
});
