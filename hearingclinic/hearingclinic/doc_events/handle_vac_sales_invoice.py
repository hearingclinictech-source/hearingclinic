import frappe
from frappe import _
from frappe.utils import flt, fmt_money
from erpnext.accounts.doctype.sales_invoice.sales_invoice import get_bank_cash_account

CARD_MODE = "Value Add Card"

def validate(doc, method):
    """Make the card a normal payment on the invoice, so ERPNext books it.

    The card pays first; other payment methods cover at most what is left.
    For return invoices, validates that the card payment was copied from the original.
    """
    if not doc.value_add_card:
        if doc.docstatus != 2 and not doc.is_return:
            drop_card_payment(doc)
        return

    # On submit too: validate runs with docstatus 1 then
    validate_card_customer(doc)

    if doc.is_return:
        if doc.docstatus == 0:
            # Prevents ERPNext from trying to update the original invoice's outstanding
            doc.update_outstanding_for_self = 0
            validate_return_vac_payment(doc)
        return

    # A return only gives money back to the card, which is fine for a card cancelled since
    if frappe.db.get_value("Value Add Card", doc.value_add_card, "status") == "Cancelled":
        frappe.throw(_("Value Add Card {0} is cancelled and cannot be used for payment.").format(doc.value_add_card))

    apply_card_payment(doc)


def drop_card_payment(doc):
    """Remove the card payment from an invoice that no longer has a card"""
    rows = [p for p in doc.payments if p.mode_of_payment == CARD_MODE]
    for row in rows:
        doc.remove(row)
    if rows:
        doc.card_amount_used = 0
        recalculate(doc)


def apply_card_payment(doc):
    precision = doc.precision("grand_total")
    total = flt(doc.rounded_total or doc.grand_total, precision)
    balance = flt(frappe.db.get_value("Value Add Card", doc.value_add_card, "current_balance"))
    card_amount = flt(max(min(balance, total), 0), precision)
    remainder = flt(total - card_amount, precision)
    warn_if_balance_dropped(doc, balance)

    others = sorted(
        (p for p in doc.payments if p.mode_of_payment != CARD_MODE),
        key=lambda p: not p.default,
    )
    card_rows = [p for p in doc.payments if p.mode_of_payment == CARD_MODE]
    entered = sum(flt(p.amount) for p in others)
    partial = flt(doc.custom_partial_payment_amount, precision)

    if remainder <= 0:
        if entered > 0:
            frappe.msgprint(_("The Value Add Card covers the invoice. Other payments were removed."))
        amounts = [0] * len(others)
        doc.custom_partial_payment_amount = 0
    elif others and (partial > 0 or entered <= 0):
        # The amount asked for, or else the whole remainder, on the default method
        first = min(partial, remainder) if partial > 0 else remainder
        amounts = [first] + [0] * (len(others) - 1)
    else:
        # Keep what was entered, but never more than the remainder
        amounts, left = [], remainder
        for row in others:
            amounts.append(min(flt(row.amount), left))
            left = flt(left - amounts[-1], precision)

    for row, amount in zip(others, amounts):
        if amount > 0:
            set_amount(doc, row, amount)
        else:
            doc.remove(row)

    if card_amount > 0:
        row = card_rows[0] if card_rows else doc.append("payments", {"mode_of_payment": CARD_MODE})
        # The account is a setting on the Mode of Payment
        row.account = get_bank_cash_account(CARD_MODE, doc.company)["account"]
        row.type = "Cash"
        set_amount(doc, row, card_amount)
        # ERPNext only books payments of POS invoices
        doc.is_pos = 1
    else:
        for row in card_rows:
            doc.remove(row)
        # An empty card and nothing else: ERPNext refuses a POS invoice without a payment
        if not doc.payments:
            doc.is_pos = 0

    for idx, row in enumerate(doc.payments, 1):
        row.idx = idx

    doc.card_amount_used = card_amount
    recalculate(doc)


