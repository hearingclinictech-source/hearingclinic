/**
 * Sales Invoice -> Delivery Note -> Maintenance Schedule, shared by the specs.
 *
 * Rows are filled through the form's own model API instead of by typing into the
 * grid: it runs the same client scripts and server hooks, and does not depend on
 * how the grid renders its inputs.
 */
import { expect, Page } from '@playwright/test';
import { FrappeHelper } from './frappe-helpers';

/** Real items from the clinic's item master. */
export const ITEMS = {
  package: 'PACK-BRONZE', // priced, group "Packages"
  hearingAid: 'HA-RES-008', // group "Hearing Aids"
  accessory: 'ACC-0012', // priced at RM 300
};

export interface Row {
  item_code: string;
  qty?: number;
  [field: string]: string | number | undefined;
}

export async function waitForForm(page: Page, doctype: string) {
  await page.waitForFunction(
    (dt) => {
      const frm = (window as any).cur_frm;
      return !!frm && frm.doctype === dt && !!(window as any).locals?.[dt]?.[frm.docname];
    },
    doctype,
    { timeout: 30000 },
  );
  await page.waitForLoadState('networkidle');
}

/** Replace the items table with the given rows. */
export async function setItems(page: Page, rows: Row[]) {
  await page.evaluate(async (rows) => {
    const w = window as any;
    const frm = w.cur_frm;
    frm.clear_table('items');
    for (const { item_code, ...rest } of rows) {
      const row = frm.add_child('items');
      await w.frappe.model.set_value(row.doctype, row.name, 'item_code', item_code);
      await new Promise((done) => w.frappe.after_ajax(done));
      for (const [field, value] of Object.entries(rest)) {
        await w.frappe.model.set_value(row.doctype, row.name, field, value);
      }
    }
    frm.refresh_field('items');
    await new Promise((done) => w.frappe.after_ajax(done));
  }, rows);
}

export async function docName(page: Page): Promise<string> {
  return page.evaluate(() => (window as any).cur_frm.docname);
}

/** Save and submit the open form, failing with the server's message if it refuses. */
export async function saveAndSubmit(page: Page) {
  const error = await page.evaluate(async () => {
    const frm = (window as any).cur_frm;
    try {
      if (frm.is_dirty()) await frm.save();
      await frm.save('Submit');
    } catch (e) {
      return (window as any).msg_dialog?.body?.innerText || String(e);
    }
    return frm.doc.docstatus === 1 ? null : (window as any).msg_dialog?.body?.innerText || 'not submitted';
  });
  expect(error, 'submit failed').toBeNull();
}

export async function createInvoice(page: Page, frappe: FrappeHelper, customer: string, rows: Row[]) {
  await frappe.createNewDoc('Sales Invoice', true);
  await waitForForm(page, 'Sales Invoice');
  await page.evaluate(async (customer) => {
    const w = window as any;
    await w.cur_frm.set_value('customer', customer);
    await new Promise((done) => w.frappe.after_ajax(done));
    await w.cur_frm.set_value('pos_profile', 'Cash');
    await new Promise((done) => w.frappe.after_ajax(done));
    // Stock moves on the delivery note, not on the invoice.
    await w.cur_frm.set_value('update_stock', 0);
  }, customer);
  await setItems(page, rows);
}

export async function clickCreateDeliveryNote(page: Page) {
  await page.getByRole('button', { name: 'Create' }).filter({ visible: true }).first().click();
  await page.getByRole('link', { name: 'Delivery Note', exact: true }).filter({ visible: true }).click();
}

/**
 * Create > Delivery Note on a submitted invoice, then confirm. The invoice is
 * reopened first: after the programmatic submit in saveAndSubmit, ERPNext's
 * button of the same name would run instead of the app's, which a real click on
 * Submit does not do.
 */
export async function makeDeliveryNote(page: Page, invoice: string) {
  await openForm(page, 'Sales Invoice', invoice);
  await clickCreateDeliveryNote(page);
  await expect(page.locator('.modal-dialog:visible')).toContainText('Relevant Items');
  await page.locator('.modal-dialog:visible .btn-modal-primary').click();
  await waitForForm(page, 'Delivery Note');
  await page.keyboard.press('Escape'); // success message
}

