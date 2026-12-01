import { useMemo } from 'react';
import { Frac } from './fraction';
import { SketchDoc, findPoint } from './model';

/**
 * Screen projection. Geometry is exact; only placement on the canvas is
 * floating point, and it is recomputed from the committed coordinates.
 */

export interface Camera {
  /** Sketch units per CSS pixel. */
  scale: number;
  /** Sketch coordinate at the canvas origin (top-left). */
  originX: number;
  originY: number;
}

export const DEFAULT_CAMERA: Camera = { scale: 1, originX: -2, originY: 8 };

export interface ScreenPoint {
  x: number;
  y: number;
}

export function toScreen(camera: Camera, x: Frac, y: Frac): ScreenPoint {
  return {
    x: (Number(x.n) / Number(x.d) - camera.originX) / camera.scale,
    y: (camera.originY - Number(y.n) / Number(y.d)) / camera.scale,
  };
}

export function toSketch(camera: Camera, sx: number, sy: number): { x: Frac; y: Frac } {
  const rawX = sx * camera.scale + camera.originX;
  const rawY = camera.originY - sy * camera.scale;
  return { x: Frac.fromNumber(rawX), y: Frac.fromNumber(rawY) };
}

export function toSketchRounded(camera: Camera, sx: number, sy: number, step = 0.25): { x: Frac; y: Frac } {
  const { x, y } = toSketch(camera, sx, sy);
  const stepFrac = Frac.fromNumber(step);
  const roundTo = (v: Frac) => {
    const q = v.div(stepFrac);
    // Round half away from zero, exactly.
    const rounded = Frac.of(
      q.sign() >= 0 ? (q.n * 2n + q.d) / (q.d * 2n) : -((-q.n * 2n + q.d) / (q.d * 2n)),
      1n,
    );
    return rounded.mul(stepFrac);
  };
  return { x: roundTo(x), y: roundTo(y) };
}

/** Fits all points into the given canvas size with a margin. */
export function fitCamera(doc: SketchDoc, width: number, height: number, margin = 80): Camera {
  if (doc.points.length === 0) return DEFAULT_CAMERA;
  const xs = doc.points.map((p) => Number(p.x.n) / Number(p.x.d));
  const ys = doc.points.map((p) => Number(p.y.n) / Number(p.y.d));
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const spanX = Math.max(maxX - minX, 4);
  const spanY = Math.max(maxY - minY, 4);
  const usableW = Math.max(width - 2 * margin, 120);
  const usableH = Math.max(height - 2 * margin, 120);
  const scale = Math.max(0.02, Math.max(spanX / usableW, spanY / usableH));
  const originX = (minX + maxX) / 2 - (width / 2) * scale;
  const originY = (minY + maxY) / 2 + (height / 2) * scale;
  return { scale, originX, originY };
}

export function useScreenPoint(camera: Camera) {
  return useMemo(() => (x: Frac, y: Frac) => toScreen(camera, x, y), [camera]);
}

export function pointScreen(doc: SketchDoc, camera: Camera, id: string): ScreenPoint | null {
  const p = findPoint(doc, id);
  if (!p) return null;
  return toScreen(camera, p.x, p.y);
}
