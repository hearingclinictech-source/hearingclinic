// Client Script for Sales Invoice
// This script automatically expands Product Bundles as individual line items
// Configure your packages through Stock > Product Bundle (no hardcoding needed!)

// Helper function to determine if an item should have rate set to 0
function should_set_rate_to_zero(item_code, item_group) {
    // Keep rate for Package items and items ending with -PAIR
    // Set to 0 for everything else (components)
    return item_group !== "Packages" && !item_code.endsWith('-PAIR');
}

// Helper function to set component rates to 0
function set_component_rate_to_zero(frm, child_doctype, child_name, item_code, item_group) {
    if (should_set_rate_to_zero(item_code, item_group)) {
        return frappe.model.set_value(child_doctype, child_name, 'rate', 0);
    }
    return Promise.resolve();
}

// ---------------------------------------------------------------------------
// How a package is unfolded
//   - The parts are put directly below the package row, in the order of the
//     Product Bundle. Their position is what tells us which parts belong to
//     which package, so nothing extra is stored on the invoice.
//   - Every package row gets its own parts, also when the same part is already
//     on the invoice (a part sold separately keeps its price) or another
//     package contains it too.
//   - Part quantity = quantity in the bundle x quantity of the package row.
//     Changing the package quantity changes its parts.
//   - A package row that already has its parts below it is left alone, so
//     choosing the item twice or "Expand All Bundles" never adds them twice.
// ---------------------------------------------------------------------------

// Product Bundle per item code; null = not a package
const bundle_cache = {};
// Rows being unfolded right now (the item_code event can fire twice)
const unfolding = {};

function get_bundle(item_code) {
    if (item_code in bundle_cache) return Promise.resolve(bundle_cache[item_code]);
    return frappe.call({
        method: 'frappe.client.get_list',
        args: {
            doctype: 'Product Bundle',
            filters: { new_item_code: item_code, disabled: 0 },
            fields: ['name'],
            limit: 1
        }
    }).then((r) => {
        if (!r.message || !r.message.length) return null;
        return frappe.call({
            method: 'frappe.client.get',
            args: { doctype: 'Product Bundle', name: r.message[0].name }
        }).then((full) => full.message || null);
    }).then((bundle) => {
        if (bundle && (!bundle.items || !bundle.items.length)) bundle = null;
        bundle_cache[item_code] = bundle;
        return bundle;
    });
}

// True when the rows right below the package row are its parts, in order
function parts_follow(frm, package_row, bundle) {
    let at = frm.doc.items.indexOf(package_row);
    if (at < 0) return false;
    return bundle.items.every((part, i) => {
        let row = frm.doc.items[at + 1 + i];
        return row && row.item_code === part.item_code;
    });
}

function package_qty(package_row) {
    let qty = flt(package_row.qty);
    return qty > 0 ? qty : 1;
}

frappe.ui.form.on('Sales Invoice Item', {
    item_code: function(frm, cdt, cdn) {
        let row = locals[cdt][cdn];
        if (!row.item_code || frm.doc.docstatus !== 0) return;

        get_bundle(row.item_code).then((bundle) => {
            if (!bundle || unfolding[row.name]) return;
            if (parts_follow(frm, row, bundle)) return;
            return add_bundle_components(frm, bundle, row);
        });
    },

    qty: function(frm, cdt, cdn) {
        let row = locals[cdt][cdn];
        if (!row.item_code || frm.doc.docstatus !== 0 || unfolding[row.name]) return;
        // Only rows already known as packages are looked at, so ordinary rows cost nothing
        if (bundle_cache[row.item_code] === undefined) return;
        let bundle = bundle_cache[row.item_code];
        if (!bundle || !parts_follow(frm, row, bundle)) return;

        rescale_parts(frm, row, bundle);
    }
});

// Part quantity = bundle quantity x package quantity
function rescale_parts(frm, package_row, bundle) {
    let at = frm.doc.items.indexOf(package_row);
    bundle.items.forEach((part, i) => {
        let child = frm.doc.items[at + 1 + i];
        let wanted = flt(part.qty) * package_qty(package_row);
        if (child && flt(child.qty) !== wanted) {
            frappe.model.set_value(child.doctype, child.name, 'qty', wanted);
        }
    });
}

