import { test, expect, Page } from '@playwright/test';
import { FrappeHelper } from './helpers/frappe-helpers';
import * as flow from './helpers/sales-flow';

/** What the Customer form shows when there is nothing to show, when something was returned, and when text contains markup. */
test.describe('Customer form panels', () => {
  test.describe.configure({ mode: 'serial', timeout: 180000 });

  const stamp = Date.now();
  let page: Page;
  let frappe: FrappeHelper;

  const devices = () => page.locator('[data-fieldname="custom_items_purchased"]');
  const maintenance = () => page.locator('[data-fieldname="custom_maintenance_info"]');

  const open = async (customer: string) => {
    await flow.openForm(page, 'Customer', customer);
    await page.waitForTimeout(3000);
  };

  const showDevices = async () => {
    await page.evaluate(() => (window as any).cur_frm.scroll_to_field('custom_items_purchased'));
    await devices().locator('[data-tab="details"]').click();
  };

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    frappe = new FrappeHelper(page);
    await frappe.login();
  });

  test.afterAll(async () => {
    await page.close();
  });

  test('a new customer shows empty panels, not errors', async () => {
    const customer = `E2E Panel Empty ${stamp}`;
    await flow.createCustomer(page, frappe, customer);
    await open(customer);
    await expect(devices()).toContainText('No purchase history found for this customer.');
    await expect(maintenance()).toContainText('No maintenance schedules found.');
  });

  test('the customer ID is coloured by gender', async () => {
    const colour = async (gender: string) => {
      const customer = await flow.insert(page, { doctype: 'Customer', customer_name: `E2E Panel ${gender} ${stamp}`, gender });
      await open(customer.name);
      return page.locator('[data-fieldname="custom_customer_id"] input, [data-fieldname="custom_customer_id"] .control-value')
        .first().evaluate((e) => getComputedStyle(e).color);
    };
    expect(await colour('Female')).toBe('rgb(194, 24, 91)');
    expect(await colour('Male')).toBe('rgb(25, 118, 210)');
  });

  test('"Create Sales" opens a new invoice for this customer', async () => {
    const customer = `E2E Panel Empty ${stamp}`;
    await open(customer);
    await page.getByRole('button', { name: /Create Sales/ }).first().click();
    await flow.waitForForm(page, 'Sales Invoice');
    expect(await page.evaluate(() => (window as any).cur_frm.doc.customer)).toBe(customer);
    await page.goto('/app'); // leave the unsaved invoice behind
    await page.waitForLoadState('networkidle');
  });

  test('the customer badge says "not purchased" until a hearing aid is sold', async () => {
    const badge = async () => {
      await expect(page.locator('.customer-type-badge')).toBeVisible({ timeout: 15000 });
      return page.locator('.customer-type-badge').evaluate((e) => getComputedStyle(e).color);
    };
    const before = `E2E Panel Empty ${stamp}`;
    await open(before);
    expect(await badge()).toBe('rgb(198, 40, 40)'); // red: not purchased

    const buyer = `E2E Panel Buyer ${stamp}`;
    await flow.sellAndDeliver(page, frappe, buyer, [`PB-${stamp}-R`, `PB-${stamp}-L`]);
    await open(buyer);
    expect(await badge()).toBe('rgb(46, 125, 50)'); // green: purchased
  });

  test('visit notes with markup are shown as text', async () => {
    const customer = `E2E Panel Visit ${stamp}`;
    await flow.sellAndDeliver(page, frappe, customer, [`PV-${stamp}-R`, `PV-${stamp}-L`]);
    const [schedule] = await flow.getList(page, 'Maintenance Schedule', { customer }, ['name']);
    const [person] = await flow.getList(page, 'Sales Person', {}, ['name']);
    const note = `<b id="injected-note">bold</b> "q" & <script>window.__injected = 1</script>`;
    await flow.insert(page, {
      doctype: 'Maintenance Visit', customer, maintenance_schedule: schedule.name, mntc_date: '2026-12-01',
      maintenance_type: 'Scheduled', completion_status: 'Fully Completed',
      purposes: [{ item_code: flow.ITEMS.hearingAid, service_person: person.name, work_done: note }],
    }).then((visit) => page.evaluate(
      async (v) => (await (window as any).frappe.call('frappe.client.submit', { doc: v })).message, visit));
    await open(customer);
    await expect(maintenance()).toContainText('Visits (1)');
    await page.evaluate(() => (window as any).cur_frm.scroll_to_field('custom_maintenance_info'));
    await maintenance().getByRole('button', { name: 'Visits (1)' }).click();
    const visits = maintenance().locator('#tab-visit');
    await expect(visits.locator('.stat').filter({ hasText: 'Full' })).toContainText('1');
    await expect(visits).toContainText('<b id="injected-note">bold</b>');
    expect(await page.locator('#injected-note').count()).toBe(0);
    expect(await page.evaluate(() => (window as any).__injected)).toBeUndefined();
  });

  test('a returned sale is no longer listed as the customer\'s device', async () => {
    const customer = `E2E Panel Return ${stamp}`;
    const serial = `PR-${stamp}-R`;
    const { invoice } = await flow.sellAndDeliver(page, frappe, customer, [serial, `PR-${stamp}-L`]);
    await open(customer);
    await showDevices();
    await expect(devices().locator('#details')).toContainText(serial);

    await flow.openForm(page, 'Sales Invoice', invoice);
    await page.evaluate(() => {
      const w = window as any;
      w.frappe.model.open_mapped_doc({
        method: 'erpnext.accounts.doctype.sales_invoice.sales_invoice.make_sales_return', frm: w.cur_frm,
      });
    });
    await page.waitForFunction(() => (window as any).cur_frm?.doc?.is_return === 1);
    await page.waitForLoadState('networkidle');
    await flow.saveAndSubmit(page);

    await open(customer);
    await expect(devices()).not.toContainText(serial);
  });

  test('a device that was invoiced but not delivered yet is listed without serial number', async () => {
    const customer = `E2E Panel Undelivered ${stamp}`;
    await flow.createCustomer(page, frappe, customer);
    await flow.createInvoice(page, frappe, customer, [{ item_code: flow.ITEMS.package }, { item_code: flow.ITEMS.hearingAid, qty: 2 }]);
    await flow.saveAndSubmit(page);
    await open(customer);
    await showDevices();
    const rows = devices().locator('#details tbody tr');
    await expect(rows).toHaveCount(1); // one invoice line, quantity 2
    await expect(rows.first()).toContainText(flow.ITEMS.hearingAid);
    await expect(rows.first()).not.toContainText('MAT-DN');
  });

  test('a serial number containing markup should be shown as text', async () => {
    // Known bug: the device list inserts serial numbers as HTML. Remove this line once fixed.
    test.fail();
    const customer = `E2E Panel Markup ${stamp}`;
    await flow.sellAndDeliver(page, frappe, customer, [`<i id="injected-serial">S</i>${stamp}`, `PM-${stamp}-L`]);
    await open(customer);
    expect(await page.locator('#injected-serial').count()).toBe(0);
  });
});
