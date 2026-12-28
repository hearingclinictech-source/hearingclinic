import { test, expect, Page } from '@playwright/test';
import { FrappeHelper } from './helpers/frappe-helpers';
import * as flow from './helpers/sales-flow';

/** The device and maintenance panels on the Customer form. */
test.describe('Customer information panels', () => {
  test.describe.configure({ mode: 'serial' });

  const stamp = Date.now();
  const customer = `E2E Info ${stamp}`;
  const serials = [`INF-${stamp}-R`, `INF-${stamp}-L`];
  let page: Page;
  let sale: Awaited<ReturnType<typeof flow.sellAndDeliver>>;

  const devices = () => page.locator('[data-fieldname="custom_items_purchased"]');
  const maintenance = () => page.locator('[data-fieldname="custom_maintenance_info"]');

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(180000);
    page = await browser.newPage();
    const frappe = new FrappeHelper(page);
    await frappe.login();
    sale = await flow.sellAndDeliver(page, frappe, customer, serials, [{ item_code: flow.ITEMS.accessory }]);
    await flow.openForm(page, 'Customer', customer);
    await page.evaluate(() => (window as any).cur_frm.scroll_to_field('custom_items_purchased'));
  });

  test.afterAll(async () => {
    await page.close();
  });

  test('should summarise hearing aids only', async () => {
    await expect(devices()).toContainText('Summary by Item', { timeout: 30000 });
    const summary = devices().locator('#summary tbody');
    await expect(summary).toContainText(flow.ITEMS.hearingAid);
    await expect(summary).not.toContainText(flow.ITEMS.accessory);
    await expect(summary).not.toContainText(flow.ITEMS.package);
  });

  test('should list each device with serial number, ear and linked documents', async () => {
    await devices().locator('[data-tab="details"]').click();
    const rows = devices().locator('#details tbody tr');
    await expect(rows).toHaveCount(2);
    for (const [i, ear] of ['R', 'L'].entries()) {
      const row = rows.filter({ hasText: serials[i] });
      await expect(row.locator('td').nth(5)).toHaveText(ear);
      await expect(row).toContainText(sale.invoice);
      await expect(row).toContainText(sale.deliveryNote);
    }
  });

  test('should show the maintenance schedule', async () => {
    const [schedule] = await flow.getList(page, 'Maintenance Schedule', { customer }, ['name']);
    await page.evaluate(() => (window as any).cur_frm.scroll_to_field('custom_maintenance_info'));
    await expect(maintenance()).toContainText('Schedules (1)', { timeout: 30000 });
    await expect(maintenance().locator('#tab-sched')).toContainText(schedule.name);
  });
});