def warn_if_balance_dropped(doc, balance):
    """Say so when the card no longer holds what this invoice was saved to take from it,
    because another invoice used it in the meantime. The rest stays open.
    """
    saved = doc.get_doc_before_save()
    expected = flt(saved.card_amount_used) if saved and saved.value_add_card == doc.value_add_card else 0
    if balance >= expected:
        return

    frappe.msgprint(
        _("Value Add Card {0} does not have enough balance: it holds {1}, but {2} was to be paid with it. "
          "The difference stays open on this invoice.").format(
            doc.value_add_card,
            fmt_money(balance, currency=doc.currency),
            fmt_money(expected, currency=doc.currency),
        ),
        title=_("Card Balance Too Low"),
        indicator="orange",
    )


def set_amount(doc, row, amount):
    row.amount = amount
    row.base_amount = flt(amount * flt(doc.conversion_rate or 1), row.precision("base_amount"))


def recalculate(doc):
    """ERPNext has already worked out paid, outstanding and status before this hook"""
    doc.calculate_taxes_and_totals()
    doc.is_partial_payment = 1 if doc.is_pos and doc.paid_amount > 0 and doc.outstanding_amount > 0 else 0
    doc.custom_amount_paid_this_transaction = doc.paid_amount
    doc.set_status()


def validate_card_customer(doc):
    """A card may only pay for its own customer's invoices"""
    if frappe.db.get_value("Value Add Card", doc.value_add_card, "customer") != doc.customer:
        frappe.throw(f"Value Add Card {doc.value_add_card} does not belong to customer {doc.customer}")


def validate_return_vac_payment(doc):
    """Validate that VAC payment was properly copied to return invoice

    Args:
        doc: Return Sales Invoice document with is_return=True

    Raises:
        frappe.ValidationError: If VAC payment is missing or incorrect
    """
    if not doc.return_against:
        frappe.throw("Return invoice must have 'Return Against' field set")

    # Get original invoice
    try:
        original = frappe.get_doc("Sales Invoice", doc.return_against)
    except Exception:
        frappe.throw(f"Original invoice {doc.return_against} not found")

    # Check if original had VAC payment
    original_vac_payment = None
    for payment in original.payments:
        if payment.mode_of_payment == "Value Add Card":
            original_vac_payment = payment
            break

    if not original_vac_payment:
        frappe.throw(
            f"Original invoice {doc.return_against} did not use Value Add Card payment. "
            "Please remove the Value Add Card from this return invoice."
        )

    # Check if return invoice has VAC payment
    return_vac_payments = [p for p in doc.payments if p.mode_of_payment == "Value Add Card"]

    if not return_vac_payments:
        frappe.throw(
            "Value Add Card payment is missing from return invoice. "
            f"Expected refund amount: {frappe.format_value(original_vac_payment.amount, dict(fieldtype='Currency'))}. "
            "Please check that the payment was copied correctly from the original invoice."
        )

    # Validate amount matches (negated)
    return_vac_payment = return_vac_payments[0]
    expected_amount = -1 * original_vac_payment.amount

    if abs(abs(return_vac_payment.amount) - abs(expected_amount)) > 0.01:  # Allow for rounding
        frappe.throw(
            f"Value Add Card refund amount mismatch. "
            f"Expected: {frappe.format_value(expected_amount, dict(fieldtype='Currency'))}, "
            f"Got: {frappe.format_value(return_vac_payment.amount, dict(fieldtype='Currency'))}. "
            "Please check the payment amount in the return invoice."
        )

def on_submit(doc, method):
    """Handle Value Add Card payment on invoice submission"""
    if not doc.value_add_card:
        return

    try:
        card = frappe.get_doc("Value Add Card", doc.value_add_card)

        # For return invoices, credit the card
        if doc.is_return:
            process_return_refund(doc, card)
            return

        # For regular invoices, charge the card
        process_regular_payment(doc, card)

    except Exception as e:
        frappe.log_error(f"Error processing Value Add Card: {str(e)}")
        frappe.throw(f"Failed to process Value Add Card payment: {str(e)}")


