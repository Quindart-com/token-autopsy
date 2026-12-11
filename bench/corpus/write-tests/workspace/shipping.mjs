export function shippingCost(subtotalCents, expedited = false) {
  if (!Number.isSafeInteger(subtotalCents) || subtotalCents < 0) {
    throw new RangeError('Expected a nonnegative integer subtotal');
  }
  const standard = subtotalCents >= 5000 ? 0 : 599;
  return standard + (expedited ? 1200 : 0);
}
