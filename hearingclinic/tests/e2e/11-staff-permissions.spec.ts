import { test, expect, Browser, BrowserContext, Page } from '@playwright/test';
import { randomBytes } from 'crypto';
import { FrappeHelper } from './helpers/frappe-helpers';
import * as flow from './helpers/sales-flow';

/**
 * What a member of staff (role "Hearing Clinic User" only) can and cannot do, and what
 * a login without any role cannot do. The other specs all run as Administrator.
 * The two users are made for the run, with a random password, and disabled afterwards.
 */
test.describe('Permissions', () => {
  test.describe.configure({ timeout: 180000 });

  const stamp = Date.now();
  const password = `E2e!${randomBytes(12).toString('hex')}`;
  const staffUser = `e2e-staff-${stamp}@example.com`;
  const outsider = `e2e-outsider-${stamp}@example.com`;
  let admin: Page;
  let staff: Page;
  let other: Page;
  const contexts: BrowserContext[] = [];

  const signIn = async (browser: Browser, user: string) => {
    const context = await browser.newContext();
    contexts.push(context);
    const page = await context.newPage();
    const response = await page.request.post('/api/method/login', { form: { usr: user, pwd: password } });
    expect(response.ok(), `${user} could not log in`).toBe(true);
    await page.goto('/app');
    return page;
  };

  test.beforeAll(async ({ browser }) => {
    test.setTimeout(180000);
    admin = await browser.newPage();
    await new FrappeHelper(admin).login();
    for (const [email, roles] of [[staffUser, ['Hearing Clinic User']], [outsider, []]] as const) {
      await flow.insert(admin, {
        doctype: 'User', email, first_name: email.split('@')[0], new_password: password,
        send_welcome_email: 0, roles: roles.map((role) => ({ role })),
      });
    }
    staff = await signIn(browser, staffUser);
    other = await signIn(browser, outsider);
  });

  test.afterAll(async () => {
    for (const name of [staffUser, outsider]) {
      await admin.evaluate(async (name) => {
        await (window as any).frappe.call('frappe.client.set_value', { doctype: 'User', name, fieldname: 'enabled', value: 0 });
      }, name);
    }
    await Promise.all([...contexts.map((c) => c.close()), admin.close()]);
  });

  /** Call the server as the given page's user; returns the answer, or why it was refused. */
  const call = async (page: Page, method: string, data: Record<string, string | number>) => {
    const csrf = await page.evaluate(() => (window as any).frappe?.csrf_token || '');
    const response = await page.request.post(`/api/method/${method}`, {
      form: data, headers: csrf ? { 'X-Frappe-CSRF-Token': csrf } : {},
    });
    const body = await response.json().catch(() => ({}));
    return { ok: response.ok(), status: response.status(), message: body.message, error: body.exc_type || '' };
  };

  const sell = async (name: string) => {
    const serials = [`ST-${Date.now()}-R`, `ST-${Date.now()}-L`];
    return { serials, ...(await flow.sellAndDeliver(staff, new FrappeHelper(staff), name, serials)) };
  };

  test('staff can register a customer, sell, deliver and get a maintenance schedule', async () => {
    const customer = `Staff Sale ${Date.now()}`;
    const { serials } = await sell(customer);
    const found = await flow.getList(staff, 'Maintenance Schedule', { customer }, ['custom_device_serial_number', 'docstatus']);
    expect(found).toEqual([{ custom_device_serial_number: serials.join(' | '), docstatus: 1 }]);
  });

  test('staff can sell a card and let the customer pay with it', async () => {
    const customer = `Staff Card ${Date.now()}`;
    const frappe = new FrappeHelper(staff);
    await flow.createCustomer(staff, frappe, customer);
    const card = (await flow.insert(staff, { doctype: 'Value Add Card', customer, amount_paid: 500, card_value: 800 })).name;
    await flow.createInvoice(staff, frappe, customer, [{ item_code: flow.ITEMS.accessory }]);
    await frappe.saveForm();
    await flow.applyValueAddCardFromActions(staff);
    await flow.chooseCardInDialog(staff, card);
    await staff.waitForTimeout(2000);
    await staff.waitForLoadState('networkidle');
    await staff.evaluate(() => (window as any).frappe.hide_msgprint(true));
    await flow.saveAndSubmit(staff);
    expect((await flow.getDoc(staff, 'Value Add Card', card)).current_balance).toBe(500);
  });

  /** RM 300 with RM 100 paid, made by the staff user. */
  const partPaid = async () => {
    const customer = `Staff Part ${Date.now()}`;
    const frappe = new FrappeHelper(staff);
    await flow.createCustomer(staff, frappe, customer);
    await flow.createInvoice(staff, frappe, customer, [{ item_code: flow.ITEMS.accessory }]);
    await staff.evaluate(async () => (window as any).cur_frm.set_value('custom_partial_payment_amount', 100));
    await flow.saveAndSubmit(staff);
    return flow.docName(staff);
  };

  test('staff can take a part payment', async () => {
    const invoice = await flow.getDoc(staff, 'Sales Invoice', await partPaid());
    expect(invoice.outstanding_amount).toBe(200);
    expect(invoice.status).toBe('Partly Paid');
  });

  test('staff can collect the rest with "Record Final Payment"', async () => {
    // Known bug: refused, because the role has no access to "Bank Account". Remove this line once fixed.
    test.fail();
    const invoice = await partPaid();
    const paid = await call(staff, 'hearingclinic.hearingclinic.doc_events.sales_invoice_partial_payment.record_final_payment', {
      invoice_name: invoice, payment_amount: 200, mode_of_payment: 'Cash',
      reference_no: 'E2E', reference_date: new Date().toISOString().slice(0, 10),
    });
    expect(paid.ok, `refused: ${paid.error}`).toBe(true);
    expect((await flow.getDoc(staff, 'Sales Invoice', invoice)).status).toBe('Paid');
  });

  test('staff can extend a warranty', async () => {
    const customer = `Staff Extension ${Date.now()}`;
    const { serials, postingDate } = await sell(customer);
    const [schedule] = await flow.getList(staff, 'Maintenance Schedule', { customer }, ['name']);
    const made = await call(staff, 'hearingclinic.hearingclinic.api.warranty_extension.create_extension_sales_invoice', {
      maintenance_schedule: schedule.name, warranty_months: 12, start_from_today: 0, create_draft: 1,
      last_scheduled_date: flow.addMonths(postingDate, 48), serial_numbers: serials.join(' | '), customer,
    });
    expect(made.message?.success, made.message?.error || made.error).toBe(true);
    await flow.openForm(staff, 'Sales Invoice', made.message.sales_invoice);
    await staff.evaluate(async () => {
      const w = window as any;
      await w.cur_frm.set_value('pos_profile', 'Cash');
      await new Promise((done) => w.frappe.after_ajax(done));
    });
    await flow.saveAndSubmit(staff);
    expect(await flow.getList(staff, 'Maintenance Schedule', { customer }, ['name'])).toHaveLength(2);
  });

  test('staff cannot change prices, payment setup or users', async () => {
    const [price] = await flow.getList(admin, 'Item Price', { item_code: flow.ITEMS.accessory, selling: 1 }, ['name', 'price_list_rate']);
    for (const [doctype, name, fieldname, value] of [
      ['Item Price', price.name, 'price_list_rate', 1],
      ['POS Profile', 'Cash', 'write_off_limit', 1000],
      ['Mode of Payment', 'Cash', 'enabled', 0],
      ['User', outsider, 'first_name', 'changed'],
    ] as const) {
      const result = await call(staff, 'frappe.client.set_value', { doctype, name, fieldname, value });
      expect(result.status, `staff could change ${doctype}`).toBe(403);
    }
    const made = await call(staff, 'frappe.client.insert', {
      doc: JSON.stringify({ doctype: 'User', email: `e2e-made-${Date.now()}@example.com`, first_name: 'x', send_welcome_email: 0 }),
    });
    expect(made.status, 'staff could create a user').toBe(403);
  });

  /** An open invoice made by the administrator. */
  const openInvoice = async () => {
    const customer = `Staff Outsider ${Date.now()}`;
    const frappe = new FrappeHelper(admin);
    await flow.createCustomer(admin, frappe, customer);
    await flow.createInvoice(admin, frappe, customer, [{ item_code: flow.ITEMS.accessory }]);
    await admin.evaluate(async () => (window as any).cur_frm.set_value('custom_partial_payment_amount', 100));
    await flow.saveAndSubmit(admin);
    return { customer, invoice: await flow.docName(admin) };
  };

  test('a login without a role cannot read invoices', async () => {
    const { invoice } = await openInvoice();
    expect((await call(other, 'frappe.client.get', { doctype: 'Sales Invoice', name: invoice })).status).toBe(403);
  });

  test('a login without a role cannot record a payment', async () => {
    const { invoice } = await openInvoice();
    const paid = await call(other, 'hearingclinic.hearingclinic.doc_events.sales_invoice_partial_payment.record_final_payment', {
      invoice_name: invoice, payment_amount: 200, mode_of_payment: 'Cash',
      reference_no: 'E2E', reference_date: new Date().toISOString().slice(0, 10),
    });
    expect([paid.status, paid.error], 'the payment was not refused for lack of permission').toEqual([403, 'PermissionError']);
  });

  test('a login without a role cannot create a warranty extension invoice', async () => {
    const { customer } = await openInvoice();
    const made = await call(other, 'hearingclinic.hearingclinic.api.warranty_extension.create_extension_sales_invoice', {
      maintenance_schedule: 'none', warranty_months: 12, start_from_today: 1, create_draft: 1,
      last_scheduled_date: new Date().toISOString().slice(0, 10), serial_numbers: 'E2E', customer,
    });
    // The API answers with success: false instead of an error status.
    expect(made.message?.success, 'an invoice was created').toBe(false);
  });
});
