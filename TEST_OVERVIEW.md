# Test overview (2026-12-20)

## Short answer

- **Is the custom functionality covered?** The main sales flow is, by the browser tests. Some features have no test (see the gaps).
- **Are edge cases covered?** Mostly not. The Value Add Card is the exception.
- **Does a pass prove it works?** Not for every test. ⚠ marks tests that check less than their name suggests.

## The two layers

| Layer | Tests | Last result (dev, 2026-12-20) | What it really checks |
|---|---|---|---|
| Browser (Playwright, `hearingclinic/tests/e2e/`) | 79 | 79 pass (eleven of them known bugs, expected to fail); specs 02, 07 and 09 rerun after the card warning, 03 and 10 to 12 run on their own | The real app, end to end |
| Backend (Python, `test_*.py`) | 102 | 102 pass | Real server code, unevenly |

## How to run (dev container)

1. **Fresh test site** (destroys the dev site's data). It needs `scripts/test_site/config.json`, which is not in git; `scripts/test_site/refresh_config.sh` exports it from staging:
   `ADMIN_PASSWORD=... scripts/test_site/setup_test_site.sh <load files folder>`
2. **Browser tests:**
   `TEST_ENV=development BASE_URL=http://<dev site>:8000 npx playwright test --workers=1`
3. **Backend tests**, inside the container. Back up first and restore afterwards, because the tests leave records behind:
   `bench --site development.localhost backup`
   `bench --site development.localhost run-tests --app hearingclinic`

Always pass `--app`. Without it ERPNext's test setup deletes all Item Prices and changes default settings. Never run backend tests on staging or production.

## Known problems

- The app does not install on a clean site: the Mode of Payment fixture expects the clinic's company and accounts. The setup script loads the configuration first.
- The backend tests use the site's own data. ERPNext's test records cannot be built on this site.
- CI (`.github/workflows/tests.yml`) runs only on `main` and `development`, not on `develop` or `production`.
- The card spec (02) is slow and once timed out at login right after a rebuild.
- Browser tests log in as Administrator, except spec 11, which tests the staff role.

## Gaps, by risk

**Money**
- Record Final Payment, known bug (spec 09): every payment is set up for the bank account, so cash is booked to the bank and needs a reference number.
- Partial return of a card invoice; cancelling an invoice that has a final payment.
- A card with status "Cancelled" but a balance.

**Devices and warranty**
- Packages, behaviour seen on dev but not yet covered by a test (expected behaviour to be decided):
  - A part already on the invoice stops the whole package from being added, warranty included.
  - A second, different package is not expanded, because the packages share parts.
  - Changing the package quantity does not change the part quantities.
- Known bugs (spec 10):
  - A delivery note without serial numbers, or with only one of two, is submitted without a warning; the device is missing from the maintenance schedule.
  - A second delivery note for the same invoice is accepted.
  - Cancelling a delivery note or an extension invoice leaves its maintenance schedule active.
- Other warranty lengths, sales late in a month, a sale without a package.

**Customers and other**
- Known bug (spec 11): staff with only "Hearing Clinic User" cannot use Record Final Payment (no access to "Bank Account").
- Known bugs (spec 12): the same NRIC typed with and without dashes is accepted as a new customer; editing a saved customer to another one's NRIC is accepted; a customer ID can be overwritten with one already in use (one ID is used twice in the production copy).
- Two registrations at the same moment: not tested, there is one operator.
- Maintenance Visit "get items from delivery note", POS Profile clearing, print formats: no test.

## Next steps

1. Report results to QA Studio (`sit` on dev, `rtp` on staging).
2. Decide the package cases, fix the known bugs, then add the device and warranty cases.
3. Cover in Playwright what the deleted Jest tests described but no test checks yet: the Customer screen panels (loading, empty, errors, escaping of visit notes) and POS Profile payment methods. The Jest tests are in git history before their removal.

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

### Invoices with packages — `03-sales-invoice-packages.spec.ts` (6)

| Test | Use case |
|---|---|
| should add every part of a package with its quantity | Staff choose a package: all its parts appear on the invoice |
| should charge the package price only, also after submit | Customer pays the package price; every part is 0 |
| should not add the parts again when the package is added twice | The same package entered twice does not duplicate the parts |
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
| should also work with "Create Sales Invoice as Draft" unticked | Extension without the draft step (known bug: expected to fail) |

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
| should take a cash payment without a reference number, into the cash account | Cash instalment goes into cash (known bug: expected to fail) |

### Handover exceptions — `10-device-exceptions.spec.ts` (6)

| Test | Use case |
|---|---|
| should warn when no hearing aid has a serial number | Staff forget the serial numbers (known bug: expected to fail) |
| should warn when one of two hearing aids has no serial number | Staff forget one serial number (known bug: expected to fail) |
| should not let an invoice be cancelled once the devices are handed over | A delivered sale cannot simply be cancelled |
| should not deliver the same invoice twice | Devices are booked out once only (known bug: expected to fail) |
| cancelling a delivery note should end its maintenance schedule | Handover is undone: no visits stay planned (known bug: expected to fail) |
| cancelling an extension invoice should end the extension schedule | Extension sale is undone: no visits stay planned (known bug: expected to fail) |

### Permissions — `11-staff-permissions.spec.ts` (9)

| Test | Use case |
|---|---|
| staff can register a customer, sell, deliver and get a maintenance schedule | The normal sale works with the staff role |
| staff can sell a card and let the customer pay with it | Card sales work with the staff role |
| staff can take a part payment | Customer pays part |
| staff can collect the rest with "Record Final Payment" | Customer pays the rest (known bug: expected to fail) |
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
| should refuse the same NRIC typed without dashes | The same patient cannot be registered twice (known bug: expected to fail) |
| should refuse changing a saved customer to another customer's NRIC | The NRIC check also holds on edit (known bug: expected to fail) |
| should not let two customers have the same customer ID | Customer IDs are unique (known bug: expected to fail) |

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
