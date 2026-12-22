import { test, expect, Page } from '@playwright/test';
import { FrappeHelper } from './helpers/frappe-helpers';
import * as flow from './helpers/sales-flow';

/**
 * Package unfolding on a Sales Invoice (public/js/Sales_Invoice/auto_expand_packages.js):
 * choosing a package adds its parts at price 0, so the customer pays the package price.
 * All checks read the saved invoice, because the server can refill a list price.
 */
test.describe('Sales Invoice packages', () => {
  test.describe.configure({ mode: 'serial', timeout: 120000 });

  const PAIR = 'ACC-0012-PAIR';
  const customer = `Package Customer ${Date.now()}`;
  let page: Page;
  let frappe: FrappeHelper;

  /** Parts of a package as "item x qty", from its Product Bundle. */
  const partsOf = async (item: string): Promise<string[]> =>
    (await flow.getDoc(page, 'Product Bundle', item)).items.map((p: any) => `${p.item_code} x${p.qty}`);

  const priceOf = async (item: string): Promise<number> => {
    const [price] = await flow.getList(page, 'Item Price', { item_code: item, selling: 1 }, ['price_list_rate']);
    expect(price, `${item} has no selling price`).toBeTruthy();
    return price.price_list_rate;
  };

  const lines = (invoice: any): string[] => invoice.items.map((i: any) => `${i.item_code} x${i.qty}`);

  /** Wait until the script has added its rows and finished pricing them. */
  const settle = async (rows: number) => {
    await page.waitForFunction((n) => (window as any).cur_frm.doc.items.length >= n, rows, { timeout: 30000 });
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(3000); // the script polls for up to 2 s before zeroing a price
  };

  const startWith = async (item: string) => {
    const parts = await partsOf(item);
    await flow.createInvoice(page, frappe, customer, [{ item_code: item }]);
    await settle(1 + parts.length);
    return parts;
  };

  const saved = async () => {
    await frappe.saveForm();
    return flow.getDoc(page, 'Sales Invoice', await flow.docName(page));
  };

  const expectPackagePricing = async (invoice: any, item: string) => {
    const [parent, ...parts] = invoice.items;
    const price = await priceOf(item);
    expect(parent.item_code).toBe(item);
    expect(parent.rate).toBe(price);
    expect(parts.filter((p: any) => p.rate !== 0).map((p: any) => `${p.item_code} @ ${p.rate}`)).toEqual([]);
    expect(invoice.grand_total).toBe(price);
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

  test('should add every part of a package with its quantity', { tag: '@smoke' }, async () => {
    const parts = await startWith(flow.ITEMS.package);
    const invoice = await saved();
    expect(lines(invoice)).toEqual([`${flow.ITEMS.package} x1`, ...parts]);
  });

  test('should charge the package price only, also after submit', async () => {
    const draft = await flow.getDoc(page, 'Sales Invoice', await flow.docName(page));
    // At least one part must have a list price, or a price of 0 proves nothing
    expect(await priceOf('ACC-0001')).toBeGreaterThan(0);
    await expectPackagePricing(draft, flow.ITEMS.package);

    await flow.saveAndSubmit(page);
    const invoice = await flow.getDoc(page, 'Sales Invoice', draft.name);
    expect(invoice.docstatus).toBe(1);
    await expectPackagePricing(invoice, flow.ITEMS.package);
  });

  /** Add one more row with the given item, the way a user does. */
  const addRow = (item: string) =>
    page.evaluate(async (item) => {
      const w = window as any;
      const row = w.cur_frm.add_child('items');
      await w.frappe.model.set_value(row.doctype, row.name, 'item_code', item);
    }, item);

  test('should not add the parts again when the same package row is chosen again', async () => {
    const parts = await startWith(flow.ITEMS.package);
    await page.evaluate(async (item) => {
      const w = window as any;
      const row = w.cur_frm.doc.items.find((i: any) => i.item_code === item);
      await w.cur_frm.script_manager.trigger('item_code', row.doctype, row.name);
    }, flow.ITEMS.package);
    await page.waitForTimeout(3000);
    expect(lines(await saved())).toEqual([`${flow.ITEMS.package} x1`, ...parts]);
  });

  test('should give a second row of the same package its own parts', async () => {
    const parts = await startWith(flow.ITEMS.package);
    await addRow(flow.ITEMS.package);
    await settle(2 * (1 + parts.length));
    const invoice = await saved();
    expect(lines(invoice)).toEqual([
      `${flow.ITEMS.package} x1`, ...parts, `${flow.ITEMS.package} x1`, ...parts,
    ]);
    expect(invoice.grand_total).toBe(2 * (await priceOf(flow.ITEMS.package)));
  });

  test('should unfold a package although one of its parts is already on the invoice', async () => {
    // ACC-0001 is a part of PACK-BRONZE (x2). Sold separately first, it keeps its own price.
    const parts = await partsOf(flow.ITEMS.package);
    await flow.createInvoice(page, frappe, customer, [{ item_code: 'ACC-0001' }]);
    await addRow(flow.ITEMS.package);
    await settle(2 + parts.length);
    const invoice = await saved();
    expect(lines(invoice)).toEqual(['ACC-0001 x1', `${flow.ITEMS.package} x1`, ...parts]);
    expect(invoice.items[0].rate).toBe(await priceOf('ACC-0001'));
    expect(invoice.grand_total).toBe((await priceOf('ACC-0001')) + (await priceOf(flow.ITEMS.package)));
  });

  test('should unfold a second, different package that shares parts with the first', async () => {
    const silver = 'PACK-SILVER'; // shares ACC-0006 and ACC-0001 with PACK-BRONZE
    const bronze = await startWith(flow.ITEMS.package);
    const silverParts = await partsOf(silver);
    await addRow(silver);
    await settle(2 + bronze.length + silverParts.length);
    const invoice = await saved();
    expect(lines(invoice)).toEqual([`${flow.ITEMS.package} x1`, ...bronze, `${silver} x1`, ...silverParts]);
    expect(invoice.grand_total).toBe((await priceOf(flow.ITEMS.package)) + (await priceOf(silver)));
  });

  test('should multiply the parts by the package quantity, also when it is changed later', async () => {
    const parts = await startWith(flow.ITEMS.package);
    const double = (list: string[]) => list.map((p) => {
      const [code, qty] = p.split(' x');
      return `${code} x${Number(qty) * 2}`;
    });
    await page.evaluate(async (item) => {
      const w = window as any;
      const row = w.cur_frm.doc.items.find((i: any) => i.item_code === item);
      await w.frappe.model.set_value(row.doctype, row.name, 'qty', 2);
    }, flow.ITEMS.package);
    await page.waitForTimeout(2500);
    const invoice = await saved();
    expect(lines(invoice)).toEqual([`${flow.ITEMS.package} x2`, ...double(parts)]);
    expect(invoice.grand_total).toBe(2 * (await priceOf(flow.ITEMS.package)));

    // and back
    await page.evaluate(async (item) => {
      const w = window as any;
      const row = w.cur_frm.doc.items.find((i: any) => i.item_code === item);
      await w.frappe.model.set_value(row.doctype, row.name, 'qty', 1);
    }, flow.ITEMS.package);
    await page.waitForTimeout(2500);
    await page.evaluate(() => (window as any).cur_frm.save());
    const again = await flow.getDoc(page, 'Sales Invoice', await flow.docName(page));
    expect(lines(again)).toEqual([`${flow.ITEMS.package} x1`, ...parts]);
  });

  test('should expand a package that was typed in with a quantity of 2', async () => {
    const parts = await partsOf(flow.ITEMS.package);
    await flow.createInvoice(page, frappe, customer, [{ item_code: flow.ITEMS.package, qty: 2 }]);
    await settle(1 + parts.length);
    await page.waitForTimeout(3000);
    const invoice = await saved();
    expect(invoice.items[0].qty).toBe(2);
    expect(invoice.items.slice(1).map((i: any) => i.qty)).toEqual(
      parts.map((p) => Number(p.split(' x')[1]) * 2),
    );
  });

  test('should not add the parts again with "Expand All Bundles"', async () => {
    const parts = await startWith(flow.ITEMS.package);
    await page.getByRole('button', { name: 'Actions' }).filter({ visible: true }).first().click();
    await page.getByText('Expand All Bundles', { exact: true }).filter({ visible: true }).click();
    await settle(1 + parts.length);
    const invoice = await saved();
    expect(lines(invoice)).toEqual([`${flow.ITEMS.package} x1`, ...parts]);
  });

  test('should set a changed part price back to 0 with "Set Component Rates to 0"', async () => {
    await startWith(flow.ITEMS.package);
    await page.evaluate(async () => {
      const w = window as any;
      const row = w.cur_frm.doc.items.find((i: any) => i.item_code === 'ACC-0001');
      await w.frappe.model.set_value(row.doctype, row.name, 'rate', 99);
    });
    await page.getByRole('button', { name: 'Actions' }).filter({ visible: true }).first().click();
    await page.getByText('Set Component Rates to 0', { exact: true }).filter({ visible: true }).click();
    await page.locator('.modal-dialog:visible .btn-modal-primary').click();
    await page.waitForTimeout(1000);
    await expectPackagePricing(await saved(), flow.ITEMS.package);
  });

  test('should charge a pair package once, with both pieces at 0', async () => {
    const parts = await startWith(PAIR);
    expect(parts).toHaveLength(2);
    const invoice = await saved();
    expect(lines(invoice)).toEqual([`${PAIR} x1`, ...parts]);
    await expectPackagePricing(invoice, PAIR);
  });
});
