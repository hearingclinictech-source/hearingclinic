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

  /** Try to submit; return the refusal the user is shown, or what they were told after it went through. */
  const submitAndRead = async (page: Page) => {
    const refusal = await page.evaluate(async () => {
      const w = window as any;
      const frm = w.cur_frm;
      const said: string[] = [];
      const original = w.frappe.msgprint;
      w.frappe.msgprint = (m: any, ...rest: any[]) => {
        said.push(typeof m === 'string' ? m : `${m?.title || ''} ${m?.message || ''}`);
        return original.call(w.frappe, m, ...rest);
      };
      try {
        if (frm.is_dirty()) await frm.save();
        await frm.save('Submit');
      } catch (e) {
        await new Promise((done) => setTimeout(done, 500));
        return said.join('\n') || String(e);
      } finally {
        w.frappe.msgprint = original;
      }
      return said.join('\n');
    });
    await page.waitForTimeout(1000);
    const shown = (await page.locator('.modal-dialog:visible .modal-body, .desk-alert:visible').allInnerTexts()).join('\n');
    return `${refusal}\n${shown}`;
  };

  const WARNING = /serial number missing/i;

  test('should refuse to submit when no hearing aid has a serial number', async ({ page }) => {
    await openDelivery(page, []);
    expect(await submitAndRead(page)).toMatch(WARNING);
    expect(await page.evaluate(() => (window as any).cur_frm.doc.docstatus)).toBe(0);
  });

  test('should refuse to submit when one of two hearing aids has no serial number', async ({ page }) => {
    await openDelivery(page, [serials[0], '']);
    expect(await submitAndRead(page)).toMatch(WARNING);
    expect(await page.evaluate(() => (window as any).cur_frm.doc.docstatus)).toBe(0);
  });

  test('should submit once every hearing aid has a serial number', async ({ page }) => {
    await openDelivery(page, serials);
    await flow.saveAndSubmit(page);
    expect(await activeSchedules(page)).toHaveLength(1);
  });

  test('should not let an invoice be cancelled once the devices are handed over', async ({ page }) => {
    const { invoice } = await flow.sellAndDeliver(page, frappe, customer, serials);
    expect(await cancel(page, 'Sales Invoice', invoice)).toContain('LinkExistsError');
  });

  test('should not deliver the same invoice twice', async ({ page }) => {
    const { invoice } = await flow.sellAndDeliver(page, frappe, customer, serials);
    const refusal = await page.evaluate(async (invoice) => {
      try {
        await (window as any).frappe.call(
          'hearingclinic.hearingclinic.api.delivery_note.create_delivery_note_from_invoice', { sales_invoice_name: invoice });
        return null;
      } catch (e: any) {
        (window as any).frappe.hide_msgprint(true);
        return String(e?.responseText || e);
      }
    }, invoice);
    expect(refusal, 'a second delivery note was created').toContain('already been delivered');
    expect(await activeSchedules(page)).toHaveLength(1);
  });

  test('should refuse a second delivery note made by hand for the same invoice', async ({ page }) => {
    const { invoice } = await flow.sellAndDeliver(page, frappe, customer, serials);
    const refusal = await page.evaluate(async ({ invoice, hearingAid }) => {
      const w = window as any;
      try {
        const inv = (await w.frappe.call('frappe.client.get', { doctype: 'Sales Invoice', name: invoice })).message;
        const hearingAids = inv.items.filter((row: any) => row.item_code === hearingAid);
        const made = {
          doctype: 'Delivery Note', customer: inv.customer, company: inv.company,
          items: hearingAids.map((row: any, i: number) => ({
            doctype: 'Delivery Note Item', item_code: row.item_code, qty: row.qty, uom: row.uom,
            against_sales_invoice: invoice, si_detail: row.name, custom_device_serial_number: `X-${i}`,
          })),
        };
        await w.frappe.call('frappe.client.insert', { doc: made });
        return null;
      } catch (e: any) {
        w.frappe.hide_msgprint(true);
        return String(e?.responseText || e);
      }
    }, { invoice, hearingAid: flow.ITEMS.hearingAid });
    expect(refusal, 'a second note was saved').toContain('already been delivered');
  });

  test('cancelling a delivery note should end its maintenance schedule', async ({ page }) => {
    const { deliveryNote } = await flow.sellAndDeliver(page, frappe, customer, serials);
    expect(await activeSchedules(page)).toHaveLength(1);
    expect(await cancel(page, 'Delivery Note', deliveryNote), 'cancel refused').toBeNull();
    expect(await activeSchedules(page), 'schedule still active after cancel').toHaveLength(0);
  });

  test('cancelling an extension invoice should end the extension schedule', async ({ page }) => {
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

  /** Save a document by hand, as staff could on a blank form. Returns null when saved, else the server's refusal. */
  const insertByHand = (page: Page, doc: object): Promise<string | null> =>
    page.evaluate(async (doc) => {
      const w = window as any;
      try {
        await w.frappe.call('frappe.client.insert', { doc });
        return null;
      } catch (e: any) {
        w.frappe.hide_msgprint(true);
        return String(e?.responseText || e);
      }
    }, doc);

  test('should refuse a warranty extension typed onto a delivery note', async ({ page }) => {
    await flow.sellAndDeliver(page, frappe, customer, serials);
    const refusal = await insertByHand(page, {
      doctype: 'Delivery Note', customer, items: [{ doctype: 'Delivery Note Item', item_code: 'WAR-EXT-0001', qty: 1 }],
    });
    expect(refusal, 'the extension was saved on a delivery note').toContain('cannot be put on a Delivery Note');
  });

  test('should refuse an invoice with an extension row that has no serial numbers or start date', async ({ page }) => {
    await flow.sellAndDeliver(page, frappe, customer, serials);
    const row = { doctype: 'Sales Invoice Item', item_code: 'WAR-EXT-0001', qty: 1, rate: 1000 };
    const invoice = { doctype: 'Sales Invoice', customer, is_pos: 0, posting_date: flow.addMonths(new Date().toISOString().slice(0, 10), 0) };
    expect(await insertByHand(page, { ...invoice, items: [row] }), 'saved without serials').toContain('needs its device serial numbers');
    expect(await insertByHand(page, { ...invoice, items: [{ ...row, custom_warranty_serial_number: serials.join(' | ') }] }),
      'saved without start date').toContain('needs its device serial numbers');
    expect(
      await insertByHand(page, { ...invoice, items: [{ ...row, custom_warranty_serial_number: serials.join(' | '),
        custom_extension_start_date: invoice.posting_date }] }),
      'a complete extension row was refused').toBeNull();
  });

  test('should refuse to submit a delivery note with hearing aids but no warranty item', async ({ page }) => {
    await flow.sellAndDeliver(page, frappe, customer, serials);
    const outcome = await page.evaluate(async ([customer, item, serial]) => {
      const w = (window as any);
      const frappe = w.frappe;
      try {
        const doc = { doctype: 'Delivery Note', customer,
          items: [{ doctype: 'Delivery Note Item', item_code: item, qty: 1, custom_device_serial_number: serial }] };
        const saved = (await frappe.call('frappe.client.insert', { doc })).message;
        await frappe.call('frappe.client.submit', { doc: saved });
        return { name: saved.name, refusal: null };
      } catch (e: any) {
        frappe.hide_msgprint(true);
        return { name: null, refusal: String(e?.responseText || e) };
      }
    }, [customer, flow.ITEMS.hearingAid, `${serials[0]}-X`]);
    expect(outcome.refusal, 'the delivery note was submitted without a warranty item').toContain('needs a warranty item');
    expect(outcome.refusal, 'the message does not name the standard warranty items').toContain('WAR-0001');
  });
});
