import { Frac } from '../core/fraction';
import { VarKey, varKey } from '../core/constraints';
import { SketchDoc, cloneDoc } from '../core/model';
import { DragSolveResult, WitnessDetail } from '../core/solver';

/**
 * Central reducer. Every committed geometry/dimension change goes through
 * `commit`, which bumps `epoch`. Async drag frames carry the epoch and token
 * they were requested under; anything arriving after a commit, cancel or
 * restore is dropped instead of being applied to newer state.
 */

export type MessageKind = 'info' | 'warn' | 'error' | 'success';

export interface Message {
  kind: MessageKind;
  text: string;
  at: number;
  witness?: WitnessDetail | null;
}

export interface DragPreview {
  coords: Map<VarKey, Frac>;
  movedPoints: string[];
  blockIds: string[];
  solveVariables: number;
  totalVariables: number;
  frameMs: number;
}

export interface DragState {
  pointId: string;
  anchor: Map<VarKey, Frac>;
  startDoc: SketchDoc;
  epochAtStart: number;
  token: number;
  pointer: { x: Frac; y: Frac };
  preview: DragPreview | null;
  blocked: WitnessDetail | null;
  frames: number;
}

export interface Selection {
  points: string[];
  segments: string[];
  constraints: string[];
}

export interface DeletePreviewState {
  pointId: string;
  segmentIds: string[];
  constraintIds: string[];
}

export interface AppState {
  doc: SketchDoc;
  past: { doc: SketchDoc; label: string }[];
  future: { doc: SketchDoc; label: string }[];
  epoch: number;
  dragToken: number;
  drag: DragState | null;
  selection: Selection;
  highlight: string[];
  message: Message | null;
  pendingDelete: DeletePreviewState | null;
  projectSavedRevision: number;
  dirty: boolean;
  /** Constraint id whose inline dimension editor is open. */
  editingConstraint: string | null;
  /** Last committed drag summary, displayed in the inspector. */
  lastDrag: { pointId: string; moved: string[]; blocks: string[]; ms: number } | null;
}

export type Action =
  | { type: 'commit'; doc: SketchDoc; label: string; highlight?: string[]; message?: Message }
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'restore'; doc: SketchDoc; label?: string; revision?: number }
  | { type: 'select'; selection: Partial<Selection>; additive?: boolean; highlight?: string[] }
  | { type: 'highlight'; ids: string[] }
  | { type: 'beginDrag'; pointId: string; anchor: Map<VarKey, Frac> }
  | { type: 'dragPointer'; token: number; x: Frac; y: Frac }
  | { type: 'dragFrame'; token: number; epoch: number; result: DragSolveResult }
  | { type: 'endDrag'; token: number }
  | { type: 'cancelDrag'; reason?: string }
  | { type: 'message'; message: Message }
  | { type: 'previewDelete'; pointId: string; segmentIds: string[]; constraintIds: string[] }
  | { type: 'cancelDelete' }
  | { type: 'editConstraint'; id: string | null }
  | { type: 'saved'; revision: number }
  | { type: 'dirty' };

export const emptySelection: Selection = { points: [], segments: [], constraints: [] };

/** Small helpers so call sites don't hand-build action literals. */
export const actionCreators = {
  message(kind: MessageKind, text: string, witness?: WitnessDetail | null): Action {
    return { type: 'message', message: { kind, text, at: Date.now(), witness } };
  },
  select(
    selection: Partial<Selection>,
    additive = false,
    highlight?: string[],
    explicitHighlight?: string[],
  ): Action {
    return { type: 'select', selection, additive, highlight: explicitHighlight ?? highlight };
  },
};

export function initialState(doc: SketchDoc): AppState {
  return {
    doc,
    past: [],
    future: [],
    epoch: 1,
    dragToken: 0,
    drag: null,
    selection: emptySelection,
    highlight: [],
    message: null,
    pendingDelete: null,
    projectSavedRevision: -1,
    dirty: false,
    editingConstraint: null,
    lastDrag: null,
  };
}

