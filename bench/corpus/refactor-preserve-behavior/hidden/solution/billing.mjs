function formatMoney(cents) {
  if (!Number.isSafeInteger(cents) || cents < 0) {
    throw new RangeError('Expected nonnegative integer cents');
  }
  const digits = String(cents).padStart(3, '0');
  return `$${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

export function formatInvoice(customer, cents) {
  const amount = formatMoney(cents);
  return `Invoice for ${customer}: ${amount}`;
}

export function formatRefund(customer, cents) {
  const amount = formatMoney(cents);
  return `Refund for ${customer}: ${amount}`;
}
