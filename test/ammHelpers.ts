import { time } from "@nomicfoundation/hardhat-network-helpers";

export const E18 = 10n ** 18n;
export const MIN_LIQ = 1000n;
export const DEAD = "0x000000000000000000000000000000000000dEaD";

/** Reference implementations, in plain BigInt, of the pricing the contracts must match exactly. */
export function amountOut(amountIn: bigint, reserveIn: bigint, reserveOut: bigint): bigint {
  const withFee = amountIn * 997n;
  return (withFee * reserveOut) / (reserveIn * 1000n + withFee);
}
export function amountIn(out: bigint, reserveIn: bigint, reserveOut: bigint): bigint {
  return (reserveIn * out * 1000n) / ((reserveOut - out) * 997n) + 1n;
}
export function sqrt(n: bigint): bigint {
  if (n < 2n) return n;
  let x = n;
  let y = (x + 1n) / 2n;
  while (y < x) {
    x = y;
    y = (x + n / x) / 2n;
  }
  return x;
}

export const deadline = async (secs = 3600) => (await time.latest()) + secs;