function pushHistory(state: AppState, label: string): Pick<AppState, 'past' | 'future'> {
  return {
    past: [...state.past.slice(-99), { doc: state.doc, label }],
    future: [],
  };
}

export function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'commit': {
      if (action.doc === state.doc) return state;
      return {
        ...state,
        doc: action.doc,
        ...pushHistory(state, action.label),
        epoch: state.epoch + 1,
        // Any in-flight drag frame from the previous document is now stale.
        drag: null,
        dirty: true,
        highlight: action.highlight ?? [],
        message: action.message ?? state.message,
        pendingDelete: null,
        editingConstraint: null,
      };
    }
    case 'undo': {
      const prev = state.past[state.past.length - 1];
      if (!prev) {
        // Undo during a drag cancels the drag: an uncommitted preview must
        // never survive an undo request.
        return {
          ...state,
          drag: state.drag ? null : state.drag,
          dragToken: state.drag ? state.dragToken + 1 : state.dragToken,
          message: { kind: 'info', text: '没有可撤销的操作', at: Date.now() },
        };
      }
      return {
        ...state,
        doc: prev.doc,
        past: state.past.slice(0, -1),
        future: [{ doc: state.doc, label: prev.label }, ...state.future],
        epoch: state.epoch + 1,
        drag: null,
        pendingDelete: null,
        editingConstraint: null,
        dirty: true,
        message: { kind: 'info', text: `已撤销：${prev.label}`, at: Date.now() },
      };
    }
    case 'redo': {
      const next = state.future[0];
      if (!next) return { ...state, message: { kind: 'info', text: '没有可重做的操作', at: Date.now() } };
      return {
        ...state,
        doc: next.doc,
        past: [...state.past, { doc: state.doc, label: next.label }],
        future: state.future.slice(1),
        epoch: state.epoch + 1,
        drag: null,
        pendingDelete: null,
        editingConstraint: null,
        dirty: true,
        message: { kind: 'info', text: `已重做：${next.label}`, at: Date.now() },
      };
    }
    case 'restore': {
      return {
        ...state,
        doc: action.doc,
        past: [],
        future: [],
        epoch: state.epoch + 1,
        drag: null,
        dragToken: state.dragToken + 1,
        selection: emptySelection,
        highlight: [],
        pendingDelete: null,
        editingConstraint: null,
        // Revision is re-synced from the record the caller loaded; mark clean.
        projectSavedRevision: action.revision ?? -1,
        dirty: false,
        lastDrag: null,
        message: { kind: 'success', text: action.label ?? '工程已载入', at: Date.now() },
      };
    }
    case 'select': {
      const base = action.additive ? state.selection : emptySelection;
      const merge = (a: string[], b?: string[]) => {
        if (!b) return a;
        const set = new Set(a);
        for (const id of b) {
          if (set.has(id)) set.delete(id);
          else set.add(id);
        }
        return [...set];
      };
      return {
        ...state,
        selection: {
          points: merge(base.points, action.selection.points),
          segments: merge(base.segments, action.selection.segments),
          constraints: merge(base.constraints, action.selection.constraints),
        },
        highlight: action.highlight ?? state.highlight,
      };
    }
    case 'highlight':
      return { ...state, highlight: action.ids };
    case 'beginDrag': {
      const token = state.dragToken + 1;
      const startX = action.anchor.get(varKey(action.pointId, 'x'));
      const startY = action.anchor.get(varKey(action.pointId, 'y'));
      if (!startX || !startY) return state;
      return {
        ...state,
        dragToken: token,
        drag: {
          pointId: action.pointId,
          anchor: action.anchor,
          startDoc: state.doc,
          epochAtStart: state.epoch,
          token,
          pointer: { x: startX, y: startY },
          preview: null,
          blocked: null,
          frames: 0,
        },
        message: null,
      };
    }
    case 'dragPointer': {
      if (!state.drag || state.drag.token !== action.token) return state;
      return { ...state, drag: { ...state.drag, pointer: { x: action.x, y: action.y } } };
    }
    case 'dragFrame': {
      const drag = state.drag;
      // Stale guards: token changed, drag ended, or document committed/restored
      // since the frame was requested.
      if (!drag || drag.token !== action.token) return state;
      if (state.epoch !== action.epoch || drag.epochAtStart !== action.epoch) return state;
      const result = action.result;
      if (!result.feasible) {
        return {
          ...state,
          drag: { ...drag, preview: null, blocked: result.witness, frames: drag.frames + 1 },
        };
      }
      return {
        ...state,
        drag: {
          ...drag,
          blocked: null,
          frames: drag.frames + 1,
          preview: {
            coords: result.coords ?? new Map(),
            movedPoints: result.movedPoints,
            blockIds: result.blockIds,
            solveVariables: result.solveVariables,
            totalVariables: result.totalVariables,
            frameMs: result.timeMs,
          },
        },
      };
    }
    case 'endDrag': {
      const drag = state.drag;
      if (!drag || drag.token !== action.token) return state;
      if (state.epoch !== drag.epochAtStart) return { ...state, drag: null };
      if (!drag.preview || drag.preview.movedPoints.length === 0) {
        return {
          ...state,
          drag: null,
          message: drag.blocked
            ? {
                kind: 'warn',
                text: '拖动被拒绝：与硬约束不相容，已保留原形（尺寸未被放松）',
                at: Date.now(),
                witness: drag.blocked,
              }
            : { kind: 'info', text: '拖动没有产生位移', at: Date.now() },
        };
      }
      const next = applyCoords(drag.startDoc, drag.preview.coords);
      return {
        ...state,
        doc: next,
        ...pushHistory(state, `拖动 ${drag.pointId}`),
        epoch: state.epoch + 1,
        drag: null,
        dirty: true,
        lastDrag: {
          pointId: drag.pointId,
          moved: drag.preview.movedPoints,
          blocks: drag.preview.blockIds,
          ms: drag.preview.frameMs,
        },
        message: {
          kind: 'success',
          text: `已提交拖动 ${drag.pointId}：移动 ${drag.preview.movedPoints.length} 个点，涉及 ${drag.preview.blockIds.length} 个求解块`,
          at: Date.now(),
        },
      };
    }
    case 'cancelDrag':
      return {
        ...state,
        drag: null,
        dragToken: state.dragToken + 1,
        message: action.reason
          ? { kind: 'info', text: action.reason, at: Date.now() }
          : state.message,
      };
    case 'message':
      return { ...state, message: action.message };
    case 'previewDelete':
      return {
        ...state,
        pendingDelete: {
          pointId: action.pointId,
          segmentIds: action.segmentIds,
          constraintIds: action.constraintIds,
        },
        highlight: action.constraintIds,
      };
    case 'cancelDelete':
      return { ...state, pendingDelete: null, highlight: [] };
    case 'editConstraint': {
      // Inline editors belong to the committed document; if a commit cleared
      // them, a late click can still open one, but only for a live constraint.
      if (action.id && !state.doc.constraints.some((c) => c.id === action.id)) return state;
      return { ...state, editingConstraint: action.id };
    }
    case 'saved':
      return { ...state, projectSavedRevision: action.revision, dirty: false };
    case 'dirty':
      return { ...state, dirty: true };
    default:
      return state;
  }
}

function applyCoords(doc: SketchDoc, coords: Map<VarKey, Frac>): SketchDoc {
  const next = cloneDoc(doc);
  next.points = next.points.map((p) => ({
    ...p,
    x: coords.get(varKey(p.id, 'x')) ?? p.x,
    y: coords.get(varKey(p.id, 'y')) ?? p.y,
  }));
  next.updatedAt = new Date().toISOString();
  return next;
}

/** Document to render: committed doc overlaid with the transient drag frame. */
export function renderDoc(state: AppState): SketchDoc {
  if (!state.drag || !state.drag.preview) return state.doc;
  return applyCoords(state.doc, state.drag.preview.coords);
}

export function isDragging(state: AppState): boolean {
  return state.drag !== null;
}
