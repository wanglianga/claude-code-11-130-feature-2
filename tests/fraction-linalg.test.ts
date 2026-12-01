import { describe, expect, it } from 'vitest';
import { Frac, f } from '../src/core/fraction';
import { minNormSolution, rref, satisfies, minimalWitness } from '../src/core/linalg';

describe('Frac', () => {
  it('normalises sign and reduces', () => {
    expect(f('-4/8').toCanonical()).toBe('-0.5');
    expect(f('1/3').toCanonical()).toBe('1/3');
    expect(f('4/2').toCanonical()).toBe('2');
  });

  it('parses decimals and fractions exactly', () => {
    expect(f('0.1').add(f('0.2')).toCanonical()).toBe('0.3');
    expect(f('.25').toCanonical()).toBe('0.25');
    expect(f('4.').toCanonical()).toBe('4');
    expect(f('-1.5/0.5').toCanonical()).toBe('-3');
  });

  it('rejects garbage', () => {
    expect(() => f('1e-3')).toThrow();
    expect(() => f('abc')).toThrow();
    expect(() => f('1/0')).toThrow();
  });

  it('round-trips canonical forms', () => {
    for (const s of ['0', '-7', '0.125', '-3.5', '2/3']) {
      expect(f(f(s).toCanonical()).toCanonical()).toBe(s);
    }
  });

  it('compares exactly', () => {
    expect(f('1/3').cmp(f('0.333333'))).toBe(1);
    expect(f('1/3').eq(f('2/6'))).toBe(true);
  });

  it('displays repeating decimals with approximation', () => {
    expect(f('2/3').toDisplay()).toContain('≈');
  });
});

describe('linalg', () => {
  const eq = (coeffs: string[], rhs: string, sources: string[] = []) => ({
    coeffs: coeffs.map((c) => f(c)),
    rhs: f(rhs),
    sources,
  });

  it('detects exact inconsistency even when residual is tiny', () => {
    // x - y = 0.333333... style: 3x = 1 and x = 0.333333 must clash exactly.
    const system = [eq(['3', '0'], '1'), eq(['1', '0'], '0.333333')];
    const reduced = rref(system.map((s) => s.coeffs), system.map((s) => s.rhs), 2);
    expect(reduced.inconsistent).toBe(true);
  });

  it('finds minimum displacement solution', () => {
    // x0 = x1 + 4 ; anchor (0,0) -> (2, -2) is the min displacement solution.
    const system = [eq(['1', '-1'], '4')];
    const res = minNormSolution(system, 2, [Frac.ZERO, Frac.ZERO]);
    expect(res.ok).toBe(true);
    expect(res.x!.map((v) => v.toCanonical())).toEqual(['2', '-2']);
  });

  it('shrinks witness to an irreducible set', () => {
    const equations = [eq(['1', '0'], '1', ['A']), eq(['1', '0'], '2', ['B']), eq(['0', '1'], '5', ['C'])];
    const bySource = new Map<string, typeof equations>();
    for (const e of equations) bySource.set(e.sources[0], [e]);
    const reduced = rref(equations.map((e) => e.coeffs), equations.map((e) => e.rhs), 2, equations.map((e) => e.sources));
    expect(reduced.witness).toBeTruthy();
    const witness = minimalWitness(reduced.witness!, bySource, 2);
    expect(witness.sort()).toEqual(['A', 'B']);
  });

  it('verifies satisfaction exactly', () => {
    const system = [eq(['1', '1'], '4')];
    expect(satisfies(system, [f('1.5'), f('2.5')])).toBe(true);
    expect(satisfies(system, [f('1.5'), f('2.5000001')])).toBe(false);
  });
});
