import { useCallback, useMemo, useRef, useState } from "react";
import { compute, type Id, type Lv } from "@ava/core";

export interface DocState {
  lv: Lv | null;
  path: string | null;
  name: string;
  readOnly: boolean;
  lockedBy: string | null;
  dirty: boolean;
}

const HISTORY_LIMIT = 100;

/** Document state with snapshot-based undo/redo. Mutations work on a deep copy. */
export function useDocument() {
  const [doc, setDoc] = useState<DocState>({ lv: null, path: null, name: "", readOnly: false, lockedBy: null, dirty: false });
  const past = useRef<Lv[]>([]);
  const future = useRef<Lv[]>([]);
  const [, force] = useState(0);
  const docRef = useRef<DocState>(doc);

  const load = useCallback((lv: Lv, meta: Partial<Omit<DocState, "lv">> = {}) => {
    past.current = [];
    future.current = [];
    const d = { lv, path: null, name: "", readOnly: false, lockedBy: null, dirty: false, ...meta };
    docRef.current = d;
    setDoc(d);
  }, []);

  const close = useCallback(() => {
    past.current = [];
    future.current = [];
    const d = { lv: null, path: null, name: "", readOnly: false, lockedBy: null, dirty: false };
    docRef.current = d;
    setDoc(d);
  }, []);

  const commit = (d: DocState) => {
    docRef.current = d;
    setDoc(d);
  };

  /** Apply a change. The callback mutates a copy; a thrown error aborts the change and is re-thrown. */
  const update = useCallback((fn: (draft: Lv) => void): boolean => {
    const d = docRef.current;
    if (!d.lv || d.readOnly) return false;
    const draft = structuredClone(d.lv);
    fn(draft);
    draft.modifiedAt = new Date().toISOString();
    past.current.push(d.lv);
    if (past.current.length > HISTORY_LIMIT) past.current.shift();
    future.current = [];
    commit({ ...d, lv: draft, dirty: true });
    return true;
  }, []);

  const undo = useCallback(() => {
    const d = docRef.current;
    const prev = past.current.pop();
    if (!prev || !d.lv) return;
    future.current.push(d.lv);
    commit({ ...d, lv: prev, dirty: true });
    force((x) => x + 1);
  }, []);

  const redo = useCallback(() => {
    const d = docRef.current;
    const next = future.current.pop();
    if (!next || !d.lv) return;
    past.current.push(d.lv);
    commit({ ...d, lv: next, dirty: true });
    force((x) => x + 1);
  }, []);

  const markSaved = useCallback((path: string, name: string) => commit({ ...docRef.current, path, name, dirty: false }), []);

  const totals = useMemo(() => (doc.lv ? compute(doc.lv) : null), [doc.lv]);

  return {
    doc,
    totals,
    load,
    close,
    update,
    undo,
    redo,
    markSaved,
    canUndo: past.current.length > 0,
    canRedo: future.current.length > 0,
  };
}

export type DocApi = ReturnType<typeof useDocument>;

export interface Selection {
  /** "lv" = the LV root row. */
  primary: Id | "lv";
  ids: Id[];
}
