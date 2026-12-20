import { test, expect, Page } from '@playwright/test';
import { FrappeHelper } from './helpers/frappe-helpers';
import * as flow from './helpers/sales-flow';

/**
 * Warranty extension: Maintenance Schedule > Actions > Create Warranty Extension
 * makes a draft Sales Invoice; submitting it creates a new schedule.
 */
test.describe('Warranty Extension', () => {
  test.describe.configure({ mode: 'serial' });

  const stamp = Date.now();
  const customer = `E2E Extension ${stamp}`;
  const serials = [`EXT-${stamp}-R`, `EXT-${stamp}-L`];
  let page: Page;
  let original: any;
  let lastVisit: string;
  let invoice: any;

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(180000);
    page = await browser.newPage();
    const frappe = new FrappeHelper(page);
    await frappe.login();
    await flow.sellAndDeliver(page, frappe, customer, serials);
    const [found] = await flow.getList(page, 'Maintenance Schedule', { customer }, ['name']);
    original = await flow.getDoc(page, 'Maintenance Schedule', found.name);
    lastVisit = original.schedules.map((s: any) => s.scheduled_date).sort().pop();
  });

  test.afterAll(async () => {
    await page.close();
  });

  test('should create a draft extension invoice from the schedule', async () => {
    await flow.openForm(page, 'Maintenance Schedule', original.name);
    await page.getByRole('button', { name: 'Actions' }).filter({ visible: true }).first().click();
    await page.getByText('Create Warranty Extension', { exact: true }).filter({ visible: true }).click();
    await expect(page.locator('.modal-dialog:visible')).toContainText(serials[0]);
    await page.waitForFunction(() => !!(window as any).cur_dialog?.fields_dict?.warranty_duration);
    await page.evaluate(() => (window as any).cur_dialog.set_value('warranty_duration', '24'));
    await page.locator('.modal-dialog:visible .btn-modal-primary').click();

    await flow.waitForForm(page, 'Sales Invoice');
    await page.keyboard.press('Escape'); // "Warranty Extension Invoice Created"
    invoice = await flow.getDoc(page, 'Sales Invoice', await flow.docName(page));
    expect(invoice.docstatus).toBe(0);
    expect(invoice.customer).toBe(customer);
    expect(invoice.items).toHaveLength(1);
    expect(invoice.items[0].item_group).toBe('Warranty Extension');
    // Without an item price the invoice is RM 0 and the payment checks below prove nothing
    expect(invoice.grand_total, 'the extension item has no price').toBeGreaterThan(0);
    expect(invoice.items[0].custom_warranty_serial_number).toBe(serials.join(' | '));
    expect(invoice.items[0].custom_extension_start_date).toBe(lastVisit);
  });

  test('should create a schedule with 6-monthly visits when the invoice is submitted', async () => {
    // The draft arrives without a payment; the user picks how the customer paid.
    await page.keyboard.press('Escape');
    await page.evaluate(async () => {
      const w = window as any;
      await w.cur_frm.set_value('pos_profile', 'Cash');
      await new Promise((done) => w.frappe.after_ajax(done));
    });
    await flow.saveAndSubmit(page);
    const found = await flow.getList(page, 'Maintenance Schedule', { customer, name: ['!=', original.name] }, ['name']);
    expect(found, 'no extension schedule was created, see the Error Log').toHaveLength(1);
    const extension = await flow.getDoc(page, 'Maintenance Schedule', found[0].name);
    expect(extension.docstatus).toBe(1);
    expect(extension.custom_device_serial_number).toBe(serials.join(' | '));
    expect(extension.schedules.map((s: any) => s.scheduled_date)).toEqual(
      [6, 12, 18, 24].map((n) => flow.addMonths(lastVisit, n)),
    );
  });

  test('should leave the original schedule unchanged', async () => {
    const after = await flow.getDoc(page, 'Maintenance Schedule', original.name);
    expect(after.docstatus).toBe(1);
    expect(after.schedules.map((s: any) => s.scheduled_date)).toEqual(
      original.schedules.map((s: any) => s.scheduled_date),
    );
  });

  test('should also work with "Create Sales Invoice as Draft" unticked', async () => {
    // Known bug: the invoice is POS with no payment row, so submitting it on the server is refused.
    // Remove this line once that is fixed.
    test.fail();
    const result = await page.evaluate(async (args) => {
      const r = await (window as any).frappe.call(
        'hearingclinic.hearingclinic.api.warranty_extension.create_extension_sales_invoice', args,
      );
      return r.message;
    }, {
      maintenance_schedule: original.name, warranty_months: 12, start_from_today: 0, create_draft: 0,
      last_scheduled_date: lastVisit, serial_numbers: serials.join(' | '), customer,
    });
    expect(result.error).toBeUndefined();
    expect(result.success).toBe(true);
  });
});