def process_return_refund(doc, card):
    """Process VAC refund for return invoice

    Args:
        doc: Return Sales Invoice document
        card: Value Add Card document

    Raises:
        frappe.ValidationError: If refund cannot be processed
    """
    # Get the VAC payment amount from the return invoice (will be negative)
    vac_payment_amount = 0
    for payment in doc.payments:
        if payment.mode_of_payment == "Value Add Card":
            vac_payment_amount = abs(payment.amount)  # Convert negative to positive for refund
            break

    if vac_payment_amount == 0:
        frappe.throw(
            "Value Add Card payment amount is zero or not found in return invoice. "
            "Cannot process refund. Please check the payment details."
        )

    # Add refund transaction to the card
    result = card.add_transaction(
        transaction_type="Refund",
        amount=vac_payment_amount,
        reference_doctype="Sales Invoice",
        reference_name=doc.name,
        remarks=f"Refund for return invoice {doc.name} (against {doc.return_against})"
    )

    # Update sales invoice
    doc.db_set("card_amount_used", -vac_payment_amount, update_modified=False)

    # Note: We don't call add_vac_to_pos_payments() here because the payment
    # was already copied from the original invoice by ERPNext's make_return_doc()
    # Adding it again would modify the submitted document and trigger validation errors

    frappe.msgprint(
        f"Value Add Card credited: {frappe.format_value(vac_payment_amount, dict(fieldtype='Currency'))}. "
        f"New balance: {frappe.format_value(result['balance_after'], dict(fieldtype='Currency'))}",
        indicator="blue"
    )


def process_regular_payment(doc, card):
    """Take the invoice's card payment off the card

    The invoice itself already carries the payment, booked by ERPNext.
    """
    amount = sum(flt(p.amount) for p in doc.payments if p.mode_of_payment == CARD_MODE)

    if amount <= 0:
        frappe.msgprint(
            _("Value Add Card has zero balance. No payment was processed from the card."),
            indicator="orange"
        )
        return

    balance = flt(frappe.db.get_value("Value Add Card", card.name, "current_balance", for_update=True))
    if amount > balance:
        frappe.throw(_("The card balance is now lower than the card payment. Save the invoice again."))

    result = card.add_transaction(
        transaction_type="Purchase",
        amount=amount,
        reference_doctype="Sales Invoice",
        reference_name=doc.name,
        remarks=f"Payment for invoice {doc.name}"
    )

    frappe.msgprint(
        _("Value Add Card charged: {0}. Remaining balance: {1}.").format(
            frappe.format_value(amount, dict(fieldtype="Currency")),
            frappe.format_value(result["balance_after"], dict(fieldtype="Currency")),
        ),
        indicator="green"
    )


def on_cancel(doc, method):
    """Reverse Value Add Card transaction on invoice cancellation"""
    if not doc.value_add_card:
        return

    try:
        card = frappe.get_doc("Value Add Card", doc.value_add_card)

        # Use the card's remove_transaction method
        result = card.remove_transaction(
            reference_doctype="Sales Invoice",
            reference_name=doc.name
        )

        if result:
            # For return invoices, cancellation means we remove the credit (deduct from card)
            # For regular invoices, cancellation means we restore the amount (credit to card)
            if doc.is_return:
                frappe.msgprint(
                    f"Return cancelled: Amount {frappe.format_value(result['amount_restored'], dict(fieldtype='Currency'))} deducted from card. "
                    f"New balance: {frappe.format_value(result['new_balance'], dict(fieldtype='Currency'))}",
                    indicator="orange"
                )
            else:
                frappe.msgprint(
                    f"Amount {frappe.format_value(result['amount_restored'], dict(fieldtype='Currency'))} restored. "
                    f"New balance: {frappe.format_value(result['new_balance'], dict(fieldtype='Currency'))}",
                    indicator="blue"
                )

        # Always remove VAC payment entry (regardless of is_pos status)
        frappe.db.delete("Sales Invoice Payment", {
            "parent": doc.name,
            "mode_of_payment": "Value Add Card"
        })

    except Exception as e:
        frappe.log_error(f"Error cancelling transaction: {str(e)}")
        frappe.throw(f"Failed to cancel transaction: {str(e)}")
