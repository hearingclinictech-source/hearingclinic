import { test, expect, Page } from '@playwright/test';
import { FrappeHelper } from './helpers/frappe-helpers';
import * as flow from './helpers/sales-flow';

/** Registering the same patient twice: what the form warns about, refuses and lets through. */
test.describe('Customer duplicates and IDs', () => {
  test.describe.configure({ mode: 'serial', timeout: 120000 });

  const stamp = Date.now();
  const base = `Dupcheck${stamp}`;
  // A date of birth that no real customer has: 1900-1902, picked from the run's time stamp
  const dob = `${1900 + (stamp % 3)}-${String((stamp % 12) + 1).padStart(2, '0')}-${String((stamp % 28) + 1).padStart(2, '0')}`;
  const nric = `900101-14-${String(stamp).slice(-4)}`;
  const created: string[] = [];
  let page: Page;
  let frappe: FrappeHelper;
  let first: { name: string; id: string };

  /** Fill in a new Customer form and save it; returns what the user saw. */
  const register = async (fields: Record<string, string>) => {
    await frappe.createNewDoc('Customer', true);
    await page.evaluate(async (fields) => {
      const w = window as any;
      for (const [field, value] of Object.entries(fields)) await w.cur_frm.set_value(field, value);
    }, fields);
    const refused = await page.evaluate(async () => {
      try {
        await (window as any).cur_frm.save();
        return '';
      } catch (e) {
        return 'refused';
      }
    });
    await page.waitForTimeout(1000);
    const said = (await page.locator('.modal-dialog:visible .modal-body').allInnerTexts()).join('\n');
    await page.evaluate(() => (window as any).frappe.hide_msgprint(true));
    const saved = await page.evaluate(() => {
      const doc = (window as any).cur_frm.doc;
      return doc.__islocal ? null : { name: doc.name, id: doc.custom_customer_id };
    });
    if (saved) created.push(saved.name);
    return { saved, said, refused: !!refused };
  };

  const server = (method: string, args: object): Promise<{ ok: boolean; message?: any }> =>
    page.evaluate(async ([method, args]) => {
      const w = window as any;
      try {
        return { ok: true, message: (await w.frappe.call(method as string, args as object)).message };
      } catch (e) {
        w.frappe.hide_msgprint(true);
        return { ok: false };
      }
    }, [method, args] as const);

  const edit = (name: string, fieldname: string, value: string) =>
    server('frappe.client.set_value', { doctype: 'Customer', name, fieldname, value });

  test.beforeAll(async ({ browser }) => {
    page = await browser.newPage();
    frappe = new FrappeHelper(page);
    await frappe.login();
  });

  test.afterAll(async () => {
    for (const name of created.reverse()) await server('frappe.client.delete', { doctype: 'Customer', name });
    await page.close();
  });

  test('should register a customer without any warning when nothing is similar', async () => {
    const result = await register({
      customer_name: `${base} Alpha`, gender: 'Male', custom_nricpassport: nric, custom_date_of_birth: dob,
    });
    expect(result.saved).toBeTruthy();
    expect(result.said).not.toContain('potential duplicate');
    first = result.saved!;
  });

  test('should warn about a similar name and still register the customer', async () => {
    const result = await register({ customer_name: `${base} Alp`, gender: 'Female' });
    expect(result.said).toContain('potential duplicate customer');
    expect(result.said).toContain(`${base} Alpha`);
    expect(result.saved, 'a warning must not stop the registration').toBeTruthy();
  });

  test('should warn about the same date of birth', async () => {
    const result = await register({ customer_name: `${base} Unrelated`, gender: 'Female', custom_date_of_birth: dob });
    expect(result.said).toContain('potential duplicate customer');
    expect(result.said).toContain(`${base} Alpha`);
    expect(result.saved).toBeTruthy();
  });

  test('should keep two customers of the same name apart', async () => {
    const result = await register({ customer_name: `${base} Alpha`, gender: 'Male' });
    expect(result.saved).toBeTruthy();
    expect(result.saved!.name).not.toBe(first.name);
    expect(result.saved!.id).not.toBe(first.id);
  });

  test('should refuse a change of gender that no longer fits the customer ID', async () => {
    expect((await edit(first.name, 'gender', 'Female')).ok).toBe(false);
  });

  test('should not register a customer without a gender', async () => {
    // Straight to the server: the form already stops this on screen
    const result = await server('frappe.client.insert', { doc: { doctype: 'Customer', customer_name: `${base} NoGender` } });
    expect(result.ok).toBe(false);
  });

  test('should keep names with / \' and quotes working', async () => {
    const name = `${base} A/L O'Neil "X"`;
    const result = await register({ customer_name: name, gender: 'Male' });
    expect(result.saved?.name).toBe(name);
    await flow.openForm(page, 'Customer', name);
    expect(await page.evaluate(() => (window as any).cur_frm.doc.customer_name)).toBe(name);
  });

  test('should refuse the same NRIC typed without dashes', async () => {
    // Known bug: only the exact text is compared, so the same patient can be registered twice.
    // Remove this line once fixed.
    test.fail();
    const result = await register({ customer_name: `${base} Beta`, gender: 'Male', custom_nricpassport: nric.replaceAll('-', '') });
    expect(result.saved, 'the same NRIC was accepted').toBeNull();
  });

  test('should refuse changing a saved customer to another customer\'s NRIC', async () => {
    // Known bug: the NRIC is only checked when a customer is first registered. Remove this line once fixed.
    test.fail();
    const other = (await register({ customer_name: `${base} Gamma`, gender: 'Male', custom_nricpassport: `${nric}-G` })).saved!;
    expect((await edit(other.name, 'custom_nricpassport', nric)).ok, 'the NRIC of another customer was accepted').toBe(false);
  });

  test('should not let two customers have the same customer ID', async () => {
    // Known bug: the ID can be overwritten with one that is taken. Remove this line once fixed.
    test.fail();
    const other = (await register({ customer_name: `${base} Delta`, gender: 'Male' })).saved!;
    expect((await edit(other.name, 'custom_customer_id', first.id)).ok, 'a taken customer ID was accepted').toBe(false);
  });
});
