/** An exact decimal number of dollars, stored as an integer and a decimal scale. */
export interface Dollars {
  units: bigint;
  scale: number;
}

export const zeroDollars: Dollars = { units: 0n, scale: 0 };

export function dollarsPerToken(ratePerMTok: number): Dollars {
  const [decimal = '', exponent = '0'] = ratePerMTok.toString().split('e');
  const point = decimal.indexOf('.');
  const fractionalDigits = point === -1 ? 0 : decimal.length - point - 1;
  return {
    units: BigInt(decimal.replace('.', '')),
    scale: fractionalDigits - Number(exponent) + 6,
  };
}

export function addDollars(left: Dollars, right: Dollars): Dollars {
  if (left.units === 0n) return right;
  if (right.units === 0n) return left;
  const scale = Math.max(left.scale, right.scale);
  return {
    units: left.units * 10n ** BigInt(scale - left.scale) + right.units * 10n ** BigInt(scale - right.scale),
    scale,
  };
}

export function toUsd(amount: Dollars): number {
  return Number(`${amount.units}e${-amount.scale}`);
}
