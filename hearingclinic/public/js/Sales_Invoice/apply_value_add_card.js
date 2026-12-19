/**
 * Value Add Card functionality for Sales Invoice
 *
 * The server works out the payments (card first, other methods for the rest),
 * so the form is saved after every change to show the right amounts.
 */

frappe.ui.form.on('Sales Invoice', {
    refresh: function(frm) {
        add_value_add_card_buttons(frm);
    },

    pos_profile: function(frm) {
        if (frm.doc.value_add_card) {
            save_card_invoice(frm);
            return;
        }

        if (frm.doc.pos_profile && frm.doc.is_pos) {
            frappe.call({
                method: 'frappe.client.get',
                args: {
                    doctype: 'POS Profile',
                    name: frm.doc.pos_profile
                },
                callback: function(r) {
                    if (r.message) {
                        let pos_profile = r.message;

                        // Clear existing payments
                        frm.clear_table('payments');

                        // Add payments from POS Profile
                        if (pos_profile.payments && pos_profile.payments.length > 0) {
                            pos_profile.payments.forEach(function(payment_method) {
                                let payment_row = frm.add_child('payments');
                                payment_row.mode_of_payment = payment_method.mode_of_payment;
                                payment_row.default = payment_method.default || 0;

                                // Get the account for this payment method
                                frappe.call({
                                    method: 'erpnext.accounts.doctype.sales_invoice.sales_invoice.get_bank_cash_account',
                                    args: {
                                        mode_of_payment: payment_method.mode_of_payment,
                                        company: frm.doc.company
                                    },
                                    async: false,
                                    callback: function(r2) {
                                        if (r2.message) {
                                            payment_row.account = r2.message.account;
                                            payment_row.type = r2.message.account_type;
                                        }
                                    }
                                });
                            });

                            // Refresh the payments table
                            frm.refresh_field('payments');
                            console.log('POS Profile payments applied:', pos_profile.name);
                        }
                    }
                }
            });
        }
    }
});

function add_value_add_card_buttons(frm) {
    if (frm.doc.docstatus === 0 && !frm.doc.is_return) {
        frm.add_custom_button(__('Apply Value Add Card'), function() {
            show_value_add_card_dialog(frm);
        }, __('Actions'));

        if (frm.doc.value_add_card) {
            frm.add_custom_button(__('Remove Value Add Card'), function() {
                remove_value_add_card(frm);
            }, __('Actions'));
        }
    }

    if (frm.doc.value_add_card) {
        frm.set_df_property('pos_profile', 'reqd', 0);
        show_card_info(frm);
    }
}

/**
 * Show dialog to select a Value Add Card
 */
function show_value_add_card_dialog(frm) {
    frappe.prompt([
        {
            fieldname: 'value_add_card',
            fieldtype: 'Link',
            label: __('Value Add Card'),
            options: 'Value Add Card',
            reqd: 1,
            get_query: function() {
                return {
                    filters: {
                        'customer': frm.doc.customer,
                        'status': ['in', ['Active', 'Partially Used']],
                        'current_balance': ['>', 0]
                    }
                };
            }
        }
    ], function(values) {
        apply_value_add_card(frm, values.value_add_card);
    }, __('Select Value Add Card'), __('Apply'));
}

async function apply_value_add_card(frm, card_name) {
    await frm.set_value('value_add_card', card_name);
    await frm.set_value('custom_partial_payment_amount', 0);
    frm.set_df_property('pos_profile', 'reqd', 0);
    save_card_invoice(frm);
}

async function remove_value_add_card(frm) {
    await frm.set_value('value_add_card', '');
    await frm.set_value('card_amount_used', 0);
    await frm.set_value('custom_partial_payment_amount', 0);
    await frm.set_value('is_pos', 0);
    await frm.set_value('pos_profile', '');
    frm.clear_table('payments');
    frm.refresh_field('payments');
    await frm.save();
    frappe.show_alert({ message: __('Value Add Card removed. Choose how the customer pays.'), indicator: 'blue' });
}

/** Save once ERPNext's own handlers have finished, then say what is left to pay. */
function save_card_invoice(frm) {
    clearTimeout(frm._vac_save);
    frm._vac_save = setTimeout(function() {
        frappe.after_ajax(async function() {
            if (!frm.doc.value_add_card || frm.doc.docstatus !== 0 || !frm.is_dirty()) {
                return;
            }
            await frm.save();

            const total = frm.doc.rounded_total || frm.doc.grand_total;
            const left = flt(total - frm.doc.paid_amount, precision('grand_total', frm.doc));
            if (left > 0) {
                frappe.msgprint({
                    title: __('Additional Payment Required'),
                    message: __('{0} is not covered yet. Select a POS Profile to take the payment now, or submit and collect it later.',
                        [format_currency(left, frm.doc.currency)]),
                    indicator: 'orange'
                });
            }
        });
    }, 500);
}

/**
 * Display card information in the form
 */
function show_card_info(frm) {
    if (!frm.doc.value_add_card) return;

    frappe.call({
        method: 'frappe.client.get',
        args: {
            doctype: 'Value Add Card',
            name: frm.doc.value_add_card
        },
        callback: function(r) {
            if (r.message) {
                let card = r.message;

                // Create info display in the form
                let info_html = `
                    <div class="alert alert-info">
                        <strong>${__('Value Add Card')}: ${card.name}</strong><br>
                        ${__('Balance')}: ${format_currency(card.current_balance)}<br>
                        ${__('Status')}: ${card.status}
                    </div>
                `;

                // You can add this to a custom HTML field or show as message
                frm.dashboard.add_comment(info_html, 'blue', true);
            }
        }
    });
}

