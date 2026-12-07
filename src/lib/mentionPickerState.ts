// Pure state for the D45.4 "Escape stays closed" rule.
//
// The mention hook re-detects the #/@ trigger on every input event, so hiding the picker on
// Escape is not enough: the next keystroke would match the same still-there `#query` and pop it
// back open. The hook keeps one dismissal record per picker kind (the text node + trigger start
// offset Escape dismissed); a detection may only open the picker when it no longer matches its
// record. Any mismatch clears the record, which re-arms the picker:
//   - the trigger stopped matching (newline, the # deleted)      -> cleared
//   - the trigger moved (new # elsewhere / different text node)  -> cleared
//   - a chip was picked / the editor blurred                     -> cleared by the hook
export type PickerKind = 'drop' | 'user';

export interface TriggerRef {
  node: object;
  startIndex: number;
}

export type DismissedTriggers = Record<PickerKind, TriggerRef | null>;

export const NO_DISMISSED_TRIGGERS: DismissedTriggers = { drop: null, user: null };

// Record the occurrence Escape just dismissed (no-op without a tracked trigger).
export function dismissTrigger(
  state: DismissedTriggers,
  kind: PickerKind,
  trigger: TriggerRef | null,
): DismissedTriggers {
  if (!trigger) return state;
  return { ...state, [kind]: trigger };
}

// Should this detection open its picker? Returns the record state to keep.
// Only the given kind is touched; the other kind's record survives (one occurrence per kind
// stays suppressed independently).
export function evaluateTrigger(
  state: DismissedTriggers,
  kind: PickerKind,
  trigger: TriggerRef | null,
): { open: boolean; state: DismissedTriggers } {
  const dismissed = state[kind];
  if (!trigger) {
    // Detection failed for this kind: re-arm it (nothing left to suppress).
    return { open: false, state: dismissed ? { ...state, [kind]: null } : state };
  }
  if (dismissed && dismissed.node === trigger.node && dismissed.startIndex === trigger.startIndex) {
    return { open: false, state };
  }
  // A different occurrence (moved trigger / new node): open and drop the stale record.
  return { open: true, state: dismissed ? { ...state, [kind]: null } : state };
}
