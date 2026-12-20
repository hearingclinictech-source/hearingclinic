import { test, expect, Page } from '@playwright/test';
import { FrappeHelper } from './helpers/frappe-helpers';
import * as flow from './helpers/sales-flow';

/**
 * Handing over devices when something is missing or has to be undone.
 * Each test makes its own sale, so they do not depend on each other.
 */
test.describe('Device handover exceptions', () => {
  test.describe.configure({ timeout: 180000 });

  let frappe: FrappeHelper;
  let customer: string;
  let serials: string[];

  test.beforeEach(async ({ page }) => {
    frappe = new FrappeHelper(page);
    await frappe.login();
    const stamp = Date.now();
    customer = `E2E Handover ${stamp}`;
    serials = [`HO-${stamp}-R`, `HO-${stamp}-L`];
  });

  /** Schedules that are still in force. */
  const activeSchedules = (page: Page) =>
    flow.getList(page, 'Maintenance Schedule', { customer, docstatus: 1 }, ['name', 'custom_device_serial_number']);

  const cancel = (page: Page, doctype: string, name: string): Promise<string | null> =>
    page.evaluate(async ([doctype, name]) => {
      try {
        await (window as any).frappe.call('frappe.client.cancel', { doctype, name });
        return null;
      } catch (e: any) {
        (window as any).frappe.hide_msgprint(true);
        return String(e?.responseText || e);
      }
    }, [doctype, name]);

  /** A package and two hearing aids, invoiced, with the delivery note open and not yet submitted. */
  const openDelivery = async (page: Page, given: string[]) => {
    await flow.createCustomer(page, frappe, customer);
    await flow.createInvoice(page, frappe, customer, [
      { item_code: flow.ITEMS.package },
      { item_code: flow.ITEMS.hearingAid, qty: 1 },
      { item_code: flow.ITEMS.hearingAid, qty: 1 },
    ]);
    await flow.saveAndSubmit(page);
    await flow.makeDeliveryNote(page, await flow.docName(page));
    if (given.length) await flow.addSerialNumbers(page, given);
    await page.evaluate(() => (window as any).frappe.hide_msgprint(true));
  };

  /** Submit and return everything the user was told. */
  const submitAndRead = async (page: Page) => {
    await flow.saveAndSubmit(page);
    await page.waitForTimeout(1500);
    return (await page.locator('.modal-dialog:visible .modal-body, .desk-alert:visible').allInnerTexts()).join('\n');
  };

  const WARNING = /serial numbers? (is |are )?(missing|found)|without a serial number/i;

  test('should warn when no hearing aid has a serial number', async ({ page }) => {
    // Known bug: the note is submitted, no schedule is made and nothing says so.
    // Remove this line once fixed.
    test.fail();
    await openDelivery(page, []);
    expect(await submitAndRead(page)).toMatch(WARNING);
  });

  test('should warn when one of two hearing aids has no serial number', async ({ page }) => {
    // Known bug: the schedule silently covers one device only. Remove this line once fixed.
    test.fail();
    await openDelivery(page, [serials[0], '']);
    expect(await submitAndRead(page)).toMatch(WARNING);
  });

  test('should not let an invoice be cancelled once the devices are handed over', async ({ page }) => {
    const { invoice } = await flow.sellAndDeliver(page, frappe, customer, serials);
    expect(await cancel(page, 'Sales Invoice', invoice)).toContain('LinkExistsError');
  });

  test('should not deliver the same invoice twice', async ({ page }) => {
    // Known bug: a second note with all the items again is accepted. Remove this line once fixed.
    test.fail();
    const { invoice } = await flow.sellAndDeliver(page, frappe, customer, serials);
    await flow.makeDeliveryNote(page, invoice);
    await flow.addSerialNumbers(page, serials);
    const accepted = await page.evaluate(async () => {
      try {
        await (window as any).cur_frm.save('Submit');
      } catch (e) {
        return false;
      }
      return (window as any).cur_frm.doc.docstatus === 1;
    });
    expect(accepted, 'a second delivery note for the same invoice was submitted').toBe(false);
    expect(await activeSchedules(page)).toHaveLength(1);
  });

  test('cancelling a delivery note should end its maintenance schedule', async ({ page }) => {
    // Known bug: the schedule stays, and delivering again adds a second one. Remove this line once fixed.
    test.fail();
    const { deliveryNote } = await flow.sellAndDeliver(page, frappe, customer, serials);
    expect(await activeSchedules(page)).toHaveLength(1);
    expect(await cancel(page, 'Delivery Note', deliveryNote), 'cancel refused').toBeNull();
    expect(await activeSchedules(page), 'schedule still active after cancel').toHaveLength(0);
  });

  test('cancelling an extension invoice should end the extension schedule', async ({ page }) => {
    // Known bug: the extension schedule stays although the sale is cancelled. Remove this line once fixed.
    test.fail();
    const { postingDate } = await flow.sellAndDeliver(page, frappe, customer, serials);
    const [original] = await activeSchedules(page);
    const draft: any = await page.evaluate(async (args) => (await (window as any).frappe.call(
      'hearingclinic.hearingclinic.api.warranty_extension.create_extension_sales_invoice', args)).message, {
      maintenance_schedule: original.name, warranty_months: 12, start_from_today: 0, create_draft: 1,
      last_scheduled_date: flow.addMonths(postingDate, 48), serial_numbers: serials.join(' | '), customer,
    });
    await flow.openForm(page, 'Sales Invoice', draft.sales_invoice);
    await page.evaluate(async () => {
      const w = window as any;
      await w.cur_frm.set_value('pos_profile', 'Cash');
      await new Promise((done) => w.frappe.after_ajax(done));
    });
    await flow.saveAndSubmit(page);
    expect(await activeSchedules(page)).toHaveLength(2);

    expect(await cancel(page, 'Sales Invoice', draft.sales_invoice), 'cancel refused').toBeNull();
    expect((await activeSchedules(page)).map((s) => s.name), 'extension still active').toEqual([original.name]);
  });
});
