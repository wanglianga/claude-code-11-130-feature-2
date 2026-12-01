/**
 * Exact rational arithmetic over BigInt.
 *
 * Every coordinate and dimension in the sketchpad is stored as a canonical
 * rational string (terminating decimal when possible, otherwise "n/d").
 * Floating point is only ever used for on-screen placement, never for
 * reasoning about consistency.
 */

function bigAbs(value: bigint): bigint {
  return value < 0n ? -value : value;
}

function gcd(a: bigint, b: bigint): bigint {
  let x = bigAbs(a);
  let y = bigAbs(b);
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x === 0n ? 1n : x;
}

export class Frac {
  readonly n: bigint;
  readonly d: bigint;

  private constructor(n: bigint, d: bigint) {
    this.n = n;
    this.d = d;
  }

  static readonly ZERO = new Frac(0n, 1n);
  static readonly ONE = new Frac(1n, 1n);

  static of(n: bigint | number, d: bigint | number = 1n): Frac {
    let nn = typeof n === 'bigint' ? n : BigInt(n);
    let dd = typeof d === 'bigint' ? d : BigInt(d);
    if (dd === 0n) throw new Error('除以零');
    if (dd < 0n) {
      nn = -nn;
      dd = -dd;
    }
    const g = gcd(nn, dd);
    return new Frac(nn / g, dd / g);
  }

  /** Accepts integers, decimals (".5", "4.", "-3.25") and fractions "a/b". */
  static parse(input: string | Frac): Frac {
    if (input instanceof Frac) return input;
    const s = input.trim();
    if (!s) throw new Error('空数值');
    const slash = s.indexOf('/');
    if (slash >= 0) {
      const left = s.slice(0, slash);
      const right = s.slice(slash + 1);
      return Frac.parse(left).div(Frac.parse(right));
    }
    const m = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))$/.exec(s);
    if (!m) throw new Error(`无法解析数值: ${input}`);
    const sign = m[1] === '-' ? -1n : 1n;
    const intPart = m[2] ?? '';
    const fracPart = m[3] ?? m[4] ?? '';
    const digits = (intPart || '0') + fracPart;
    const scale = 10n ** BigInt(fracPart.length);
    return Frac.of(sign * BigInt(digits), scale);
  }

  static fromNumber(value: number): Frac {
    if (!Number.isFinite(value)) throw new Error('非有限数值');
    return Frac.parse(String(value));
  }

  static zero(): Frac {
    return Frac.ZERO;
  }

  add(other: Frac): Frac {
    return Frac.of(this.n * other.d + other.n * this.d, this.d * other.d);
  }

  sub(other: Frac): Frac {
    return Frac.of(this.n * other.d - other.n * this.d, this.d * other.d);
  }

  mul(other: Frac): Frac {
    return Frac.of(this.n * other.n, this.d * other.d);
  }

  div(other: Frac): Frac {
    if (other.n === 0n) throw new Error('除以零');
    return Frac.of(this.n * other.d, this.d * other.n);
  }

  neg(): Frac {
    return new Frac(-this.n, this.d);
  }

  abs(): Frac {
    return this.n < 0n ? this.neg() : this;
  }

  eq(other: Frac): boolean {
    return this.n === other.n && this.d === other.d;
  }

  isZero(): boolean {
    return this.n === 0n;
  }

  isNegative(): boolean {
    return this.n < 0n;
  }

  sign(): -1 | 0 | 1 {
    if (this.n === 0n) return 0;
    return this.n < 0n ? -1 : 1;
  }

  cmp(other: Frac): -1 | 0 | 1 {
    const left = this.n * other.d;
    const right = other.n * this.d;
    if (left === right) return 0;
    return left < right ? -1 : 1;
  }

  /** Exact terminating decimal, or null when the expansion is repeating. */
  toDecimalString(): string | null {
    if (this.d === 1n) return this.n.toString();
    let dd = this.d;
    let twos = 0;
    let fives = 0;
    while (dd % 2n === 0n) {
      dd /= 2n;
      twos += 1;
    }
    while (dd % 5n === 0n) {
      dd /= 5n;
      fives += 1;
    }
    if (dd !== 1n) return null;
    const k = Math.max(twos, fives);
    const scale = 10n ** BigInt(k);
    const magnitude = (this.n < 0n ? -this.n : this.n) * scale / this.d;
    const digits = magnitude.toString().padStart(k + 1, '0');
    const intPart = digits.slice(0, digits.length - k);
    const fracPart = digits.slice(digits.length - k).replace(/0+$/, '');
    const sign = this.n < 0n ? '-' : '';
    return sign + intPart + (fracPart ? `.${fracPart}` : '');
  }

  /** Canonical persisted form: exact decimal when terminating, else n/d. */
  toCanonical(): string {
    return this.toDecimalString() ?? `${this.n}/${this.d}`;
  }

  toString(): string {
    return this.toCanonical();
  }

  /** Human readable label with an approximation for repeating values. */
  toDisplay(maxDecimals = 6): string {
    const decimal = this.toDecimalString();
    if (decimal !== null) return decimal;
    const approx = Number(this.n) / Number(this.d);
    if (!Number.isFinite(approx)) return `${this.n}/${this.d}`;
    const rounded = approx.toFixed(maxDecimals).replace(/0+$/, '').replace(/\.$/, '');
    return `${this.n}/${this.d} (≈${rounded})`;
  }
}

export function f(value: string | number | bigint | Frac): Frac {
  if (value instanceof Frac) return value;
  if (typeof value === 'bigint') return Frac.of(value);
  if (typeof value === 'number') return Frac.fromNumber(value);
  return Frac.parse(value);
}

export const ZERO = Frac.ZERO;
export const ONE = Frac.ONE;

export function sum(values: Frac[]): Frac {
  return values.reduce((acc, value) => acc.add(value), Frac.ZERO);
}

export function dot(a: Frac[], b: Frac[]): Frac {
  let total = Frac.ZERO;
  for (let i = 0; i < a.length; i += 1) {
    if (!a[i].isZero() && !b[i].isZero()) total = total.add(a[i].mul(b[i]));
  }
  return total;
}