// Put the parts of a package right below its row
function add_bundle_components(frm, bundle, package_row) {
    unfolding[package_row.name] = true;
    let qty = package_qty(package_row);

    // Make the rows first and put them in place, then fill them in
    let children = bundle.items.map(() => frm.add_child('items'));
    let rows = frm.doc.items.filter((r) => !children.includes(r));
    rows.splice(rows.indexOf(package_row) + 1, 0, ...children);
    rows.forEach((r, i) => { r.idx = i + 1; });
    frm.doc.items = rows;
    frm.refresh_field('items');

    let item_promises = bundle.items.map((component, i) => {
        let child = children[i];

        // We need to fetch the item details first to get the item_group
        return frappe.db.get_value('Item', component.item_code, ['item_group'])
            .then((r) => {
                let item_group = r.message.item_group;

                return frappe.model.set_value(child.doctype, child.name, 'item_code', component.item_code)
                    .then(() => {
                        return frappe.model.set_value(child.doctype, child.name, 'qty', flt(component.qty) * qty);
                    })
                    .then(() => {
                        // Wait for ERPNext to set the rate from the price list
                        // (poll until the rate is set, at most ~2 seconds)
                        return new Promise((resolve) => {
                            let checkCount = 0;
                            let checkInterval = setInterval(() => {
                                let updated_child = locals[child.doctype][child.name];
                                checkCount++;
                                if (updated_child.rate !== undefined && updated_child.rate !== null || checkCount > 20) {
                                    clearInterval(checkInterval);
                                    resolve();
                                }
                            }, 100);
                        });
                    })
                    .then(() => {
                        // NOW set rate to 0 for components (not Packages, not -PAIR items)
                        if (should_set_rate_to_zero(component.item_code, item_group)) {
                            return frappe.model.set_value(child.doctype, child.name, 'rate', 0);
                        }
                    });
            });
    });

    return Promise.all(item_promises).then(() => {
        delete unfolding[package_row.name];
        // the quantity may have been changed while the parts were being added
        if (parts_follow(frm, package_row, bundle)) rescale_parts(frm, package_row, bundle);
        frm.refresh_field('items');
        frappe.show_alert({
            message: __('Package components added: {0}. Component rates set to 0.', [bundle.new_item_code]),
            indicator: 'green'
        }, 5);
    }, (error) => {
        delete unfolding[package_row.name];
        throw error;
    });
}

// Add custom buttons
frappe.ui.form.on('Sales Invoice', {
    refresh: function(frm) {
        if (frm.doc.docstatus === 0) {  // Only in draft mode
            // Button to set package component rates to 0
            frm.add_custom_button(__('Set Component Rates to 0'), function() {
                set_package_items_to_zero(frm);
            }, __('Actions'));
            
            // Button to expand all bundles
            frm.add_custom_button(__('Expand All Bundles'), function() {
                expand_all_bundles(frm);
            }, __('Actions'));
        }
    }
});

function set_package_items_to_zero(frm) {
    // Ask user for confirmation
    let d = new frappe.ui.Dialog({
        title: __('Set Component Rates to Zero'),
        fields: [
            {
                label: __('This will set the rate to 0 for all component items (not Packages, not -PAIR items). Continue?'),
                fieldname: 'info',
                fieldtype: 'HTML',
                options: '<p><strong>Items that will keep their prices:</strong></p><ul><li>Package items (Item Group = "Packages")</li><li>Pair items (item code ending with -PAIR)</li></ul><p><strong>All other items will be set to rate 0.</strong></p>'
            }
        ],
        primary_action_label: __('Set to Zero'),
        primary_action(values) {
            let updated = 0;
            
            frm.doc.items.forEach((item) => {
                // Skip if no item_code
                if (!item.item_code) {
                    return;
                }
                
                // Only set to 0 if it's a component (not Package, not -PAIR)
                if (should_set_rate_to_zero(item.item_code, item.item_group)) {
                    frappe.model.set_value(item.doctype, item.name, 'rate', 0);
                    updated++;
                }
            });
            
            if (updated > 0) {
                frm.refresh_field('items');
                frappe.show_alert({
                    message: __('Set {0} component item(s) to rate 0', [updated]),
                    indicator: 'green'
                }, 5);
            } else {
                frappe.show_alert({
                    message: __('No component items found to update'),
                    indicator: 'orange'
                }, 3);
            }
            
            d.hide();
        }
    });
    
    d.show();
}

function expand_all_bundles(frm) {
    let package_rows = (frm.doc.items || []).filter((item) => item.item_code);
    if (!package_rows.length) {
        frappe.show_alert({
            message: __('No items in the invoice'),
            indicator: 'orange'
        }, 3);
        return;
    }

    let found = 0;
    let expanded = 0;

    // One package at a time: every unfolding moves the rows below it
    let chain = package_rows.reduce((previous, row) => previous.then(() => {
        return get_bundle(row.item_code).then((bundle) => {
            if (!bundle) return;
            found++;
            if (parts_follow(frm, row, bundle)) return;
            expanded++;
            return add_bundle_components(frm, bundle, row);
        });
    }), Promise.resolve());

    chain.then(() => {
        if (!found) {
            frappe.show_alert({ message: __('No bundles found to expand'), indicator: 'blue' }, 3);
        } else if (expanded) {
            frappe.show_alert({ message: __('Expanded {0} bundle(s)', [expanded]), indicator: 'green' }, 5);
        } else {
            frappe.show_alert({ message: __('All bundles already expanded'), indicator: 'blue' }, 3);
        }
    });
}
