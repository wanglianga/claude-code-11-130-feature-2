import { describe, expect, it } from 'vitest';
import { runAcceptance } from '../src/core/acceptance';
import { buildRectangleDoc } from '../src/core/scenarios';
import { exportSketchSvg } from '../src/core/exportSvg';

describe('acceptance report', () => {
  it('all five acceptance steps pass', () => {
    const report = runAcceptance();
    for (const step of report.steps) {
      if (!step.pass) console.error(step.id, step.details.join(' | '), step.stats);
    }
    expect(report.steps.map((s) => s.id)).toEqual([
      'rect-initial',
      'drag-c-to-4-5',
      'ad-lock-rejects-drag',
      'two-rect-independent',
      'bridge-merges-blocks',
    ]);
    expect(report.allPassed).toBe(true);
  });

  it('records variable counts and update scope', () => {
    const report = runAcceptance();
    const independent = report.steps.find((s) => s.id === 'two-rect-independent')!;
    expect(independent.stats.solveVariables).toBe(8);
    expect(independent.stats.totalVariables).toBe(16);
    const bridged = report.steps.find((s) => s.id === 'bridge-merges-blocks')!;
    expect(bridged.stats.solveVariables).toBe(16);
  });
});

describe('svg export', () => {
  it('contains geometry, dimension table and exact rational values', () => {
    const doc = buildRectangleDoc();
    const svg = exportSketchSvg(doc, { timestamp: '2026-01-01T00:00:00.000Z' });
    expect(svg.startsWith('<?xml')).toBe(true);
    expect(svg).toContain('尺寸说明');
    expect(svg).toContain('水平差 4');
    expect(svg).toContain('A (0, 0)');
    expect(svg).toContain('<line');
    expect(svg).toContain('<metadata>');
    // The embedded project round-trips through the same metadata blob.
    const meta = /<metadata>([\s\S]*?)<\/metadata>/.exec(svg)![1];
    const parsed = JSON.parse(meta.replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
    expect(parsed.project.format).toBe('parametric-sketch-project');
    expect(parsed.dof).toBeGreaterThan(0);
  });
});
