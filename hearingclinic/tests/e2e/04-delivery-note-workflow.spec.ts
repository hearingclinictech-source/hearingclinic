import { test, expect, Page } from '@playwright/test';
import { FrappeHelper } from './helpers/frappe-helpers';
import * as flow from './helpers/sales-flow';

/** The clinic's Create > Delivery Note on a submitted Sales Invoice, through to the maintenance schedule. */
test.describe('Delivery Note from Sales Invoice', () => {
  test.describe.configure({ mode: 'serial' });

  const stamp = Date.now();
  const customer = `E2E Delivery ${stamp}`;
  const serials = [`DN-${stamp}-R`, `DN-${stamp}-L`];
  let page: Page;
  let sale: Awaited<ReturnType<typeof flow.sellAndDeliver>>;
  let invoice: any;
  let note: any;

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(180000);
    page = await browser.newPage();
    const frappe = new FrappeHelper(page);
    await frappe.login();
    sale = await flow.sellAndDeliver(page, frappe, customer, serials, [{ item_code: flow.ITEMS.accessory }]);
    invoice = await flow.getDoc(page, 'Sales Invoice', sale.invoice);
    note = await flow.getDoc(page, 'Delivery Note', sale.deliveryNote);
  });

  test.afterAll(async () => {
    await page.close();
  });

  test('should copy hearing aids and warranty only, linked to the invoice lines', async () => {
    expect(invoice.items.map((i: any) => i.item_code)).toContain(flow.ITEMS.accessory);
    expect(note.items.map((i: any) => i.item_group).sort()).toEqual(['Hearing Aids', 'Hearing Aids', 'Warranty']);
    const invoiceLines = invoice.items.map((i: any) => i.name);
    for (const item of note.items) {
      expect(item.against_sales_invoice).toBe(sale.invoice);
      expect(invoiceLines).toContain(item.si_detail);
    }
  });

  test('should keep serial number and ear for each hearing aid', async () => {
    const aids = note.items.filter((i: any) => i.item_code === flow.ITEMS.hearingAid);
    expect(aids.map((i: any) => [i.custom_device_serial_number, i.custom_for_ear])).toEqual([
      [serials[0], 'R'],
      [serials[1], 'L'],
    ]);
  });

  test('should submit and create one maintenance schedule for both devices', { tag: '@smoke' }, async () => {
    expect(note.docstatus).toBe(1);
    const found = await flow.getList(page, 'Maintenance Schedule', { customer }, ['custom_device_serial_number']);
    expect(found).toHaveLength(1);
    expect(found[0].custom_device_serial_number).toBe(serials.join(' | '));
  });
});
