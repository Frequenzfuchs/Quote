import { newId } from "./factory";
import type { GroupNode, Id, Lv, LvNode, PositionNode } from "./model";

/** Container = the LV root (null) or a group. */
export interface Location {
  parent: GroupNode | null;
  siblings: LvNode[];
  index: number;
  /** Outline depth of the node: 0 = top level. */
  depth: number;
}

export function walk(
  nodes: LvNode[],
  fn: (node: LvNode, depth: number, parent: GroupNode | null) => void | false,
  depth = 0,
  parent: GroupNode | null = null,
): void {
  for (const n of nodes) {
    if (fn(n, depth, parent) === false) continue;
    if (n.type === "group") walk(n.children, fn, depth + 1, n);
  }
}

/** All nodes in document order. */
export function flatten(lv: Lv): { node: LvNode; depth: number; parent: GroupNode | null }[] {
  const out: { node: LvNode; depth: number; parent: GroupNode | null }[] = [];
  walk(lv.nodes, (node, depth, parent) => {
    out.push({ node, depth, parent });
  });
  return out;
}

export function positions(lv: Lv): PositionNode[] {
  const out: PositionNode[] = [];
  walk(lv.nodes, (n) => {
    if (n.type === "position") out.push(n);
  });
  return out;
}

export function locate(lv: Lv, id: Id): Location | null {
  const search = (siblings: LvNode[], parent: GroupNode | null, depth: number): Location | null => {
    for (let i = 0; i < siblings.length; i++) {
      const n = siblings[i];
      if (n.id === id) return { parent, siblings, index: i, depth };
      if (n.type === "group") {
        const r = search(n.children, n, depth + 1);
        if (r) return r;
      }
    }
    return null;
  };
  return search(lv.nodes, null, 0);
}

export function findNode(lv: Lv, id: Id): LvNode | null {
  const loc = locate(lv, id);
  return loc ? loc.siblings[loc.index] : null;
}

export class StructureError extends Error {}

/** Rule from AVAPLAN: a group holds either sub groups or positions, never both. */
export function canInsert(lv: Lv, parent: GroupNode | null, node: LvNode, depth: number): string | null {
  const siblings = parent ? parent.children : lv.nodes;
  const maxDepth = lv.settings.ozMask.levels.length;
  if (node.type === "group") {
    if (depth >= maxDepth) return "error.maxDepth";
    if (siblings.some((s) => s.type === "position")) return "error.groupWithPositions";
  }
  if (node.type === "position") {
    // AVAPLAN allows positions in any group without sub groups (seen in real files), but not at top level when levels exist.
    if (depth === 0 && maxDepth > 0) return "error.positionNeedsDeepestLevel";
    if (siblings.some((s) => s.type === "group")) return "error.positionsWithGroups";
  }
  if (node.type === "text" && node.textKind === "preamble") {
    if (parent !== null) return "error.preambleTopOnly";
  }
  return null;
}

/**
 * Insert a node relative to an anchor. "after" inserts as sibling below the anchor,
 * "inside" appends as last child of a group anchor. Anchor null = append at top level.
 */
export function insertNode(lv: Lv, node: LvNode, anchorId: Id | null, mode: "after" | "inside" | "before" = "after"): void {
  if (anchorId === null) {
    const err = canInsert(lv, null, node, 0);
    if (err) throw new StructureError(err);
    if (node.type === "text" && node.textKind === "preamble") {
      const idx = lv.nodes.findIndex((n) => !(n.type === "text" && n.textKind === "preamble"));
      lv.nodes.splice(idx === -1 ? lv.nodes.length : idx, 0, node);
    } else lv.nodes.push(node);
    return;
  }
  const loc = locate(lv, anchorId);
  if (!loc) throw new StructureError("error.anchorNotFound");
  const anchor = loc.siblings[loc.index];
  if (mode === "inside") {
    if (anchor.type !== "group") throw new StructureError("error.notAGroup");
    const err = canInsert(lv, anchor, node, loc.depth + 1);
    if (err) throw new StructureError(err);
    anchor.children.push(node);
    return;
  }
  const err = canInsert(lv, loc.parent, node, loc.depth);
  if (err) throw new StructureError(err);
  loc.siblings.splice(mode === "after" ? loc.index + 1 : loc.index, 0, node);
}

export function removeNodes(lv: Lv, ids: Id[]): void {
  for (const id of ids) {
    const loc = locate(lv, id);
    if (loc) loc.siblings.splice(loc.index, 1);
  }
  // Drop dangling references.
  const alive = new Set(flatten(lv).map((f) => f.node.id));
  walk(lv.nodes, (n) => {
    if (n.type !== "position") return;
    if (n.alternativeTo && !alive.has(n.alternativeTo)) n.alternativeTo = undefined;
    if (n.repeatOf && !alive.has(n.repeatOf)) n.repeatOf = undefined;
    if (n.executionRef && !alive.has(n.executionRef)) n.executionRef = undefined;
  });
}

/** Move nodes to a new place. Structure rules are checked; on error nothing changes. */
export function moveNodes(lv: Lv, ids: Id[], anchorId: Id, mode: "after" | "inside" | "before"): void {
  if (ids.includes(anchorId)) return;
  const snapshot = structuredClone(lv.nodes);
  try {
    const nodes = ids.map((id) => findNode(lv, id)).filter((n): n is LvNode => !!n);
    // Prevent moving a group into its own subtree.
    for (const n of nodes) {
      if (n.type === "group") {
        let inside = false;
        walk(n.children, (c) => {
          if (c.id === anchorId) inside = true;
        });
        if (inside) throw new StructureError("error.moveIntoSelf");
      }
    }
    for (const id of ids) {
      const loc = locate(lv, id);
      if (loc) loc.siblings.splice(loc.index, 1);
    }
    let anchor = anchorId;
    let m = mode;
    for (const n of nodes) {
      insertNode(lv, n, anchor, m);
      anchor = n.id;
      m = "after";
    }
  } catch (e) {
    lv.nodes = snapshot;
    throw e;
  }
}

/** Deep copy with fresh ids (for copy/paste and drag between LVs). */
export function cloneWithNewIds<T extends LvNode>(node: T): T {
  const copy = structuredClone(node);
  const map = new Map<string, string>();
  const renew = (n: LvNode) => {
    const id = newId();
    map.set(n.id, id);
    n.id = id;
    if (n.type === "group") n.children.forEach(renew);
  };
  renew(copy);
  const fix = (n: LvNode) => {
    if (n.type === "position") {
      if (n.alternativeTo && map.has(n.alternativeTo)) n.alternativeTo = map.get(n.alternativeTo);
      if (n.repeatOf && map.has(n.repeatOf)) n.repeatOf = map.get(n.repeatOf);
    }
    if (n.type === "group") n.children.forEach(fix);
  };
  fix(copy);
  return copy;
}
