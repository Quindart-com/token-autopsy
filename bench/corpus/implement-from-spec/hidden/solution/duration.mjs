export function parseDuration(text) {
  if (typeof text !== 'string' || text === '') {
    throw new TypeError('Expected a duration string');
  }
  const match = /^(?:(0|[1-9][0-9]*)h)?(?:(0|[1-9][0-9]*)m)?(?:(0|[1-9][0-9]*)s)?$/.exec(text);
  if (!match) throw new TypeError('Invalid duration syntax');
  const [, hours = '0', minutes = '0', seconds = '0'] = match;
  const total = BigInt(hours) * 3600n + BigInt(minutes) * 60n + BigInt(seconds);
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('Duration is too large');
  return Number(total);
}
