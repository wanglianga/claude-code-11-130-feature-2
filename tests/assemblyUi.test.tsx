import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  AssemblyCanvas,
  ConstraintsPanel,
  InstancesPanel,
  MethodBar,
  TemplatesPanel,
} from '../src/ui/assemblyPanels';
import { buildCabinetAssembly, buildTwoPlateAssembly } from '../src/core/assemblyScenarios';

/**
 * Render smoke test: these components must render server-side without a
 * browser (no ResizeObserver at render time), catching runtime errors early.
 */
describe('assembly UI renders', () => {
  it('renders the two-plate canvas and panels', () => {
    const doc = buildTwoPlateAssembly('4');
    const canvas = renderToStaticMarkup(
      <AssemblyCanvas doc={doc} selectedInstance="I2" highlightInstances={[]} showInterfaces onSelectInstance={() => {}} />,
    );
    expect(canvas).toContain('data-instance="I1"');
    expect(canvas).toContain('I2·右接口');

    const instances = renderToStaticMarkup(<InstancesPanel doc={doc} selectedInstance="I2" onSelectInstance={() => {}} />);
    expect(instances).toContain('实例');
    expect(instances).toContain('I2');

    const method = renderToStaticMarkup(
      <MethodBar method="global" onMethod={() => {}} onSolve={() => {}} solving={false} lastStats={null} />,
    );
    expect(method).toContain('全局消元');
    expect(method).toContain('接口消元');
  });

  it('renders the cabinet template and constraint panels', () => {
    const { doc } = buildCabinetAssembly();
    const templates = renderToStaticMarkup(
      <TemplatesPanel doc={doc} onEditParam={() => {}} onPublishAndAdopt={() => {}} onRebindInterface={() => {}} onDeleteTemplate={() => {}} />,
    );
    expect(templates).toContain('侧板');
    expect(templates).toContain('发布新版本并采用');

    const constraints = renderToStaticMarkup(
      <ConstraintsPanel doc={doc} onEditDelta={() => {}} onDelete={() => {}} onAdd={() => {}} />,
    );
    expect(constraints).toContain('装配约束');
  });
});
