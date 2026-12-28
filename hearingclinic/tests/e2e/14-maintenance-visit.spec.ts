import { test, expect, Page } from '@playwright/test';
import { FrappeHelper } from './helpers/frappe-helpers';
import * as flow from './helpers/sales-flow';

/** Maintenance Visit > Get Items From > Delivery Note. */
test.describe('Maintenance Visit', () => {
  test.describe.configure({ mode: 'serial', timeout: 180000 });

  const stamp = Date.now();
  const customer = `E2E Visit ${stamp}`;
  const stranger = `E2E Visit Other ${stamp}`;
  let page: Page;
  let mine: string;
  let theirs: string;

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(240000);
    page = await browser.newPage();
    const frappe = new FrappeHelper(page);
    await frappe.login();
    mine = (await flow.sellAndDeliver(page, frappe, customer, [`MV-${stamp}-R`, `MV-${stamp}-L`])).deliveryNote;
    theirs = (await flow.sellAndDeliver(page, frappe, stranger, [`MO-${stamp}-R`, `MO-${stamp}-L`])).deliveryNote;
    await frappe.createNewDoc('Maintenance Visit', true);
    await flow.waitForForm(page, 'Maintenance Visit');
    await page.evaluate(async (customer) => {
      const w = window as any;
      await w.cur_frm.set_value('customer', customer);
      await new Promise((done) => w.frappe.after_ajax(done));
    }, customer);
    await page.waitForTimeout(1500);
  });

  test.afterAll(async () => {
    await page.close();
  });

  const openDialog = async () => {
    await page.getByRole('button', { name: 'Get Items From' }).filter({ visible: true }).first().click();
    await page.getByText('Delivery Note', { exact: true }).filter({ visible: true }).click();
    await page.waitForFunction(() => !!(window as any).cur_dialog?.fields_dict?.delivery_note);
  };

  test('should offer Delivery Note as the only source', async () => {
    expect(await page.evaluate(() => Object.keys((window as any).cur_frm.custom_buttons))).toEqual(['Delivery Note']);
  });

  test('should offer only this customer\'s submitted delivery notes', async () => {
    await openDialog();
    const offered: string[] = await page.evaluate(async () => {
      const w = window as any;
      const query = w.cur_dialog.fields_dict.delivery_note.df.get_query();
      const r = await w.frappe.call('frappe.desk.search.search_link', {
        doctype: 'Delivery Note', txt: '', filters: query.filters, page_length: 50,
      });
      return r.message.map((m: any) => m.value);
    });
    expect(offered).toContain(mine);
    expect(offered).not.toContain(theirs);
  });

  test('should copy the items of the delivery note into the visit', async () => {
    await page.evaluate(async (dn) => {
      await (window as any).cur_dialog.set_value('delivery_note', dn);
      (document.activeElement as HTMLElement | null)?.blur();
    }, mine);
    await page.locator('.modal-dialog:visible .btn-modal-primary').click();
    await expect.poll(() => page.evaluate(() => (window as any).cur_frm.doc.purposes.length)).toBe(3);
    const items = await page.evaluate(() => (window as any).cur_frm.doc.purposes.map((p: any) => p.item_code).sort());
    expect(items).toEqual(['HA-RES-008', 'HA-RES-008', 'WAR-0002']);
  });
});
