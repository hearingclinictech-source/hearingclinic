import { test, expect, Page } from '@playwright/test';
import { FrappeHelper } from './helpers/frappe-helpers';
import * as flow from './helpers/sales-flow';

/** Value Add Card on a Sales Invoice: which cards are offered, what is paid how, and what the ledger shows. */
test.describe('Value Add Card dialog', () => {
  test.describe.configure({ mode: 'serial', timeout: 120000 });

  const stamp = Date.now();
  const customer = `VAC Dialog ${stamp}`;
  const other = `VAC Other ${stamp}`;
  let page: Page;
  let frappe: FrappeHelper;
  let card: string;
  let usedUpCard: string;
  let otherCard: string;
  let paidByCard: string;

  const newCard = async (owner: string, value = 1600) =>
    (await flow.insert(page, { doctype: 'Value Add Card', customer: owner, amount_paid: 1000, card_value: value })).name;

  /** Card names the open dialog offers, using the dialog's own query. */
  const offered = (): Promise<string[]> =>
    flow.waitForCardDialog(page).then(() => page.evaluate(async () => {
      const w = window as any;
      const field = w.cur_dialog.fields_dict.value_add_card;
      const query = (field.df.get_query || field.get_query)();
      const r = await w.frappe.call('frappe.desk.search.search_link', {
        doctype: 'Value Add Card', txt: '', filters: query.filters, page_length: 50,
      });
      return r.message.map((m: any) => m.value);
    }));

  const startInvoice = async () => {
    await flow.createInvoice(page, frappe, customer, [{ item_code: flow.ITEMS.accessory }]);
    await frappe.saveForm();
  };

  /** Wait for the form's own save after a card change, then close its messages. */
  const settle = async () => {
    await page.waitForTimeout(2000);
    await page.waitForLoadState('networkidle');
    await page.waitForFunction(() => !(window as any).cur_frm.is_dirty());
    await page.evaluate(() => (window as any).frappe.hide_msgprint(true));
  };

  const set = async (field: string, value: string | number) => {
    await page.evaluate(async ([f, v]) => {
      const w = window as any;
      await w.cur_frm.set_value(f, v);
      await new Promise((done) => w.frappe.after_ajax(done));
    }, [field, value] as const);
  };

  const save = async () => {
    await page.evaluate(() => (window as any).cur_frm.save());
    await settle();
  };

  const apply = async (name: string) => {
    await flow.applyValueAddCardFromActions(page);
    await flow.chooseCardInDialog(page, name);
    await settle();
  };

  /** Payments as the form on screen shows them. */
  const onScreen = (): Promise<string[]> =>
    page.evaluate(() => (window as any).cur_frm.doc.payments.map((p: any) => `${p.mode_of_payment}:${p.amount}`).sort());

  const saved = async () => flow.getDoc(page, 'Sales Invoice', await flow.docName(page));

  /** What the ledger still shows as owed on an invoice. */
  const owed = async (invoice: string) => {
    const rows = await flow.getList(page, 'Payment Ledger Entry', { against_voucher_no: invoice, delinked: 0 }, ['amount']);
    expect(rows.length, 'nothing was posted to the ledger').toBeGreaterThan(0);
    return rows.reduce((sum, r) => sum + r.amount, 0);
  };

  const balance = async (name: string) => (await flow.getDoc(page, 'Value Add Card', name)).current_balance;

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(180000);
    page = await browser.newPage();
    frappe = new FrappeHelper(page);
    await frappe.login();
    await flow.createCustomer(page, frappe, customer);
    await flow.createCustomer(page, frappe, other);
    card = await newCard(customer);
    usedUpCard = await newCard(customer);
    otherCard = await newCard(other);
    await page.evaluate(async (name) => {
      await (window as any).frappe.call('frappe.client.set_value', {
        doctype: 'Value Add Card', name, fieldname: { current_balance: 0, status: 'Fully Used' },
      });
    }, usedUpCard);
  });

  test.afterAll(async () => {
    await page.close();
  });

  test('should offer only this customer\'s cards that still have a balance', async () => {
    await startInvoice();
    await flow.applyValueAddCardFromActions(page);
    await expect(page.locator('.modal-dialog:visible .modal-title')).toContainText('Value Add Card');
    const cards = await offered();
    expect(cards).toContain(card);
    expect(cards).not.toContain(usedUpCard);
    expect(cards).not.toContain(otherCard);
  });

  test('card covers everything: no other payment, also after picking a POS Profile', async () => {
    await flow.chooseCardInDialog(page, card);
    await settle();
    expect(await onScreen()).toEqual(['Value Add Card:300']);

    await set('pos_profile', '');
    await set('is_pos', 1);
    await set('pos_profile', 'Cash');
    await settle();
    expect(await onScreen()).toEqual(['Value Add Card:300']);

    await flow.saveAndSubmit(page);
    const invoice = await saved();
    expect(invoice.paid_amount).toBe(300);
    expect(invoice.change_amount).toBe(0);
    expect(invoice.status).toBe('Paid');
    expect(await owed(invoice.name)).toBe(0);
    expect(await balance(card)).toBe(1300);
    paidByCard = invoice.name;
  });

  test('a return puts the money back on the card', async () => {
    await page.evaluate(() => {
      const w = window as any;
      w.frappe.model.open_mapped_doc({
        method: 'erpnext.accounts.doctype.sales_invoice.sales_invoice.make_sales_return',
        frm: w.cur_frm,
      });
    });
    await page.waitForFunction(() => (window as any).cur_frm?.doc?.is_return === 1);
    await page.waitForLoadState('networkidle');
    await flow.saveAndSubmit(page);
    expect(await balance(card)).toBe(1600);
    expect(await owed(paidByCard)).toBe(0);
  });

  test('card covers part: the rest is on screen before submit', async () => {
    const small = await newCard(customer, 100);
    await startInvoice();
    await apply(small);
    await set('pos_profile', 'Cash');
    await settle();
    expect(await onScreen()).toEqual(['Cash:200', 'Value Add Card:100']);

    await flow.saveAndSubmit(page);
    const invoice = await saved();
    expect(invoice.status).toBe('Paid');
    expect(invoice.change_amount).toBe(0);
    expect(await owed(invoice.name)).toBe(0);
    expect(await balance(small)).toBe(0);
  });

  test('paying less than the rest leaves the difference outstanding', async () => {
    const small = await newCard(customer, 100);
    await startInvoice();
    await apply(small);
    await set('pos_profile', 'Cash');
    await settle();
    await set('custom_partial_payment_amount', 50);
    await save();
    expect(await onScreen()).toEqual(['Cash:50', 'Value Add Card:100']);

    await flow.saveAndSubmit(page);
    const invoice = await saved();
    expect(invoice.outstanding_amount).toBe(150);
    expect(await owed(invoice.name)).toBe(150);
  });

  test('the card payment follows a change of items', async () => {
    await startInvoice();
    await apply(card);
    await flow.setItems(page, [{ item_code: flow.ITEMS.accessory, qty: 2 }]);
    await save();
    expect(await onScreen()).toEqual(['Value Add Card:600']);
  });

  test('Remove Value Add Card clears card and payment and leaves the balance', async () => {
    await startInvoice();
    await apply(card);
    await page.getByRole('button', { name: 'Actions' }).filter({ visible: true }).first().click();
    await page.getByText('Remove Value Add Card', { exact: true }).filter({ visible: true }).click();
    await settle();
    const invoice = await saved();
    expect(invoice.value_add_card || '').toBe('');
    expect(invoice.payments).toHaveLength(0);
    expect(invoice.card_amount_used).toBe(0);
    expect(await balance(card)).toBe(1600);
  });

  test('should refuse another customer\'s card on the server', async () => {
    await startInvoice();
    // Straight to the server, so no client script can change the form in between.
    const accepted = await page.evaluate(async (card) => {
      const w = window as any;
      try {
        await w.frappe.call('frappe.client.set_value', {
          doctype: 'Sales Invoice', name: w.cur_frm.docname, fieldname: 'value_add_card', value: card,
        });
        return true;
      } catch (e) {
        return false;
      }
    }, otherCard);
    expect(accepted, 'a draft invoice was saved with another customer\'s card').toBe(false);
  });

  test('should show the applied card in a read-only field', async () => {
    const readOnly = await page.evaluate(() => (window as any).cur_frm.get_field('value_add_card').df.read_only);
    expect(readOnly).toBeTruthy();
  });
});
