import { describe, expect, it } from 'vitest';
import { runAssemblyAcceptance } from '../src/core/assemblyAcceptance';

describe('assembly acceptance report', () => {
  it('all steps pass', () => {
    const report = runAssemblyAcceptance();
    for (const step of report.steps) {
      if (!step.pass) console.error(step.id, step.details.join(' | '));
    }
    expect(report.steps.map((s) => s.id)).toEqual([
      'baseline-6',
      'adopt-width-5-gives-7',
      'release-stays-6',
      'cabinet-gap-then-template',
      'located-errors',
      'export-svg',
      'reopen-provenance',
    ]);
    expect(report.allPassed).toBe(true);
  });
});
