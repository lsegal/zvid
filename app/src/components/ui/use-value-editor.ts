// The type-in editor behind a knob's or fader's readout: the draft text,
// and opening and closing it.

import { type RefObject, useRef, useState } from "react";

type ValueEditorOptions = {
  disabled: boolean;
  /** Ends any gesture before the editor opens. */
  flushCommit: () => void;
  /** Applies a typed value. */
  setAndCommit: (value: number) => void;
  /** Where focus goes back to when the editor closes. */
  focusRef: RefObject<HTMLElement | null>;
  /** The text the editor opens with. */
  text: () => string;
  /** The value the typed text reads as, if any. */
  parse: (text: string) => number | undefined;
};

export function useValueEditor({
  disabled,
  flushCommit,
  setAndCommit,
  focusRef,
  text,
  parse,
}: ValueEditorOptions) {
  const [editing, setEditing] = useState(false);
  // Guards against the input's blur re-applying a value after Enter/Escape.
  const editingRef = useRef(false);
  const [draft, setDraft] = useState("");

  const openEditor = () => {
    if (disabled) {
      return;
    }
    flushCommit();
    setDraft(text());
    editingRef.current = true;
    setEditing(true);
  };

  const closeEditor = (apply: boolean) => {
    if (!editingRef.current) {
      return;
    }
    editingRef.current = false;
    setEditing(false);
    const parsed = parse(draft);
    if (apply && parsed !== undefined) {
      setAndCommit(parsed);
    }
    focusRef.current?.focus();
  };

  return { editing, draft, setDraft, openEditor, closeEditor };
}
