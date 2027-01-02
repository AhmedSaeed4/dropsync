type Key = Pick<KeyboardEvent, 'key' | 'shiftKey' | 'repeat' | 'defaultPrevented' | 'isComposing'>;

type HomeState = {
  signedIn: boolean;
  busy: boolean;
  textOpen: boolean;
  editOpen: boolean;
  blocked: boolean;
  typing: boolean;
  openingRepeat: boolean;
};

export function isDKey(event: Pick<Key, 'key'>) {
  return event.key === 'd' || event.key === 'D';
}

export function dKeyAction(event: Key & Pick<KeyboardEvent, 'ctrlKey' | 'altKey' | 'metaKey'>, state: HomeState) {
  if (!isDKey(event) || event.ctrlKey || event.altKey || event.metaKey ||
      event.isComposing || event.defaultPrevented) return 'ignore';
  if (event.repeat) return state.textOpen && state.openingRepeat ? 'suppress' : 'ignore';
  if (!state.signedIn || state.busy || state.textOpen || state.editOpen ||
      state.blocked || state.typing) return 'ignore';
  return 'open';
}

export function contentKeyAction(event: Key, pickerVisible: boolean) {
  if (event.key !== 'Enter' || !event.shiftKey) return 'editor';
  if (event.isComposing || event.defaultPrevented) return 'ignore';
  // Holding Enter after a pick must never turn the same press into a save.
  if (event.repeat) return 'suppress';
  return pickerVisible ? 'pick' : 'save';
}
