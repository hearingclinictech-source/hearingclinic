# Test overview (2026-12-21)

## Short answer

- **Is the custom functionality covered?** Yes: sales, packages, cards, payments, delivery, maintenance schedules, warranty extensions, the Customer screen, POS Profiles, permissions and print formats each have browser tests, and the schedule dates have backend tests.
- **Are edge cases covered?** The main ones, yes: missing data, cancellations, returns, duplicates and wrong input. The tests found 13 problems; all 13 are fixed or, for the Money items, accepted as they are. No known bug is open.
- **Does a pass prove it works?** Not for every test. ⚠ marks tests that check less than their name suggests (older backend tests).

## The two layers

| Layer | Tests | Last result (dev, 2026-12-21) | What it really checks |
|---|---|---|---|
| Browser (Playwright, `hearingclinic/tests/e2e/`) | 115 | 113 pass on 2026-12-21 (23 min); the two new tests of spec 10 passed separately | The real app, end to end |
| Backend (Python, `test_*.py`) | 124 | 118 pass on 2026-12-21; the 6 new tests passed separately | Real server code, unevenly |

## How to run (dev container)

1. **Fresh test site** (destroys the dev site's data). It needs `scripts/test_site/config.json`, which is not in git; `scripts/test_site/refresh_config.sh` exports it from staging:
   `ADMIN_PASSWORD=... scripts/test_site/setup_test_site.sh <load files folder>`
2. **Browser tests:**
   `TEST_ENV=development BASE_URL=http://<dev site>:8000 npx playwright test --workers=1`
3. **Backend tests**, inside the container. Back up first and restore afterwards, because the tests leave records behind:
   `bench --site development.localhost backup`
   `bench --site development.localhost run-tests --app hearingclinic`

4. **Report to QA Studio** (credentials in `.env.qastudio`, git-ignored; SIT = dev, RTP = staging). Add `--no-write` first: it reads QA Studio, writes nothing and dumps what it would send to `test-results/`.
   `./run-tests-qastudio.sh --env dev --base-url http://<dev site>:8000 [--release 1.2.3] [--no-write]`
   `./run-backend-tests-qastudio.sh [--release 1.2.3] [--no-write]` (dev container only; backs up the site first; needs `unittest-xml-reporting` in the container's bench env)
   In QA Studio: the run's *Environment* is `dev` or `staging`; the run name starts with the test type (`[v1.1.0] SIT · 2026-12-22 Browser Tests`); the description starts with a line with test type, environment, site, repo version/commit and installed Frappe/ERPNext/app versions (for staging set `QA_STUDIO_VERSION_CMD` in `.env.qastudio` to a command that prints `bench version` there).
   Type and priority of each test case come from `hearingclinic/tests/classification.json` (by test file; tests tagged `@smoke` are type SMOKE). They are set when a case is created; `scripts/sync_qastudio_classification.py [--apply]` fixes existing cases.
5. **Staging (RTP): back up before every upgrade.** On the staging host (`ssh ubuntu@hc-staging`), in `~/docker/frappe_docker`. Staging is small (about 5 MB database, 2.4 MB files), so this takes seconds. Replace `pre-1.1.0` with a name for the release.
   1. Tag the current image as the rollback:
      `docker tag custom:15 custom:15-pre-1.1.0`
   2. Take the backup (database, public and private files, site config):
      `docker compose -p frappe -f compose.custom.yaml exec -T backend bench --site crm.myhearingclinic.org backup --with-files`
   3. Copy the newest set out of the container, because the upgrade recreates the containers:
      ```
      mkdir -p backups/pre-1.1.0
      CID=$(docker compose -p frappe -f compose.custom.yaml ps -q backend)
      B=/home/frappe/frappe-bench/sites/crm.myhearingclinic.org/private/backups
      LATEST=$(docker exec "$CID" bash -c "ls -1t $B/*-database.sql.gz | head -1 | sed 's#.*/##; s#-database.sql.gz##'")
      for f in database.sql.gz site_config_backup.json files.tar private-files.tar; do
        docker cp "$CID:$B/$LATEST-$f" backups/pre-1.1.0/
      done
      ```
   4. Check it: `ls -lh backups/pre-1.1.0/` shows four files, `gzip -t backups/pre-1.1.0/*-database.sql.gz` is silent and `zcat backups/pre-1.1.0/*-database.sql.gz | tail -2` ends with `-- Dump completed on ...`.
   5. Upgrade with `./upgrade-customapp.sh` (builds the image from GitHub `develop`, migrates, rebuilds assets) and check `bench version`.
   6. Roll back only if needed: `docker tag custom:15-pre-1.1.0 custom:15`, `docker compose -f compose.custom.yaml -p frappe up -d --force-recreate`, then `bench --site crm.myhearingclinic.org restore <database dump> --force` (copy the dump back into the container's `private/backups` first).
   The staging Administrator password is still the old production one, and staging holds the 19 Dec production copy plus E2E test records.

Always pass `--app`. Without it ERPNext's test setup deletes all Item Prices and changes default settings. Never run backend tests on staging or production.

## Known problems

- The app does not install on a clean site: the Mode of Payment fixture expects the clinic's company and accounts. The setup script loads the configuration first.
- The backend tests use the site's own data. ERPNext's test records cannot be built on this site.
- CI (`.github/workflows/tests.yml`) runs only on `main` and `development`, not on `develop` or `production`.
- The card spec (02) is slow and once timed out at login right after a rebuild.
- Browser tests log in as Administrator, except spec 11, which tests the staff role.

## Gaps, by risk

**Money** (decided 2026-12-21: accepted as is, not to be fixed)
- Record Final Payment books every payment to the bank account, so even cash needs a reference number (spec 09 documents it).
- A partial return of a card invoice is refused, only a full return is accepted (spec 16).
- Cancelling an invoice that had a final payment leaves the money as unallocated credit on the customer (spec 16): staff have to refund or reallocate it.

**Devices and warranty** (fixed 2026-12-21, tested in specs 03 and 10)
- Packages: parts go directly below the package row; a part already on the invoice, a second package sharing parts, and a package quantity above 1 all work; parts are never added twice for the same row. A second row of the same package gets its own parts.
- A delivery note cannot be submitted while a hearing aid lacks a serial number (or has fewer than its quantity).
- A second delivery note for the same invoice items is refused (both from the button and by hand).
- Cancelling a delivery note cancels its maintenance schedule (refused with a clear message if visits are already recorded).
- Cancelling an extension invoice cancels its extension schedule (spec 10).
- "Create Sales Invoice as Draft" unticked: the extension invoice is submitted as an ordinary unpaid invoice (spec 06).
- A warranty extension cannot be added to a Delivery Note (backend test, spec 10); an invoice extension row without serial numbers, start date or warranty length cannot be saved (backend test, spec 10). Before, a hand-typed extension row paid without any visits being created, and the 8 extensions on hand-made delivery notes got no schedule.
- A visit created with "Get Items From > Delivery Note" does not carry the device serial numbers.

**Customers and other**
- Fixed: staff with only "Hearing Clinic User" can use Record Final Payment (spec 11); NRIC is unique ignoring dashes, spaces and case, also when editing a customer (spec 12, backend).
- Fixed: a customer ID cannot be changed to one already in use (spec 12; the two customers that already share F-0340 can still be saved); serial numbers with markup show as text in the device list (spec 13); a return invoice shows no POS Profile (spec 15).
- Two registrations at the same moment: not tested, there is one operator.

## Next steps

1. First real reports to QA Studio (`sit` on dev, `rtp` on staging); the project "Hearing Clinic" is still empty and the no-write dry runs passed.
2. Clean up data: missing serial numbers, extensions sold on delivery notes only, schedule header dates (see the session notes).
3. Nothing on the original test list is left open. What the deleted Jest tests described is now covered by specs 03, 13 and 15.

## Browser tests: use cases

### Test setup — `00-test-url.spec.ts` (1)

| Test | Use case |
|---|---|
| check playwright base URL | ⚠ Test setup only: shows which address is tested |

### Test setup — `00-verify-env.spec.ts` (6)

| Test | Use case |
|---|---|
| should load environment configuration | ⚠ Test setup only: settings file is read |
| should load admin credentials from .env | ⚠ Test setup only: admin login is configured |
| should load system manager credentials | ⚠ Test setup only: system manager login is configured |
| should verify base URL is accessible | ⚠ Test setup only: the site address is valid |
| should show all environment variables being used | ⚠ Test setup only: lists the settings used |
| should successfully login with configured credentials | Staff can log in |

### Customers — `01-customer-management.spec.ts` (4)

| Test | Use case |
|---|---|
| should create male customer with M- prefix ID | Register a male customer: ID starts with M- |
| should create female customer with F- prefix ID | Register a female customer: ID starts with F- |
| should prevent duplicate customer with same NRIC | Registering an NRIC a second time is refused |
| should auto-generate sequential customer IDs | Two registrations in a row get consecutive IDs |

### Selling and using a card — `02-value-add-card.spec.ts` (5)

| Test | Use case |
|---|---|
| should create VAC with suggested card value from amount paid | Enter the amount paid: card value is proposed and saved |
| should suggest card value based on amount paid | The proposal follows different amounts |
| should allow manual override of suggested card value | Staff override the proposed card value |
| 100 should show card as Partially Used after transaction | Customer pays with the card: balance down, Partially Used |
| should show card as Fully Used when balance is zero | Customer uses the last of the card: Fully Used |

### Invoices with packages — `03-sales-invoice-packages.spec.ts` (11)

| Test | Use case |
|---|---|
| should add every part of a package with its quantity | Staff choose a package: all its parts appear on the invoice |
| should charge the package price only, also after submit | Customer pays the package price; every part is 0 |
| should not add the parts again when the same package row is chosen again | Choosing the item again does not duplicate its parts |
| should give a second row of the same package its own parts | Two packages sold: both complete |
| should unfold a package although one of its parts is already on the invoice | A separately sold part does not stop the package |
| should unfold a second, different package that shares parts with the first | Two different packages on one invoice |
| should multiply the parts by the package quantity, also when it is changed later | Two packages: double parts, and back |
| should expand a package that was typed in with a quantity of 2 | Quantity entered at the start |
| should not add the parts again with "Expand All Bundles" | The button does not duplicate parts |
| should set a changed part price back to 0 with "Set Component Rates to 0" | Staff correct a part price with the button |
| should charge a pair package once, with both pieces at 0 | A pair is charged once; both pieces are 0 |

### Handing over devices — `04-delivery-note-workflow.spec.ts` (3)

| Test | Use case |
|---|---|
| should copy hearing aids and warranty only, linked to the invoice lines | Delivery note from the invoice takes hearing aids and warranty, not accessories |
| should keep serial number and ear for each hearing aid | Serial number and left/right ear carry over for each hearing aid |
| should submit and create one maintenance schedule for both devices | Submitting creates one maintenance schedule covering both devices |

### Maintenance schedule — `05-maintenance-schedule.spec.ts` (2)

| Test | Use case |
|---|---|
| should create a submitted schedule when the delivery note is submitted | Handing over devices books a schedule with the serial numbers |
| should plan visits at 1, 4, 6, 12 months and at warranty expiry | Visits are planned at 1, 4, 6, 12 months and at warranty end |

### Warranty extension — `06-maintenance-extension.spec.ts` (4)

| Test | Use case |
|---|---|
| should create a draft extension invoice from the schedule | Staff create the extension invoice from the schedule, as a draft |
| should create a schedule with 6-monthly visits when the invoice is submitted | Customer buys the extension: a new schedule with 6-monthly visits |
| should leave the original schedule unchanged | The old schedule stays as it was |
| should also work with "Create Sales Invoice as Draft" unticked | Extension without the draft step |

### Using a card on an invoice — `07-vac-dialog.spec.ts` (9)

| Test | Use case |
|---|---|
| should offer only this customer's cards that still have a balance | Only this customer's cards with money left are offered |
| card covers everything: no other payment, also after picking a POS Profile | Card covers everything: nothing else to pay, also with a POS Profile |
| a return puts the money back on the card | Goods are returned: the money goes back onto the card |
| card covers part: the rest is on screen before submit | Card covers part: the rest is shown before submitting |
| paying less than the rest leaves the difference outstanding | Customer pays less than the rest: the difference stays open |
| the card payment follows a change of items | Items change after applying the card: card payment adjusts |
| Remove Value Add Card clears card and payment and leaves the balance | Staff remove the card: card and payment cleared, balance untouched |
| should refuse another customer's card on the server | Another customer's card is refused, even if set behind the screen's back |
| should show the applied card in a read-only field | The applied card is shown but cannot be edited |

### Customer screen — `08-customer-info-sections.spec.ts` (3)

| Test | Use case |
|---|---|
| should summarise hearing aids only | Device summary shows hearing aids only |
| should list each device with serial number, ear and linked documents | Each device is listed with serial, ear, invoice and delivery note |
| should show the maintenance schedule | The maintenance schedule is shown |

### Payments after the first one — `09-payments.spec.ts` (11)

| Test | Use case |
|---|---|
| should leave the rest open after a part payment | Customer pays part in cash: the rest stays open |
| should take a further payment that does not cover the rest | Customer pays another instalment |
| should refuse more than is owed, in the dialog and on the server | Staff cannot record more than is owed |
| should close the invoice when the exact rest is paid | Last instalment: invoice Paid, history shows all payments |
| should not take a payment on a paid invoice | A paid invoice cannot be paid again |
| should take the rest of a card invoice in cash without touching the card | Card paid part, the customer settles the rest later |
| cancelling a card invoice should give the money back to the card | Sale is cancelled: card balance and ledger are restored |
| two drafts on one card should never spend more than the card holds | The card was used elsewhere in the meantime: warning, the difference stays open |
| should warn and leave everything open when the card is empty by then | The card was emptied in the meantime: warning, the whole amount stays open and can be collected |
| should not offer or accept "Value Add Card" as a final payment | A card cannot be booked as an instalment without being charged |
| should take any final payment as a bank payment: reference number needed, booked to the bank account (accepted as is) | Documents the accepted behaviour of cash instalments |

### Handover exceptions — `10-device-exceptions.spec.ts` (10)

| Test | Use case |
|---|---|
| should refuse to submit when no hearing aid has a serial number | Staff forget the serial numbers: submission blocked with a warning |
| should refuse to submit when one of two hearing aids has no serial number | Staff forget one serial number: blocked |
| should submit once every hearing aid has a serial number | Complete note goes through and makes the schedule |
| should not let an invoice be cancelled once the devices are handed over | A delivered sale cannot simply be cancelled |
| should not deliver the same invoice twice | Devices are booked out once only (button) |
| should refuse a second delivery note made by hand for the same invoice | Devices are booked out once only (manual note) |
| cancelling a delivery note should end its maintenance schedule | Handover is undone: no visits stay planned |
| cancelling an extension invoice should end the extension schedule | Extension sale is undone: no visits stay planned |
| should refuse a warranty extension typed onto a delivery note | An extension is sold on an invoice only; a note with an extension row cannot be saved |
| should refuse an invoice with an extension row that has no serial numbers or start date | An invoice typed by hand cannot be paid without creating the extension visits; a complete row is accepted |

### Permissions — `11-staff-permissions.spec.ts` (9)

| Test | Use case |
|---|---|
| staff can register a customer, sell, deliver and get a maintenance schedule | The normal sale works with the staff role |
| staff can sell a card and let the customer pay with it | Card sales work with the staff role |
| staff can take a part payment | Customer pays part |
| staff can collect the rest with "Record Final Payment" | Customer pays the rest |
| staff can extend a warranty | Warranty extension works with the staff role |
| staff cannot change prices, payment setup or users | Staff cannot alter prices or create logins |
| a login without a role cannot read invoices | No role, no data |
| a login without a role cannot record a payment | No role, no payments |
| a login without a role cannot create a warranty extension invoice | No role, no invoices |

### Customer duplicates and IDs — `12-customer-duplicates.spec.ts` (10)

| Test | Use case |
|---|---|
| should register a customer without any warning when nothing is similar | A new patient is registered without a warning |
| should warn about a similar name and still register the customer | Similar name: the operator is warned, the customer is still created |
| should warn about the same date of birth | Same date of birth: the operator is warned |
| should keep two customers of the same name apart | Two patients with one name get different IDs |
| should refuse a change of gender that no longer fits the customer ID | The ID prefix cannot contradict the gender |
| should not register a customer without a gender | No ID can be made without a gender |
| should keep names with / ' and quotes working | Names such as "A/L" work |
| should refuse the same NRIC typed without dashes | The same patient cannot be registered twice |
| should refuse changing a saved customer to another customer's NRIC | The NRIC check also holds on edit |
| should not let two customers have the same customer ID | Customer IDs are unique |

### Customer form panels — `13-customer-panels.spec.ts` (8)

| Test | Use case |
|---|---|
| a new customer shows empty panels, not errors | A customer with no history shows "nothing found" messages |
| the customer ID is coloured by gender | Female IDs pink, male IDs blue |
| "Create Sales" opens a new invoice for this customer | Staff start a sale from the customer |
| the customer badge says "not purchased" until a hearing aid is sold | Badge shows whether the customer bought a hearing aid |
| visit notes with markup are shown as text | A note with HTML or script is displayed, not executed |
| a returned sale is no longer listed as the customer's device | A returned sale disappears from the device list |
| a device that was invoiced but not delivered yet is listed without serial number | Ordered devices are listed before delivery |
| a serial number containing markup should be shown as text | Special characters in a serial number |

### Maintenance Visit — `14-maintenance-visit.spec.ts` (3)

| Test | Use case |
|---|---|
| should offer Delivery Note as the only source | Staff fill a visit from the delivery note only |
| should offer only this customer's submitted delivery notes | Only this customer's notes can be picked |
| should copy the items of the delivery note into the visit | Warranty and both devices appear on the visit |

### POS Profile — `15-pos-profile.spec.ts` (10)

| Test | Use case |
|---|---|
| a new invoice has no POS Profile chosen for the user | Staff must choose how the customer pays |
| choosing "Cash" / "Credit Card" / "DuitNow QR" / "Bank Transfer" sets the payment method with its account (4 tests) | Each profile fills in its payment method and account |
| changing the POS Profile replaces the payment methods | Staff correct the way of payment |
| each payment method is booked to the account set up for it | Cash goes to the cash account |
| a return of a "Cash" / "Credit Card" sale is refunded by the same method, from the same account (2 tests) | Refunds go back the way the money came |
| a return invoice should have no POS Profile and it cannot be chosen | A return shows no stray profile |

### Money edge cases — `16-money-edge-cases.spec.ts` (4)

| Test | Use case |
|---|---|
| a partial return of a card invoice is refused | Only a full return of a card sale is accepted |
| cancelling an invoice that had a final payment leaves the payment as credit | The customer's money is not lost when a sale is cancelled |
| a card that was cancelled cannot pay an invoice | A cancelled card is refused, also when set behind the screen's back |
| the printed invoice shows what was paid and what is still open | Print formats show paid and outstanding amounts |

### Sale without a package — `17-sale-without-package.spec.ts` (2)

| Test | Use case |
|---|---|
| a 12-month warranty plans visits at 1, 4, 6, 12 months | Warranty item sold on its own: shortest warranty |
| a 48-month warranty plans visits at 1, 4, 6, 12, 18 … 48 months | Warranty item sold on its own: longest warranty |

## Backend tests: use cases

### Customer ID — `test_customer_id.py` (17)

| Test | Use case |
|---|---|
| `test_get_gender_prefix_male` | Male customer gets the M- prefix, however the gender is written |
| `test_get_gender_prefix_female` | Female customer gets the F- prefix, however the gender is written |
| `test_get_gender_prefix_invalid` | A gender other than male or female is refused |
| `test_get_next_id_number_starts_at_one` | The first ID of a series is at least 1 |
| `test_get_next_id_number_increments` | The next male ID follows the highest existing one |
| `test_get_next_id_number_separate_sequences` | Male and female numbers count separately |
| `test_generate_customer_id_male` | A new male customer gets an ID of the form M-0000 |
| `test_generate_customer_id_female` | A new female customer gets an ID of the form F-0000 |
| `test_generate_customer_id_no_gender` | No ID can be made without a gender |
| `test_generate_customer_id_format` | IDs keep their leading zeros |
| `test_validate_customer_id_matches_gender_male` | A male customer with an M- ID is accepted |
| `test_validate_customer_id_matches_gender_female` | A female customer with an F- ID is accepted |
| `test_validate_customer_id_mismatch_male` | A male customer with an F- ID is refused |
| `test_validate_customer_id_mismatch_female` | A female customer with an M- ID is refused |
| `test_validate_customer_id_no_gender_skips` | Without a gender the prefix check is skipped |
| `test_customer_id_auto_generated_on_insert` | Staff save a new customer and the ID is filled in automatically |
| `test_customer_id_not_overwritten_if_exists` | An ID that already exists on the record (e.g. imported) is kept |

### Duplicate customers — `test_customer_duplicate_check.py` (12)

| Test | Use case |
|---|---|
| `test_duplicate_nric_throws_error` | Staff enter an NRIC/passport that is already registered: refused |
| `test_unique_nric_passes` | A new NRIC is accepted |
| `test_no_nric_skips_hard_check` | A customer without NRIC can still be saved |
| `test_similar_name_shows_warning` | A name similar to an existing one is not blocked (⚠ the warning itself is not checked) |
| `test_exact_name_match_shows_warning` | The same name with a different NRIC is not blocked (⚠ the warning itself is not checked) |
| `test_case_insensitive_name_match` | The same name in capitals is not blocked (⚠ the warning itself is not checked) |
| `test_partial_name_match` | Part of an existing name is not blocked (⚠ the warning itself is not checked) |
| `test_completely_different_customer_passes` | A clearly different person passes all checks |
| `test_nric_check_is_case_sensitive` | NRIC typed in lower case (⚠ asserts nothing) |
| `test_empty_nric_no_duplicate_error` | An empty NRIC field does not count as a duplicate |
| `test_multiple_similar_names_limited` | Many similar names do not break saving (⚠ the limit is not checked) |
| `test_integration_with_customer_insert` | The duplicate check also runs on a real save, not only when called directly |

### Address and contact from quick entry — `test_customer_primary_contacts.py` (3)

| Test | Use case |
|---|---|
| `test_create_primary_address_with_all_fields` | The address typed at registration becomes the customer's primary address |
| `test_create_primary_contact_with_all_fields` | Phone, email, contact name and relationship become the primary contact |
| `test_after_insert_creates_both_address_and_contact` | One save creates both address and contact |

### Value Add Card — `test_value_add_card.py` (16)

| Test | Use case |
|---|---|
| `test_card_value_calculation` | Customer pays an amount and gets a card worth 1.6 times that |
| `test_initial_balance_setup` | A new card starts with the full value as balance |
| `test_initial_status` | A new card is Active |
| `test_add_purchase_transaction` | Buying with the card lowers the balance; card shows Partially Used |
| `test_add_refund_transaction` | A refund puts money back on the card |
| `test_balance_cannot_go_negative` | The balance never goes below zero |
| `test_status_fully_used` | A used-up card shows Fully Used |
| `test_status_partially_used` | A partly used card shows Partially Used |
| `test_remove_purchase_transaction` | A purchase can be taken off a card again (⚠ only checks that the function exists) |
| `test_remove_refund_transaction` | A refund can be taken off a card again (⚠ only checks that the function exists) |
| `test_remove_nonexistent_transaction` | Removing something that is not on the card changes nothing |
| `test_get_balance` | Staff look up the remaining balance |
| `test_check_balance_api` | Balance check returns card number, balance and status |
| `test_multiple_transactions` | A series of purchases and refunds adds up correctly |
| `test_invalid_transaction_type` | An unknown transaction type is refused |
| `test_card_value_not_recalculated_on_update` | Correcting the amount paid later does not change the card value |

### Card history — `test_card_transaction.py` (12)

| Test | Use case |
|---|---|
| `test_transaction_date_auto_set` | Every card movement is dated automatically |
| `test_validate_sufficient_balance_purchase` | A purchase larger than the balance empties the card |
| `test_balance_before_stored` | The history shows the balance before a purchase |
| `test_balance_after_stored` | The history shows the balance after a purchase |
| `test_purchase_transaction_type` | A purchase appears in the history and lowers the balance |
| `test_refund_transaction_type` | A refund appears in the history and raises the balance |
| `test_transaction_with_sales_invoice_reference` | A movement can be traced to a sales invoice (⚠ no invoice is passed or checked) |
| `test_transaction_with_remarks` | A remark is kept with the movement |
| `test_multiple_transactions_sequence` | Several movements keep a correct running balance |
| `test_transaction_amounts_positive` | Amounts are recorded as positive figures |
| `test_card_number_reference` | Each movement is linked to its card |
| `test_transaction_preserves_on_reload` | The history is still there after reopening the card |

### Paying an invoice with a card — `test_vac_sales_invoice.py` (10)

| Test | Use case |
|---|---|
| `test_vac_full_payment_sufficient_balance` | Card covers the whole invoice: Paid, balance reduced |
| `test_vac_partial_payment_insufficient_balance` | Card covers part, customer pays the rest in cash: Paid |
| `test_vac_cancellation_restores_balance` | Invoice is cancelled: the card gets its money back |
| `test_vac_payment_added_regardless_of_pos_mode` | Card can be used on an invoice without a POS Profile |
| `test_vac_uses_full_balance_when_insufficient` | Card covers part and nothing else is paid: invoice stays Partly Paid |
| `test_payment_history_shows_vac_type` | The payment history shows the card payment as such |
| `test_payment_history_distinguishes_vac_from_pos` | A card payment and a cash payment are listed separately |
| `test_vac_payment_with_zero_balance_card` | An empty card pays nothing and causes no error |
| `test_multiple_invoices_deplete_vac_correctly` | Several invoices use up one card step by step |
| `test_print_format_data_available` | The invoice holds the card figures needed for printing |

### Functions the screens call — `test_api.py` (11)

| Test | Use case |
|---|---|
| `test_check_card_balance_api` | Screen asks for a card's balance |
| `test_get_active_cards_api` | Screen lists a customer's cards |
| `test_get_active_cards_only_returns_active` | Used-up cards are not offered |
| `test_get_customer_badge_info` | Customer badge: customer since and purchase status |
| `test_create_delivery_note_from_invoice_api` | Creating a delivery note from an invoice (⚠ only checks that the function exists) |
| `test_create_extension_sales_invoice_api_exists` | Creating a warranty extension invoice (⚠ only checks that the function exists) |
| `test_find_warranty_item` | Finding the warranty item (⚠ only checks a non-existent case) |
| `test_whitelisted_functions` | The card functions can be called (⚠ does not check who may call them) |
| `test_api_requires_valid_parameters` | A wrong card number gives a sensible error (⚠ also passes if there is no error) |
| `test_check_balance_response_structure` | The balance answer has the fields the screen expects |
| `test_get_active_cards_response_structure` | The card list has the fields the screen expects |

### Longer flows — `test_integration.py` (11)

| Test | Use case |
|---|---|
| `test_complete_customer_creation_workflow` | Register a customer end to end: saved, with ID |
| `test_duplicate_customer_prevention` | Registering the same NRIC twice is refused |
| `test_complete_vac_lifecycle` | A card from purchase through use to empty |
| `test_vac_transaction_reversal` | A card purchase is reversed (⚠ only checks that the function exists) |
| `test_sales_invoice_basic_creation` | A basic sales invoice can be drafted |
| `test_customer_purchases_vac_and_uses_it` | Customer buys a card, then uses it for a hearing aid (card record only, no invoice) |
| `test_vac_balance_consistency_after_multiple_operations` | Balance stays right after many movements |
| `test_concurrent_customer_id_generation` | Several new customers get different IDs (⚠ one after another, not at the same time) |
| `test_vac_overdraft_prevention` | A card cannot be overdrawn |
| `test_invalid_transaction_type` | An unknown transaction type is refused |
| `test_remove_nonexistent_transaction` | Removing an unknown entry changes nothing |

### Hearing aid packages — `test_package_unfolding.py` (10)

| Test | Use case |
|---|---|
| `test_product_bundle_exists` | A package with its components can be set up (⚠ checks test data or ERPNext, not the clinic's code) |
| `test_bundle_components_can_be_queried` | The package can be found for an item (⚠ checks test data or ERPNext, not the clinic's code) |
| `test_bundle_items_have_correct_item_groups` | Components have the groups the price rule relies on (⚠ checks test data or ERPNext, not the clinic's code) |
| `test_sales_invoice_can_have_package_item` | The package can be put on an invoice (⚠ checks test data or ERPNext, not the clinic's code) |
| `test_manual_bundle_expansion` | Package expanded into parts at price 0 (⚠ imitates the screen script, does not run it) |
| `test_component_rate_logic` | Which parts are priced at 0 (⚠ tests a copy of the rule inside the test) |
| `test_bundle_prevents_duplicate_components` | Parts are not added twice (⚠ tests a copy of the rule) |
| `test_disabled_bundles_are_not_used` | A disabled package is ignored (⚠ checks test data or ERPNext, not the clinic's code) |
| `test_bundle_with_multiple_quantities` | A package can hold several of one part (⚠ checks test data or ERPNext, not the clinic's code) |
| `test_item_standard_rates_are_preserved` | Component list prices stay on the item (⚠ checks test data or ERPNext, not the clinic's code) |

### Visit dates of maintenance schedules — `test_visit_dates.py` (6)

| Test | Use case |
|---|---|
| `test_visit_months_for_each_warranty_length` | A sold hearing aid gets visits at 1, 4, 6, 12 … months for 12, 15, 18, 24, 36 and 48 months of warranty |
| `test_every_visit_gets_a_date_in_order_and_the_last_is_at_warranty_end` | All visits are dated, in order, the last one at warranty end, for six start dates including month ends |
| `test_a_sale_at_the_end_of_a_month_stays_in_the_right_month` | A sale on 31 January has its first visit on 28 February |
| `test_the_number_of_visits_matches_the_dates_that_are_set` | No visit is left without a date or lost |
| `test_visit_months_for_each_extension_length` | A warranty extension gets visits every 6 months, and at the end |
| `test_every_visit_gets_a_date_in_order_and_the_last_is_at_the_end` | All extension visits are dated, in order, for six start dates |

### Delivery note rules — `test_delivery_note_checks.py` (7)

| Test | Use case |
|---|---|
| `test_serial_splitting` | Serial numbers separated by line, comma, semicolon or `\|` are counted correctly |
| `test_missing_serial_blocks_submission` | A hearing aid without a serial number blocks submission |
| `test_too_few_serials_for_quantity_blocks_submission` | Two devices with one serial number block submission |
| `test_serials_present_pass` | Complete serial numbers pass |
| `test_other_items_need_no_serial` | Accessories and packages need no serial number |
| `test_warranty_extension_on_delivery_note_is_refused` | An extension row on a delivery note cannot be saved |
| `test_other_items_and_returns_pass_the_extension_rule` | Normal rows and returns are not affected by that rule |

### Extension rows on invoices — `test_extension_rows.py` (4)

| Test | Use case |
|---|---|
| `test_extension_without_serial_is_refused` | An extension without serial numbers cannot be saved (it would be paid with no visits) |
| `test_extension_without_start_date_is_refused` | Same without a start date |
| `test_complete_extension_passes` | The extension the button creates is accepted |
| `test_other_items_and_returns_pass` | Other items and returns are not affected |
