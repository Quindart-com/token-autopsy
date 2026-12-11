export function formatInvoice(customer, cents) {
  if (!Number.isSafeInteger(cents) || cents < 0) {
    throw new RangeError('Expected nonnegative integer cents');
  }
  const digits = String(cents).padStart(3, '0');
  const amount = `$${digits.slice(0, -2)}.${digits.slice(-2)}`;
  return `Invoice for ${customer}: ${amount}`;
}

export function formatRefund(customer, cents) {
  if (!Number.isSafeInteger(cents) || cents < 0) {
    throw new RangeError('Expected nonnegative integer cents');
  }
  const digits = String(cents).padStart(3, '0');
  const amount = `$${digits.slice(0, -2)}.${digits.slice(-2)}`;
  return `Refund for ${customer}: ${amount}`;
}
