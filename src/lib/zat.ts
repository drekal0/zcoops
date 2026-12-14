/**
 * Exact ZEC <-> zatoshi conversion. Money is never handled as a float:
 * amounts are stored as decimal strings and all arithmetic is done on bigint
 * zatoshis (1 ZEC = 100,000,000 zat).
 */

export const ZAT_PER_ZEC = 100_000_000n;

/** Parse a ZEC amount ("0.01", "1", 0.5) into exact zatoshis. Throws on bad input. */
export function toZat(v: string | number | bigint): bigint {
  if (typeof v === "bigint") return v;
  const s = (typeof v === "number" ? v.toFixed(8) : String(v)).trim();
  const m = /^(-)?(\d+)(?:\.(\d{0,8})\d*)?$/.exec(s);
  if (!m) throw new Error(`Invalid ZEC amount: ${v}`);
  const neg = !!m[1];
  const whole = BigInt(m[2]);
  const frac = BigInt((m[3] || "").padEnd(8, "0"));
  const z = whole * ZAT_PER_ZEC + frac;
  return neg ? -z : z;
}

/** Format zatoshis as a ZEC decimal string with 8 places. */
export function fromZat(z: bigint | number): string {
  const n = typeof z === "number" ? BigInt(Math.trunc(z)) : z;
  const neg = n < 0n;
  const a = neg ? -n : n;
  const whole = a / ZAT_PER_ZEC;
  const frac = (a % ZAT_PER_ZEC).toString().padStart(8, "0");
  return `${neg ? "-" : ""}${whole}.${frac}`;
}

export function sumZat(values: (string | number | bigint)[]): bigint {
  return values.reduce<bigint>((acc, v) => acc + toZat(v), 0n);
}
