export function pageCount(totalItems, pageSize) {
  if (!Number.isSafeInteger(totalItems) || totalItems < 0 ||
      !Number.isSafeInteger(pageSize) || pageSize < 1) {
    throw new RangeError('Expected a nonnegative item count and positive page size');
  }
  return Math.floor(totalItems / pageSize);
}
