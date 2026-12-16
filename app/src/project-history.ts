export type ProjectHistoryEntry<State> = {
  snapshot: State;
  label: string;
};

export type ProjectHistoryState<State> = {
  past: ProjectHistoryEntry<State>[];
  present: State;
  future: ProjectHistoryEntry<State>[];
  // State before the first `transient` update of an in-progress gesture
  // (such as a knob drag). The `commit` that ends the gesture records it as
  // the undo snapshot, so the whole gesture is a single history entry.
  transientBase?: State;
};

export type ProjectHistoryAction<State> =
  | {
      type: "commit";
      label: string;
      updater: (current: State) => State;
    }
  | {
      type: "transient";
      updater: (current: State) => State;
    }
  | {
      // Corrects a fact in every state of the history, so it's no edit of its
      // own: no undo step, and no undo or redo goes back to before it.
      type: "amend";
      updater: (current: State) => State;
    }
  | {
      type: "undo";
    }
  | {
      type: "redo";
    }
  | {
      type: "replace";
      snapshot: State;
    }
  | {
      // Swaps in a whole history, such as one restored after a refresh.
      type: "restore";
      history: ProjectHistoryState<State>;
    };

const PROJECT_EDIT_ACTION_TYPES: ReadonlySet<string> = new Set([
  "commit",
  "transient",
  "amend",
  "undo",
  "redo",
]);

// True for actions that edit the project, which a read-only tab refuses.
// `replace` and `restore` swap in a whole session that came from elsewhere.
export function isProjectEditAction<State>(
  action: ProjectHistoryAction<State>,
) {
  return PROJECT_EDIT_ACTION_TYPES.has(action.type);
}


export function createProjectHistoryState<State>(
  initial: State,
): ProjectHistoryState<State> {
  return {
    past: [],
    present: initial,
    future: [],
  };
}

export function projectHistoryReducer<State>(
  state: ProjectHistoryState<State>,
  action: ProjectHistoryAction<State>,
): ProjectHistoryState<State> {
  switch (action.type) {
    case "commit": {
      const base = state.transientBase ?? state.present;
      const next = action.updater(state.present);
      if (next === base) {
        return state.transientBase === undefined
          ? state
          : { past: state.past, present: next, future: state.future };
      }

      return {
        past: [...state.past, { snapshot: base, label: action.label }],
        present: next,
        future: [],
      };
    }

    case "transient": {
      const next = action.updater(state.present);
      if (next === state.present) {
        return state;
      }

      return {
        ...state,
        present: next,
        transientBase: state.transientBase ?? state.present,
      };
    }

    case "amend": {
      const present = action.updater(state.present);
      if (present === state.present) {
        return state;
      }

      const amend = (entry: ProjectHistoryEntry<State>) => {
        const snapshot = action.updater(entry.snapshot);
        return snapshot === entry.snapshot ? entry : { ...entry, snapshot };
      };
      return {
        past: state.past.map(amend),
        present,
        future: state.future.map(amend),
        ...(state.transientBase === undefined
          ? {}
          : { transientBase: action.updater(state.transientBase) }),
      };
    }

    case "undo": {
      // A gesture in progress waits for its commit, so undo never reaches
      // past it to an older edit (and that edit's redo isn't thrown away).
      if (state.transientBase !== undefined) {
        return state;
      }
      const previousEntry = state.past[state.past.length - 1];
      if (!previousEntry) {
        return state;
      }

      return {
        past: state.past.slice(0, -1),
        present: previousEntry.snapshot,
        future: [
          { snapshot: state.present, label: previousEntry.label },
          ...state.future,
        ],
      };
    }

    case "redo": {
      if (state.transientBase !== undefined) {
        return state;
      }
      const nextEntry = state.future[0];
      if (!nextEntry) {
        return state;
      }

      return {
        past: [
          ...state.past,
          { snapshot: state.present, label: nextEntry.label },
        ],
        present: nextEntry.snapshot,
        future: state.future.slice(1),
      };
    }

    case "replace": {
      if (state.present === action.snapshot) {
        return state;
      }

      return {
        past: [],
        present: action.snapshot,
        future: [],
      };
    }

    case "restore":
      return {
        past: action.history.past,
        present: action.history.present,
        future: action.history.future,
      };

    default:
      return state;
  }
}
