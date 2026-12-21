import { test, expect, Page } from '@playwright/test';
import { FrappeHelper } from './helpers/frappe-helpers';
import * as flow from './helpers/sales-flow';

/** The POS Profile on a Sales Invoice decides how the customer pays. */
test.describe('POS Profile on the Sales Invoice', () => {
  test.describe.configure({ mode: 'serial', timeout: 120000 });

  const stamp = Date.now();
  const customer = `E2E Pos ${stamp}`;
  let page: Page;
  let frappe: FrappeHelper;

  const payments = (): Promise<string[]> =>
    page.evaluate(() => (window as any).cur_frm.doc.payments.map((r: any) => r.mode_of_payment));

  const choose = async (profile: string) => {
    await page.evaluate(async (profile) => {
      const w = window as any;
      await w.cur_frm.set_value('is_pos', 1);
      await w.cur_frm.set_value('pos_profile', profile);
      await new Promise((done) => w.frappe.after_ajax(done));
    }, profile);
    await page.waitForTimeout(1500);
  };

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    frappe = new FrappeHelper(page);
    await frappe.login();
    await flow.createCustomer(page, frappe, customer);
  });

  test.afterAll(async () => {
    await page.close();
  });

  test('a new invoice has no POS Profile chosen for the user', async () => {
    await frappe.createNewDoc('Sales Invoice', true);
    await flow.waitForForm(page, 'Sales Invoice');
    await page.waitForTimeout(3000);
    const state = await page.evaluate(() => {
      const frm = (window as any).cur_frm;
      return { profile: frm.doc.pos_profile, payments: frm.doc.payments.length, required: frm.get_field('pos_profile').df.reqd };
    });
    expect(state.profile).toBeFalsy();
    expect(state.payments).toBe(0);
    expect(state.required, 'the POS Profile has to be chosen').toBe(1);
  });

  for (const [profile, mode] of [['Cash', 'Cash'], ['Credit Card', 'Credit Card'], ['DuitNow QR', 'DuitNow QR'], ['Bank Transfer', 'Bank Transfer']]) {
    test(`choosing "${profile}" sets the payment method "${mode}" with its account`, async () => {
      await page.evaluate(async (customer) => {
        const w = window as any;
        await w.cur_frm.set_value('customer', customer);
        await new Promise((done) => w.frappe.after_ajax(done));
      }, customer);
      await choose(profile);
      expect(await payments()).toEqual([mode]);
      const account = await page.evaluate(() => (window as any).cur_frm.doc.payments[0].account);
      expect(account, 'no account for the payment method').toBeTruthy();
    });
  }

  test('changing the POS Profile replaces the payment methods', async () => {
    await choose('Cash');
    await choose('Credit Card');
    expect(await payments()).toEqual(['Credit Card']);
  });

  test('each payment method is booked to the account set up for it', async () => {
    await choose('Cash');
    const row = await page.evaluate(() => (window as any).cur_frm.doc.payments[0]);
    const company: string = await page.evaluate(() => (window as any).cur_frm.doc.company);
    const mode = await flow.getDoc(page, 'Mode of Payment', 'Cash');
    expect(row.account).toBe(mode.accounts.find((a: any) => a.company === company).default_account);
  });

  /** Submit a sale paid with the given profile, then open its return. */
  const startReturn = async (profile: string) => {
    await flow.createInvoice(page, frappe, customer, [{ item_code: flow.ITEMS.accessory }]);
    await choose(profile);
    await flow.saveAndSubmit(page);
    await page.evaluate(() => {
      const w = window as any;
      w.frappe.model.open_mapped_doc({
        method: 'erpnext.accounts.doctype.sales_invoice.sales_invoice.make_sales_return', frm: w.cur_frm,
      });
    });
    await page.waitForFunction(() => (window as any).cur_frm?.doc?.is_return === 1);
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(1500);
  };

  for (const [profile, mode] of [['Cash', 'Cash'], ['Credit Card', 'Credit Card']]) {
    test(`a return of a "${profile}" sale is refunded by ${mode}, from the same account`, async () => {
      await startReturn(profile);
      expect(await payments()).toEqual([mode]);
      await flow.saveAndSubmit(page);
      const ret = await flow.getDoc(page, 'Sales Invoice', await flow.docName(page));
      const sale = await flow.getDoc(page, 'Sales Invoice', ret.return_against);
      expect(ret.payments.map((p: any) => [p.mode_of_payment, p.account, p.amount])).toEqual(
        sale.payments.map((p: any) => [p.mode_of_payment, p.account, -p.amount]));
      expect(ret.status).toBe('Return');
    });
  }

  test('a return invoice should have no POS Profile and it cannot be chosen', async () => {
    // Known bug: the script meant to clear the profile does not; the return shows an unrelated profile
    // (the refund itself is right). Remove this line once fixed.
    test.fail();
    await startReturn('Cash');
    const state = await page.evaluate(() => {
      const frm = (window as any).cur_frm;
      const df = frm.get_field('pos_profile').df;
      return { profile: frm.doc.pos_profile, readOnly: df.read_only, required: df.reqd };
    });
    expect(state.profile, 'the return shows a POS Profile').toBeFalsy();
    expect(state.readOnly).toBeTruthy();
    expect(state.required).toBeFalsy();
  });
});
