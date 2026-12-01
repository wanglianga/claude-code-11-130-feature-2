import { Frac } from './fraction';

/**
 * Exact linear algebra over Frac. No floating point anywhere: consistency,
 * ranks and least-displacement solutions are decided symbolically.
 */

export interface Equation {
  coeffs: Frac[];
  rhs: Frac;
  /** Constraint ids (or synthetic drag ids) that produced this row. */
  sources: string[];
}

export interface ReducedSystem {
  rows: Frac[][];
  rhs: Frac[];
  rowSources: string[][];
  ncols: number;
  pivots: number[];
  freeCols: number[];
  rank: number;
  inconsistent: boolean;
  /** Witness sources extracted from an inconsistent reduced row. */
  witness: string[] | null;
}

function cloneRow(row: Frac[]): Frac[] {
  return row.slice();
}

export function rref(
  inputRows: Frac[][],
  inputRhs: Frac[],
  ncols: number,
  inputSources?: string[][],
): ReducedSystem {
  const rows = inputRows.map(cloneRow);
  const rhs = inputRhs.slice();
  const rowSources = rows.map((_, i) => (inputSources?.[i] ? inputSources[i].slice() : []));
  let pivotRow = 0;
  const pivots: number[] = [];

  for (let col = 0; col < ncols && pivotRow < rows.length; col += 1) {
    let found = -1;
    for (let r = pivotRow; r < rows.length; r += 1) {
      if (!rows[r][col].isZero()) {
        found = r;
        break;
      }
    }
    if (found < 0) continue;
    if (found !== pivotRow) {
      [rows[found], rows[pivotRow]] = [rows[pivotRow], rows[found]];
      [rhs[found], rhs[pivotRow]] = [rhs[pivotRow], rhs[found]];
      [rowSources[found], rowSources[pivotRow]] = [rowSources[pivotRow], rowSources[found]];
    }
    const pivot = rows[pivotRow][col];
    if (!pivot.eq(Frac.ONE)) {
      for (let c = col; c < ncols; c += 1) rows[pivotRow][c] = rows[pivotRow][c].div(pivot);
      rhs[pivotRow] = rhs[pivotRow].div(pivot);
    }
    for (let r = 0; r < rows.length; r += 1) {
      if (r === pivotRow) continue;
      const factor = rows[r][col];
      if (factor.isZero()) continue;
      for (let c = col; c < ncols; c += 1) {
        const sub = factor.mul(rows[pivotRow][c]);
        rows[r][c] = rows[r][c].sub(sub);
      }
      rhs[r] = rhs[r].sub(factor.mul(rhs[pivotRow]));
      const merged = new Set(rowSources[r]);
      for (const source of rowSources[pivotRow]) merged.add(source);
      rowSources[r] = [...merged];
    }
    pivots.push(col);
    pivotRow += 1;
  }

  let inconsistent = false;
  let witness: string[] | null = null;
  for (let r = 0; r < rows.length; r += 1) {
    const allZero = rows[r].every((value) => value.isZero());
    if (allZero && !rhs[r].isZero()) {
      inconsistent = true;
      witness = rowSources[r].slice();
      break;
    }
  }

  const pivotSet = new Set(pivots);
  const freeCols: number[] = [];
  for (let c = 0; c < ncols; c += 1) if (!pivotSet.has(c)) freeCols.push(c);

  // rank is the number of pivot columns. Counting the whole elimination would
  // overcount when a pivot block has more rows than columns.
  const rank = pivots.length;

  return {
    rows,
    rhs,
    rowSources,
    ncols,
    pivots,
    freeCols,
    rank,
    inconsistent,
    witness,
  };
}

export function isConsistent(equations: Equation[], ncols: number): boolean {
  if (equations.length === 0) return true;
  const reduced = rref(
    equations.map((e) => e.coeffs),
    equations.map((e) => e.rhs),
    ncols,
    equations.map((e) => e.sources),
  );
  return !reduced.inconsistent;
}

/** One exact solution (free variables set to zero). */
export function particularSolution(reduced: ReducedSystem): Frac[] {
  const x = Array.from({ length: reduced.ncols }, () => Frac.ZERO);
  for (let r = 0; r < reduced.pivots.length; r += 1) {
    x[reduced.pivots[r]] = reduced.rhs[r];
  }
  return x;
}

/** Basis of the nullspace, one vector per free column. */
export function nullspaceBasis(reduced: ReducedSystem): Frac[][] {
  const basis: Frac[][] = [];
  for (const freeCol of reduced.freeCols) {
    const vector = Array.from({ length: reduced.ncols }, () => Frac.ZERO);
    vector[freeCol] = Frac.ONE;
    for (let r = 0; r < reduced.pivots.length; r += 1) {
      vector[reduced.pivots[r]] = reduced.rows[r][freeCol].neg();
    }
    basis.push(vector);
  }
  return basis;
}

