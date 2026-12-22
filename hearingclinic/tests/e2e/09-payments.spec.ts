import { test, expect, Page } from '@playwright/test';
import { FrappeHelper } from './helpers/frappe-helpers';
import * as flow from './helpers/sales-flow';

/** Paying an invoice in parts, cancelling a card payment, and two invoices waiting on one card. */
test.describe('Payments after the first one', () => {
  test.describe.configure({ mode: 'serial', timeout: 120000 });

  const customer = `Payments ${Date.now()}`;
  const API = 'hearingclinic.hearingclinic.doc_events.sales_invoice_partial_payment.';
  let page: Page;
  let frappe: FrappeHelper;
  let invoice: string; // RM 300, RM 100 paid in cash at the start

  /** Wait for the form's own save and reload, then close its messages. */
  const settle = async () => {
    await page.waitForTimeout(2000);
    await page.waitForLoadState('networkidle');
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

  const draft = async () => {
    await flow.createInvoice(page, frappe, customer, [{ item_code: flow.ITEMS.accessory }]);
    await frappe.saveForm();
  };

  /** A submitted invoice with RM 100 paid and RM 200 open. */
  const partPaid = async () => {
    await draft();
    await set('custom_partial_payment_amount', 100);
    await save();
    await flow.saveAndSubmit(page);
    await settle();
    return flow.docName(page);
  };

  const newCard = async (value: number) =>
    (await flow.insert(page, { doctype: 'Value Add Card', customer, amount_paid: value, card_value: value })).name as string;

  const apply = async (card: string) => {
    await flow.applyValueAddCardFromActions(page);
    await flow.chooseCardInDialog(page, card);
    await settle();
  };

  const SHORT = 'does not have enough balance';

  /** Submit a saved draft and return what the cashier was told. */
  const submit = async (name: string) => {
    await flow.openForm(page, 'Sales Invoice', name);
    await page.evaluate(() => (window as any).frappe.hide_msgprint(true));
    await flow.saveAndSubmit(page);
    await page.waitForTimeout(1000);
    const message = (await page.locator('.modal-dialog:visible .modal-body').allInnerTexts()).join('\n');
    await settle();
    return message;
  };

  const read = (name: string) => flow.getDoc(page, 'Sales Invoice', name);
  const readCard = (name: string) => flow.getDoc(page, 'Value Add Card', name);

  /** What the ledger still shows as owed. Cancelled entries are marked "delinked" and do not count. */
  const owed = async (name: string) => {
    const rows = await flow.getList(page, 'Payment Ledger Entry', { against_voucher_no: name }, ['amount', 'delinked']);
    expect(rows.length, 'nothing was posted to the ledger').toBeGreaterThan(0);
    return rows.filter((r) => !r.delinked).reduce((sum, r) => sum + r.amount, 0);
  };

  const paymentEntries = async (name: string) =>
    (await flow.getList(page, 'Payment Ledger Entry', { against_voucher_no: name, voucher_type: 'Payment Entry' }, ['voucher_no'])).length;

  /** Call "Record Final Payment" on the server, past the dialog's own checks. */
  const pay = (name: string, amount: number, mode: string, reference?: string): Promise<{ entry?: string; refused?: string }> =>
    page.evaluate(async ({ method, args }) => {
      const w = window as any;
      try {
        return { entry: (await w.frappe.call(method, args)).message };
      } catch (e: any) {
        w.frappe.hide_msgprint(true);
        return { refused: String(e?.responseText || e?.exception || e) };
      }
    }, {
      method: `${API}record_final_payment`,
      args: {
        invoice_name: name, payment_amount: amount, mode_of_payment: mode,
        ...(reference ? { reference_no: reference, reference_date: new Date().toISOString().slice(0, 10) } : {}),
      },
    });

  const finalPaymentButton = () =>
    page.evaluate(() => !!(window as any).cur_frm.custom_buttons['Record Final Payment']);

  /**
   * Actions > Record Final Payment, filled in and confirmed. A reference number is
   * given because without one even cash is refused (accepted behaviour, see the last test).
   */
  const payInDialog = async (amount: number) => {
    await flow.openForm(page, 'Sales Invoice', invoice);
    await page.getByRole('button', { name: 'Actions' }).filter({ visible: true }).first().click();
    await page.getByText('Record Final Payment', { exact: true }).filter({ visible: true }).click();
    await page.waitForFunction(() => !!(window as any).cur_dialog?.fields_dict?.payment_amount);
    await page.evaluate(async (amount) => {
      const d = (window as any).cur_dialog;
      await d.set_value('payment_amount', amount);
      await d.set_value('mode_of_payment', 'Cash');
      await d.set_value('reference_no', 'E2E');
      await d.set_value('reference_date', (window as any).frappe.datetime.get_today());
      (document.activeElement as HTMLElement | null)?.blur();
    }, amount);
    await page.locator('.modal-dialog:visible .btn-modal-primary').filter({ hasText: 'Record Payment' }).click();
  };

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(180000);
    page = await browser.newPage();
    frappe = new FrappeHelper(page);
    await frappe.login();
    await flow.createCustomer(page, frappe, customer);
  });

  test.afterAll(async () => {
    await page.close();
  });

  test('should leave the rest open after a part payment', async () => {
    invoice = await partPaid();
    const doc = await read(invoice);
    expect(doc.payments.map((p: any) => `${p.mode_of_payment}:${p.amount}`)).toEqual(['Cash:100']);
    expect(doc.paid_amount).toBe(100);
    expect(doc.outstanding_amount).toBe(200);
    expect(doc.status).toBe('Partly Paid');
    expect(await owed(invoice)).toBe(200);
    expect(await finalPaymentButton()).toBe(true);
  });

  test('should take a further payment that does not cover the rest', async () => {
    await payInDialog(50);
    await expect.poll(async () => (await read(invoice)).outstanding_amount).toBe(150);
    await settle();
    expect((await read(invoice)).status).toBe('Partly Paid');
    expect(await paymentEntries(invoice)).toBe(1);
    expect(await finalPaymentButton()).toBe(true);
  });

  test('should refuse more than is owed, in the dialog and on the server', async () => {
    await payInDialog(200);
    await expect(page.locator('.modal-dialog:visible', { hasText: 'cannot exceed outstanding amount' })).toBeVisible();
    expect((await pay(invoice, 200, 'Cash', 'E2E')).refused).toContain('cannot exceed outstanding');
    expect((await read(invoice)).outstanding_amount).toBe(150);
    expect(await paymentEntries(invoice)).toBe(1);
  });

  test('should close the invoice when the exact rest is paid', { tag: '@smoke' }, async () => {
    await payInDialog(150);
    await expect.poll(async () => (await read(invoice)).outstanding_amount).toBe(0);
    await settle();
    expect((await read(invoice)).status).toBe('Paid');
    expect(await owed(invoice)).toBe(0);
    const history = await page.evaluate(async ([method, name]) =>
      (await (window as any).frappe.call(method, { invoice_name: name })).message, [`${API}get_payment_history`, invoice]);
    expect(history.payments.map((p: any) => p.amount).sort((a: number, b: number) => a - b)).toEqual([50, 100, 150]);
    expect(history.total_paid).toBe(300);
  });

  test('should not take a payment on a paid invoice', async () => {
    await flow.openForm(page, 'Sales Invoice', invoice);
    expect(await finalPaymentButton()).toBe(false);
    expect((await pay(invoice, 10, 'Cash', 'E2E')).refused).toBeTruthy();
    expect(await paymentEntries(invoice)).toBe(2);
  });

  test('should take the rest of a card invoice in cash without touching the card', async () => {
    const card = await newCard(100);
    await draft();
    await apply(card);
    await set('pos_profile', 'Cash');
    await settle();
    await set('custom_partial_payment_amount', 50);
    await save();
    await flow.saveAndSubmit(page);
    await settle();
    const name = await flow.docName(page);
    expect((await read(name)).outstanding_amount).toBe(150);

    expect((await pay(name, 150, 'Cash', 'E2E')).refused).toBeUndefined();
    expect((await read(name)).status).toBe('Paid');
    expect(await owed(name)).toBe(0);
    expect((await readCard(card)).current_balance).toBe(0);
  });

  test('cancelling a card invoice should give the money back to the card', async () => {
    const card = await newCard(500);
    await draft();
    await apply(card);
    await flow.saveAndSubmit(page);
    await settle();
    const name = await flow.docName(page);
    expect((await readCard(card)).current_balance).toBe(200);

    await page.evaluate(async (name) => {
      await (window as any).frappe.call('frappe.client.cancel', { doctype: 'Sales Invoice', name });
    }, name);
    expect((await read(name)).docstatus).toBe(2);
    const after = await readCard(card);
    expect(after.current_balance).toBe(500);
    expect(after.status).toBe('Active');
    expect(after.card_transactions.filter((t: any) => t.sales_invoice === name)).toEqual([]);
    expect(await owed(name)).toBe(0);
  });

  test('two drafts on one card should never spend more than the card holds', async () => {
    const card = await newCard(400);
    const names: string[] = [];
    for (let i = 0; i < 2; i++) {
      await draft();
      await apply(card);
      names.push(await flow.docName(page));
    }
    const messages: string[] = [];
    for (const name of names) messages.push(await submit(name));
    expect(messages[0]).not.toContain(SHORT);
    expect(messages[1]).toContain(SHORT);
    expect((await read(names[1])).status).toBe('Partly Paid');
    // The balance is cut off at 0, so add up what was actually charged.
    const after = await readCard(card);
    const charged = after.card_transactions.filter((t: any) => t.transaction_type === 'Purchase')
      .reduce((sum: number, t: any) => sum + t.amount, 0);
    expect(charged).toBeLessThanOrEqual(400);
    expect(charged).toBe(400 - after.current_balance);
    // Each invoice shows as paid by card what was taken off the card for it, and owes the rest.
    for (const name of names) {
      const doc = await read(name);
      if (doc.docstatus !== 1) continue;
      const byCard = doc.payments.find((p: any) => p.mode_of_payment === 'Value Add Card')?.amount ?? 0;
      expect(after.card_transactions.find((t: any) => t.sales_invoice === name)?.amount ?? 0).toBe(byCard);
      expect(await owed(name)).toBe(doc.grand_total - doc.paid_amount);
    }
  });

  test('should warn and leave everything open when the card is empty by then', async () => {
    const card = await newCard(300);
    const names: string[] = [];
    for (let i = 0; i < 2; i++) {
      await draft();
      await apply(card);
      names.push(await flow.docName(page));
    }
    expect(await submit(names[0])).not.toContain(SHORT);
    expect(await submit(names[1])).toContain(SHORT);
    const second = await read(names[1]);
    expect(second.docstatus).toBe(1);
    expect(second.outstanding_amount).toBe(300);
    expect(second.payments).toEqual([]);
    expect((await readCard(card)).current_balance).toBe(0);
    await flow.openForm(page, 'Sales Invoice', names[1]);
    expect(await finalPaymentButton(), 'the rest cannot be collected').toBe(true);
  });

  test('should not offer or accept "Value Add Card" as a final payment', async () => {
    const name = await partPaid();
    await page.getByRole('button', { name: 'Actions' }).filter({ visible: true }).first().click();
    await page.getByText('Record Final Payment', { exact: true }).filter({ visible: true }).click();
    await page.waitForFunction(() => !!(window as any).cur_dialog?.fields_dict?.mode_of_payment);
    const offered: string[] = await page.evaluate(async () => {
      const w = window as any;
      const field = w.cur_dialog.fields_dict.mode_of_payment;
      const query = (field.df.get_query || field.get_query)();
      const r = await w.frappe.call('frappe.desk.search.search_link', {
        doctype: 'Mode of Payment', txt: '', filters: query.filters, page_length: 50,
      });
      w.cur_dialog.hide();
      return r.message.map((m: any) => m.value);
    });
    expect(offered).toContain('Cash');
    expect(offered).not.toContain('Value Add Card');

    expect((await pay(name, 200, 'Value Add Card', 'E2E')).refused).toContain('cannot be used for a final payment');
    expect((await read(name)).outstanding_amount).toBe(200);
    expect(await paymentEntries(name)).toBe(0);
  });

  test('should take any final payment as a bank payment: reference number needed, booked to the bank account (accepted as is)', async () => {
    // Accepted behaviour (decided 2026-12-21, not to be changed): Record Final Payment is always set up
    // for the bank account, whatever mode is chosen, so even cash needs a reference number.
    const name = await partPaid();
    const { company } = await read(name);
    const cash = (await flow.getDoc(page, 'Mode of Payment', 'Cash')).accounts
      .find((a: any) => a.company === company).default_account;
    expect((await pay(name, 200, 'Cash')).refused, 'cash without a reference number').toMatch(/reference/i);
    const { entry, refused } = await pay(name, 200, 'Cash', 'E2E-CASH');
    expect(refused, 'cash with a reference number').toBeUndefined();
    expect((await flow.getDoc(page, 'Payment Entry', entry!)).paid_to).not.toBe(cash);
  });
});
