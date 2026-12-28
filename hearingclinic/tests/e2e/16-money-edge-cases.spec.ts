import { test, expect, Page } from '@playwright/test';
import { FrappeHelper } from './helpers/frappe-helpers';
import * as flow from './helpers/sales-flow';

/** Returns, cancellations, cards that are no longer valid, and what the printed invoice says. */
test.describe('Money edge cases', () => {
  test.describe.configure({ timeout: 180000 });

  let page: Page;
  let frappe: FrappeHelper;
  let customer: string;
  const FINAL = 'hearingclinic.hearingclinic.doc_events.sales_invoice_partial_payment.record_final_payment';

  test.beforeEach(async ({ page: p }) => {
    page = p;
    frappe = new FrappeHelper(page);
    await frappe.login();
    customer = `E2E Money ${Date.now()}`;
    await flow.createCustomer(page, frappe, customer);
  });

  const call = (method: string, args: object): Promise<{ ok: boolean; message: any; said: string }> =>
    page.evaluate(async ([method, args]) => {
      const w = window as any;
      try {
        return { ok: true, message: (await w.frappe.call(method as string, args as object)).message, said: '' };
      } catch (e: any) {
        w.frappe.hide_msgprint(true);
        return { ok: false, message: null, said: String(e?.responseText || e?._server_messages || JSON.stringify(e)) };
      }
    }, [method, args] as const);

  const settle = async () => {
    await page.waitForTimeout(2000);
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => (window as any).frappe.hide_msgprint(true));
  };

  /** An RM 300 invoice with RM 100 paid, submitted. */
  const partPaid = async () => {
    await flow.createInvoice(page, frappe, customer, [{ item_code: flow.ITEMS.accessory }]);
    await page.evaluate(async () => (window as any).cur_frm.set_value('custom_partial_payment_amount', 100));
    await flow.saveAndSubmit(page);
    return flow.docName(page);
  };

  test('a partial return of a card invoice is refused (a full return works, see spec 07)', async () => {
    const card = (await flow.insert(page, { doctype: 'Value Add Card', customer, amount_paid: 800, card_value: 800 })).name;
    await flow.createInvoice(page, frappe, customer, [{ item_code: flow.ITEMS.accessory, qty: 2 }]);
    await frappe.saveForm();
    await flow.applyValueAddCardFromActions(page);
    await flow.chooseCardInDialog(page, card);
    await settle();
    await flow.saveAndSubmit(page);
    const invoice = await flow.docName(page);

    const made = await call('erpnext.accounts.doctype.sales_invoice.sales_invoice.make_sales_return', { source_name: invoice });
    const doc = made.message;
    doc.items[0].qty = -1;
    doc.items[0].stock_qty = -1;
    doc.items[0].amount = -300;
    doc.payments = doc.payments.map((p: any) => ({ ...p, amount: -300 }));
    const partial = await call('frappe.client.insert', { doc });
    expect(partial.ok, 'a partial return was accepted').toBe(false);
    expect(partial.said).toContain('refund amount mismatch');
    expect((await flow.getDoc(page, 'Value Add Card', card)).current_balance).toBe(200);
  });

  test('cancelling an invoice that had a final payment leaves the payment as credit', async () => {
    const invoice = await partPaid();
    const paid = await call(FINAL, {
      invoice_name: invoice, payment_amount: 200, mode_of_payment: 'Cash',
      reference_no: 'E2E', reference_date: new Date().toISOString().slice(0, 10),
    });
    expect(paid.ok).toBe(true);

    expect((await call('frappe.client.cancel', { doctype: 'Sales Invoice', name: invoice })).ok).toBe(true);
    const entry = await flow.getDoc(page, 'Payment Entry', paid.message);
    expect(entry.docstatus, 'the payment entry was cancelled with the invoice').toBe(1);
    expect(entry.unallocated_amount, 'the money is not on the customer\'s account').toBe(200);
    expect(entry.references).toEqual([]);
  });

  test('a card that was cancelled cannot pay an invoice', async () => {
    const dead = (await flow.insert(page, { doctype: 'Value Add Card', customer, amount_paid: 100, card_value: 160 })).name;
    await call('frappe.client.set_value', { doctype: 'Value Add Card', name: dead, fieldname: 'status', value: 'Cancelled' });
    await flow.createInvoice(page, frappe, customer, [{ item_code: flow.ITEMS.accessory }]);
    await frappe.saveForm();
    const invoice = await flow.docName(page);
    // Straight to the server: the form does not offer a cancelled card
    const set = await call('frappe.client.set_value', { doctype: 'Sales Invoice', name: invoice, fieldname: 'value_add_card', value: dead });
    expect(set.ok, 'the cancelled card was accepted').toBe(false);
    expect(set.said).toContain('is cancelled');
    const doc = await flow.getDoc(page, 'Sales Invoice', invoice);
    expect(doc.value_add_card || '').toBe('');
    expect(doc.card_amount_used).toBe(0);
    const card = await flow.getDoc(page, 'Value Add Card', dead);
    expect([card.status, card.current_balance]).toEqual(['Cancelled', 160]);
  });

  test('the printed invoice shows what was paid and what is still open', async () => {
    const invoice = await partPaid();
    for (const format of ['HC Sales Invoice', 'HC POS Invoice']) {
      const printed = await call('frappe.www.printview.get_html_and_style', { doc: 'Sales Invoice', name: invoice, print_format: format });
      expect(printed.ok, `${format} could not be printed`).toBe(true);
      const html: string = printed.message.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
      expect(html).toContain(customer);
      for (const amount of ['100.00', '200.00', '300.00']) expect(html, `${format} lacks ${amount}`).toContain(amount);
      expect(html).toMatch(/Outstanding|Balance/);
    }
  });
});