/** Put a serial number and ear on the hearing aid rows of the open delivery note (right, then left). */
export async function addSerialNumbers(page: Page, serials: string[]) {
  await page.evaluate(
    async ({ serials, hearingAid }) => {
      const w = window as any;
      const rows = w.cur_frm.doc.items.filter((r: any) => r.item_code === hearingAid);
      for (const [i, row] of rows.entries()) {
        await w.frappe.model.set_value(row.doctype, row.name, 'custom_device_serial_number', serials[i]);
        await w.frappe.model.set_value(row.doctype, row.name, 'custom_for_ear', i ? 'L' : 'R');
      }
    },
    { serials, hearingAid: ITEMS.hearingAid },
  );
}

/** Ask the server through the logged-in session. */
export async function getList(page: Page, doctype: string, filters: object, fields: string[]): Promise<any[]> {
  return page.evaluate(
    async (args) => {
      const r = await (window as any).frappe.call('frappe.client.get_list', args);
      return r.message;
    },
    { doctype, filters, fields, limit_page_length: 0 },
  );
}

/** The button lives in the form's "Actions" group, which has to be opened first. */
export async function applyValueAddCardFromActions(page: Page) {
  await page.getByRole('button', { name: 'Actions' }).filter({ visible: true }).first().click();
  await page.getByText('Apply Value Add Card', { exact: true }).filter({ visible: true }).click();
}

/** Set the card on the open dialog (the autocomplete list covers Apply) and confirm. */
export async function waitForCardDialog(page: Page) {
  await page.waitForFunction(() => !!(window as any).cur_dialog?.fields_dict?.value_add_card);
}

export async function chooseCardInDialog(page: Page, card: string) {
  await waitForCardDialog(page);
  await page.evaluate(async (card) => {
    await (window as any).cur_dialog.set_value('value_add_card', card);
    (document.activeElement as HTMLElement | null)?.blur();
  }, card);
  await page.locator('.modal-dialog:visible .btn-modal-primary').click();
}

export async function createCustomer(page: Page, frappe: FrappeHelper, name: string) {
  await frappe.createNewDoc('Customer', true);
  await frappe.setFieldValue('customer_name', name);
  await frappe.selectFieldValue('gender', 'Female');
  await frappe.saveForm();
}

export async function openForm(page: Page, doctype: string, name: string) {
  await page.goto(`/app/${doctype.toLowerCase().replace(/ /g, '-')}/${encodeURIComponent(name)}`);
  await waitForForm(page, doctype);
}

export async function getDoc(page: Page, doctype: string, name: string): Promise<any> {
  return page.evaluate(async (args) => (await (window as any).frappe.call('frappe.client.get', args)).message, {
    doctype,
    name,
  });
}

export async function insert(page: Page, doc: object): Promise<any> {
  return page.evaluate(async (doc) => (await (window as any).frappe.call('frappe.client.insert', { doc })).message, doc);
}

/**
 * The clinic's sale: a package and two hearing aids are invoiced, delivered with
 * serial numbers, which creates the maintenance schedule.
 */
export async function sellAndDeliver(
  page: Page,
  frappe: FrappeHelper,
  customer: string,
  serials: string[],
  extraRows: Row[] = [],
) {
  await createCustomer(page, frappe, customer);
  await createInvoice(page, frappe, customer, [
    { item_code: ITEMS.package }, // brings the warranty item with it
    ...serials.map(() => ({ item_code: ITEMS.hearingAid, qty: 1 })),
    ...extraRows,
  ]);
  await saveAndSubmit(page);
  const invoice = await docName(page);
  await makeDeliveryNote(page, invoice);
  await addSerialNumbers(page, serials);
  await saveAndSubmit(page);
  const deliveryNote = await docName(page);
  const postingDate: string = await page.evaluate(() => (window as any).cur_frm.doc.posting_date);
  return { invoice, deliveryNote, postingDate };
}

export function addMonths(date: string, months: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, last))).toISOString().slice(0, 10);
}