/** Solve a square system exactly (Gauss-Jordan). Returns null if singular. */
export function solveSquare(matrix: Frac[][], rhs: Frac[]): Frac[] | null {
  const n = matrix.length;
  if (n === 0) return [];
  const reduced = rref(matrix, rhs, n);
  if (reduced.inconsistent) return null;
  if (reduced.rank < n) return null;
  const x = Array.from({ length: n }, () => Frac.ZERO);
  for (let r = 0; r < reduced.pivots.length; r += 1) x[reduced.pivots[r]] = reduced.rhs[r];
  return x;
}

export interface MinNormResult {
  ok: boolean;
  x?: Frac[];
  witness?: string[];
}

/**
 * Among all solutions of the system, return the one minimising
 * ||x - anchor||^2 (exact rationals, normal equations solved exactly).
 */
export function minNormSolution(
  equations: Equation[],
  ncols: number,
  anchor: Frac[],
): MinNormResult {
  const reduced = rref(
    equations.map((e) => e.coeffs),
    equations.map((e) => e.rhs),
    ncols,
    equations.map((e) => e.sources),
  );
  if (reduced.inconsistent) {
    return { ok: false, witness: reduced.witness ?? [] };
  }
  const xp = particularSolution(reduced);
  const basis = nullspaceBasis(reduced);
  if (basis.length === 0) return { ok: true, x: xp };

  const residual = anchor.map((value, i) => value.sub(xp[i]));
  const k = basis.length;
  const normal: Frac[][] = [];
  const hVec: Frac[] = [];
  for (let i = 0; i < k; i += 1) {
    normal.push([]);
    let hi = Frac.ZERO;
    for (let col = 0; col < ncols; col += 1) {
      if (!basis[i][col].isZero() && !residual[col].isZero()) {
        hi = hi.add(basis[i][col].mul(residual[col]));
      }
    }
    hVec.push(hi);
  }
  for (let i = 0; i < k; i += 1) {
    for (let j = 0; j <= i; j += 1) {
      let value = Frac.ZERO;
      for (let col = 0; col < ncols; col += 1) {
        if (!basis[i][col].isZero() && !basis[j][col].isZero()) {
          value = value.add(basis[i][col].mul(basis[j][col]));
        }
      }
      normal[i][j] = value;
      if (i !== j) {
        normal[j][i] = value;
      }
    }
  }
  const z = solveSquare(normal, hVec);
  if (!z) {
    // The nullspace basis is independent by construction; this is unreachable.
    return { ok: false, witness: reduced.witness ?? [] };
  }
  const x = xp.slice();
  for (let i = 0; i < k; i += 1) {
    if (z[i].isZero()) continue;
    for (let col = 0; col < ncols; col += 1) {
      if (!basis[i][col].isZero()) x[col] = x[col].add(z[i].mul(basis[i][col]));
    }
  }
  return { ok: true, x };
}

/** Exact check that a vector satisfies every equation. */
export function satisfies(equations: Equation[], x: Frac[]): boolean {
  for (const eq of equations) {
    let total = Frac.ZERO;
    for (let i = 0; i < eq.coeffs.length; i += 1) {
      if (!eq.coeffs[i].isZero() && !x[i].isZero()) total = total.add(eq.coeffs[i].mul(x[i]));
    }
    if (!total.eq(eq.rhs)) return false;
  }
  return true;
}

/**
 * Greedily shrink an inconsistent source set to a minimal one. Each source is
 * re-tested by solving the subset exactly, so the returned set is a genuine
 * proof of infeasibility, not a floating point judgement.
 */
export function minimalWitness(
  candidates: string[],
  equationsBySource: Map<string, Equation[]>,
  ncols: number,
): string[] {
  let current = [...new Set(candidates)];
  const equationsFor = (sources: string[]): Equation[] => {
    const eqs: Equation[] = [];
    for (const id of sources) eqs.push(...(equationsBySource.get(id) ?? []));
    return eqs;
  };
  // Invariant: `current` is infeasible. Drop any source whose removal keeps it
  // infeasible; the survivors are an irreducible proof of contradiction.
  let changed = true;
  while (changed) {
    changed = false;
    for (const source of [...current]) {
      const trial = current.filter((id) => id !== source);
      if (!isConsistent(equationsFor(trial), ncols)) {
        current = trial;
        changed = true;
      }
    }
  }
  return current;
}
