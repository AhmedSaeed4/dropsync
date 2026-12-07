'use client';

import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import type { KeyboardEvent, FocusEvent, Dispatch, SetStateAction } from 'react';
import { Drop } from '@/types';
import { detectHashtagTrigger, detectMentionTrigger, parseMessageContent, serializeAgentDropTag } from '@/lib/dropTagUtils';
import { NO_DISMISSED_TRIGGERS, dismissTrigger, evaluateTrigger } from '@/lib/mentionPickerState';
import type { DismissedTriggers, PickerKind } from '@/lib/mentionPickerState';
import { useAgentExpiryClock } from '@/hooks/useAgentExpiryClock';
import { isAgentDropEligible, type AgentDropScope } from '@/lib/agentDropEligibility';
import type { MemberInfo } from '@/lib/workspaces';

/**
 * useMentionEditor — backs a contentEditable text editor that renders #[Name](id) mention
 * tokens as inline, atomic (contenteditable=false) chips while editing, but keeps the
 * SAVED format as the plain token string (so encrypt/save/round-trip is unchanged).
 *
 * Caret-safety is the whole point: the browser owns the DOM during normal typing — we only
 * READ the DOM → serialize → setContent on input, and never write innerHTML back on a typing
 * keystroke (that would jump the caret). We write innerHTML ONLY when `content` diverges from
 * what the DOM last produced — i.e. on mount, edit-load, voice-to-text append, or any other
 * external mutation. See `lastSerializedRef`.
 */

// Zero-width space placed after each chip so the caret has a landing spot; stripped on serialize.
const ZWSP = '\u200B';

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// DOM → token string. Walks child nodes; chips collapse back to #[Name](id), <br>/blocks → \n.
function serializeNode(node: Node, agentLabels = false): string {
  let out = '';
  node.childNodes.forEach((child) => {
    if (child.nodeType === Node.TEXT_NODE) {
      // Strip the zero-width spaces we insert after chips for caret placement.
      out += (child.textContent || '').replace(/\u200B/g, '').replace(/\u00A0/g, ' ');
    } else if (child.nodeType === Node.ELEMENT_NODE) {
      const el = child as HTMLElement;
      if (el.classList && el.classList.contains('mention-chip')) {
        // Chip kind drives the token shape: drop → #[name](id), user → @[name](uid). Both share
        // data-chip-name; the kind-specific ref lives in data-chip-id (drop) / data-chip-uid (user).
        const kind = el.getAttribute('data-chip-kind') || 'drop';
        const name = el.getAttribute('data-chip-name') || '';
        if (kind === 'user') {
          const uid = el.getAttribute('data-chip-uid') || '';
          out += `@[${name}](${uid})`;
        } else {
          const id = el.getAttribute('data-chip-id') || '';
          out += agentLabels ? serializeAgentDropTag(name, id) : `#[${name}](${id})`;
        }
      } else if (el.tagName === 'BR') {
        out += '\n';
      } else if (el.tagName === 'DIV' || el.tagName === 'P') {
        // Block-level: browsers wrap Enter-created lines in <div>/<p>; treat as a newline.
        if (out.length > 0 && !out.endsWith('\n')) out += '\n';
        out += serializeNode(el, agentLabels);
      } else {
        out += serializeNode(el, agentLabels);
      }
    }
  });
  return out;
}

// Token string → HTML for initial render / external updates. Chips are contenteditable=false.
// Renders #[name](id) drop chips (found/deleted against allDrops) AND @[name](uid) member chips
// (memberClassName). The drop-note editor passes no members + a body with no @ chips, so the member
// branch is inert there; the group-chat composer passes both.
function renderContentToHtml(
  content: string,
  allDrops: Drop[],
  members: MemberInfo[],
  foundClassName: string,
  deletedClassName: string,
  memberClassName: string,
  agentLabels = false,
): string {
  return parseMessageContent(content, agentLabels).map((part) => {
    if (part.type === 'text') {
      return escapeHtml(part.value || '').replace(/\n/g, '<br>');
    }
    if (part.uid !== undefined) {
      // @member chip — rendered with the single member class. An ex-member's chip keeps the baked
      // name (same as a deleted drop), so there is no found/deleted split for users.
      const name = escapeHtml(part.name || '');
      const uid = escapeHtml(part.uid || '');
      return `<span class="mention-chip ${memberClassName}" contenteditable="false" data-chip-kind="user" data-chip-name="${name}" data-chip-uid="${uid}">${name}</span>${ZWSP}`;
    }
    const name = part.name || '';
    const id = part.dropId || '';
    const exists = allDrops.some((d) => d.id === id);
    const cls = exists ? foundClassName : deletedClassName;
    // Trailing ZWSP gives the caret a landing spot after the atomic chip; stripped on serialize.
    return `<span class="mention-chip ${cls}" contenteditable="false" data-chip-kind="drop" data-chip-name="${escapeHtml(name)}" data-chip-id="${escapeHtml(id)}">${escapeHtml(name)}</span>${ZWSP}`;
  }).join('');
}

function createChipElement(drop: Drop, className: string): HTMLSpanElement {
  const span = document.createElement('span');
  span.className = `mention-chip ${className}`;
  span.setAttribute('contenteditable', 'false');
  span.setAttribute('data-chip-kind', 'drop');
  span.setAttribute('data-chip-name', drop.name);
  span.setAttribute('data-chip-id', drop.id);
  span.textContent = drop.name;
  return span;
}

// @member chip — same atomic structure as a drop chip, kind=user, carrying the uid (not a drop id).
function createMemberChipElement(member: MemberInfo, className: string): HTMLSpanElement {
  const span = document.createElement('span');
  span.className = `mention-chip ${className}`;
  span.setAttribute('contenteditable', 'false');
  span.setAttribute('data-chip-kind', 'user');
  span.setAttribute('data-chip-name', member.displayName);
  span.setAttribute('data-chip-uid', member.uid);
  span.textContent = member.displayName;
  return span;
}

function placeCaretAtEnd(el: HTMLElement) {
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false); // end
  const sel = window.getSelection();
  if (sel) {
    sel.removeAllRanges();
    sel.addRange(range);
  }
}

function nodeIsInsideEditor(editor: HTMLElement, node: Node | null): boolean {
  return !!node && (node === editor || editor.contains(node));
}

function rangeIsInsideEditor(range: Range, editor: HTMLElement): boolean {
  return range.startContainer.isConnected &&
    range.endContainer.isConnected &&
    nodeIsInsideEditor(editor, range.startContainer) &&
    nodeIsInsideEditor(editor, range.endContainer);
}

export interface UseMentionEditorOptions {
  content: string;
  setContent: Dispatch<SetStateAction<string>>;
  allDrops: Drop[];
  // Drop id to exclude from the picker (the drop being edited, so it can't mention itself).
  excludeDropId?: string;
  // Full className strings for chips — supplied by the caller per theme.
  foundClassName: string;
  deletedClassName: string;
  // @member source (group-chat composer only). When omitted/empty, the @ trigger stays inert —
  // that's how the inline edit box and the drop-note editor remain @-free (v1 is composer-only).
  allMembers?: MemberInfo[];
  // uid to exclude from the @ picker (the current user — never @mention yourself).
  excludeUid?: string;
  // Full className for an @member chip in the editor (single style — no found/deleted split).
  memberClassName?: string;
  // Mobile Create multi-mount mode (D22) — see setEditorRef below. Omitted/undefined keeps the
  // classic single-editor detach semantics for every existing consumer (chat panels, modals).
  keepRefOnDetach?: boolean;
  // Opt-in external drop insertion for the desktop group-chat composers only.
  enableExternalInsertion?: boolean;
  // Workspace scope attached to the saved caret range.
  externalCaretScope?: string;
  agentScope?: AgentDropScope;
  agentPickerEnabled?: boolean;
}

function insertUndoableAgentChip(editor: HTMLDivElement, range: Range, chip: HTMLSpanElement): Range {
  editor.focus();
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  // Native insertion keeps the atomic card on the browser undo stack.
  if (!document.execCommand("insertHTML", false, chip.outerHTML + ZWSP)) {
    range.deleteContents();
    range.insertNode(chip);
    const trailing = document.createTextNode(ZWSP);
    chip.parentNode?.insertBefore(trailing, chip.nextSibling);
    range.setStartAfter(trailing);
    range.collapse(true);
    selection?.removeAllRanges();
    selection?.addRange(range);
  }
  return selection && selection.rangeCount ? selection.getRangeAt(0).cloneRange() : range;
}

export function useMentionEditor({
  content,
  setContent,
  allDrops,
  excludeDropId,
  foundClassName,
  deletedClassName,
  allMembers,
  excludeUid,
  memberClassName,
  keepRefOnDetach,
  enableExternalInsertion = false,
  externalCaretScope,
  agentScope,
  agentPickerEnabled = false,
}: UseMentionEditorOptions) {
  const editorRef = useRef<HTMLDivElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  // Separate dropdown container for the @member picker. Only one picker is ever open at once (the
  // caret sits at one position), but each needs its own ref for scroll-into-view + blur handling.
  const userDropdownRef = useRef<HTMLDivElement>(null);
  // The last string either read FROM the DOM or written INTO it. When `content` equals this,
  // the DOM is already in sync and we must NOT rewrite innerHTML (that would jump the caret).
  const lastSerializedRef = useRef<string | null>(null);
  // The text node + offset of the active #query, captured on input so insertMention knows what
  // range to replace. Chips are atomic, so a #query is always contiguous text in one text node.
  const mentionTextNodeRef = useRef<Text | null>(null);
  const mentionStartOffsetRef = useRef<number>(0);
  // D45.4 "Escape stays closed": the trigger occurrence(s) Escape dismissed. handleInput
  // re-detects on every keystroke, so these records are what keep a dismissed #/@ query from
  // popping back open; they clear when that trigger stops matching or moves (see the helper).
  const dismissedTriggerRef = useRef<DismissedTriggers>(NO_DISMISSED_TRIGGERS);
  const savedExternalCaretRef = useRef<{ range: Range; scope: string } | null>(null);

  const [showMention, setShowMention] = useState(false);
  const [mentionQuery, setMentionQuery] = useState('');
  const [mentionIndex, setMentionIndex] = useState(0);
  const [agentPickerContext, setAgentPickerContext] = useState(externalCaretScope);
  const [agentPickToken, setAgentPickToken] = useState(0);
  const agentPickerOpen = showMention && (!agentScope || agentPickerContext === externalCaretScope);
  const agentNearestExpiry = agentScope && agentPickerOpen ? allDrops.reduce<number | null>((nearest, drop) => {
    if (!isAgentDropEligible(drop, agentScope) ||
        !drop.name.toLowerCase().includes(mentionQuery.toLowerCase().trim()) || !drop.expiresAt) return nearest;
    const expiry = drop.expiresAt.getTime();
    return nearest === null ? expiry : Math.min(nearest, expiry);
  }, null) : null;
  const agentClockToken = useAgentExpiryClock(!!agentScope && agentPickerOpen, agentNearestExpiry, externalCaretScope ?? '');
  useEffect(() => {
    if (!agentScope) return;
    const reset = setTimeout(() => {
      setShowMention(false);
      setMentionQuery('');
      setMentionIndex(0);
      mentionTextNodeRef.current = null;
      savedExternalCaretRef.current = null;
    }, 0);
    return () => clearTimeout(reset);
  }, [agentScope, externalCaretScope]);

  // @member picker state — mirrors the # drop-picker. Only one picker is open at a time.
  const [showUserMention, setShowUserMention] = useState(false);
  const [userMentionQuery, setUserMentionQuery] = useState('');
  const [userMentionIndex, setUserMentionIndex] = useState(0);
  // Bumped by the setEditorRef callback whenever the contentEditable (re)mounts. Added to the
  // external→DOM effect's deps so the effect re-runs on remount EVEN IF `content` is unchanged —
  // which is what happens on a group→AI→group tab switch (the composer's contentEditable is
  // conditionally rendered on chatMode) or when editing message A then directly editing message B
  // whose content is identical to A's. Without this, the remounted editor stays blank and the next
  // keystroke overwrites the preserved draft (data loss).
  const [mountKey, setMountKey] = useState(0);
  // Callback ref the chat call sites attach (ref={groupMention.setEditorRef}). It mirrors the node
  // into the stable object `editorRef` (so .current readers — the always-mounted drop-note editor
  // AND the chat panels' focus/auto-grow effects — keep working unchanged) AND bumps mountKey on
  // attach so the sync effect re-runs. The drop-note editor keeps using ref={mention.editorRef}
  // directly (no callback, never remounts → mountKey stays 0 → no behavior change).
  //
  // Multi-mount callers (keepRefOnDetach — mobile Create only, D22): the caller renders the SAME
  // editor JSX in two conditional places (composer card + full-screen panel). During the panel's
  // AnimatePresence exit slide BOTH copies are alive; when the exiting copy finally unmounts, its
  // ref-detach fires with null — nulling editorRef.current here would cut the bridge to the
  // SURVIVING copy (typing stops syncing to state, Create saves stale text, clearDraft can't wipe
  // the DOM). With the flag, a null detach is ignored; a real attach always overwrites, so exactly
  // one live node stays wired.
  const setEditorRef = useCallback((node: HTMLDivElement | null) => {
    if (node === null && keepRefOnDetach) return;
    if (enableExternalInsertion && editorRef.current !== node) {
      savedExternalCaretRef.current = null;
    }
    editorRef.current = node;
    if (node) {
      lastSerializedRef.current = null;   // force the guard below to see `content` as new
      setMountKey((k) => k + 1);
    }
  }, [keepRefOnDetach, enableExternalInsertion]);

  const snapshotExternalCaret = useCallback(() => {
    if (!enableExternalInsertion || !externalCaretScope) return;
    const editor = editorRef.current;
    const selection = window.getSelection();
    if (!editor || !selection || !selection.rangeCount ||
        !nodeIsInsideEditor(editor, selection.anchorNode) ||
        !nodeIsInsideEditor(editor, selection.focusNode)) return;
    const range = selection.getRangeAt(0).cloneRange();
    if (!rangeIsInsideEditor(range, editor)) return;
    if (!range.collapsed) range.collapse(false);
    savedExternalCaretRef.current = { range, scope: externalCaretScope };
  }, [enableExternalInsertion, externalCaretScope]);

  const filteredMentionDrops = useMemo(() => {
    const q = mentionQuery.toLowerCase().trim();
    let list = allDrops.filter((d) => d.id !== excludeDropId && !d.isStaged);
    if (agentScope) {
      // These signals intentionally invalidate live-clock eligibility with an unchanged cached array.
      void agentClockToken;
      void agentPickToken;
      if (!showMention || !agentPickerEnabled || agentPickerContext !== externalCaretScope) return [];
      list = list.filter(drop => isAgentDropEligible(drop, agentScope));
    }
    if (q) list = list.filter((d) => d.name.toLowerCase().includes(q));
    const MAX_RESULTS = typeof window !== 'undefined' && window.innerWidth < 640 ? 5 : 8;
    return list.slice(0, MAX_RESULTS);
  }, [allDrops, mentionQuery, excludeDropId, agentScope, agentPickerEnabled, agentPickerContext, externalCaretScope, agentClockToken, agentPickToken, showMention]);

  // @member picker list — self-excluded (excludeUid). Empty when no member source is wired, which is
  // how the edit box / drop-note editor stay @-free even though they share this hook.
  const filteredMembers = useMemo(() => {
    const q = userMentionQuery.toLowerCase().trim();
    let list = (allMembers || []).filter((m) => m.uid !== excludeUid);
    if (q) list = list.filter((m) => m.displayName.toLowerCase().includes(q));
    const MAX_RESULTS = typeof window !== 'undefined' && window.innerWidth < 640 ? 5 : 8;
    return list.slice(0, MAX_RESULTS);
  }, [allMembers, userMentionQuery, excludeUid]);

  // Reset highlight when the query changes.
  useEffect(() => { setMentionIndex(0); }, [mentionQuery]);

  // Clamp the highlight when the filtered list shrinks under an open picker (e.g. the live drops
  // list changes) so Enter always lands on a valid row instead of a silent no-op past the end.
  useEffect(() => {
    setMentionIndex((idx) => Math.max(0, Math.min(idx, filteredMentionDrops.length - 1)));
  }, [filteredMentionDrops]);

  // Keep the highlighted dropdown row in view while arrow-navigating.
  useEffect(() => {
    if (!showMention) return;
    const el = dropdownRef.current?.querySelector('[data-drop-highlighted="true"]');
    if (el) el.scrollIntoView({ block: 'nearest' });
  }, [mentionIndex, showMention]);

  // Reset highlight when the @ query changes.
  useEffect(() => { setUserMentionIndex(0); }, [userMentionQuery]);

  // Clamp the @ highlight when its filtered list shrinks so Enter always lands on a valid row.
  useEffect(() => {
    setUserMentionIndex((idx) => Math.max(0, Math.min(idx, filteredMembers.length - 1)));
  }, [filteredMembers]);

  // Keep the highlighted @member row in view while arrow-navigating.
  useEffect(() => {
    if (!showUserMention) return;
    const el = userDropdownRef.current?.querySelector('[data-member-highlighted="true"]');
    if (el) el.scrollIntoView({ block: 'nearest' });
  }, [userMentionIndex, showUserMention]);

  // EXTERNAL → DOM. Fires when `content` changes for reasons other than typing (mount, edit-load,
  // voice appends), OR when the editor (re)mounts (mountKey — see setEditorRef). The guard prevents
  // innerHTML rewrites during typing (caret-safety).
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    // Remount detection (belt-and-suspenders): a conditionally-rendered editor that remounts comes
    // back as an EMPTY DOM node while lastSerializedRef still holds the prior value. setEditorRef
    // already nulls lastSerializedRef on attach for chat callers; this covers any future caller that
    // remounts without the callback. A truthy serialized value facing an empty DOM → reset → re-render.
    // Never fires during typing: deleting to nothing sets content='' and lastSerialized='' (falsy).
    if (lastSerializedRef.current && editor.childNodes.length === 0) {
      lastSerializedRef.current = null;
    }
    if (content !== lastSerializedRef.current) {
      if (enableExternalInsertion) savedExternalCaretRef.current = null;
      editor.innerHTML = renderContentToHtml(content, allDrops, allMembers || [], foundClassName, deletedClassName, memberClassName || '', !!agentScope);
      lastSerializedRef.current = content;
      placeCaretAtEnd(editor);
    }
    // allDrops / class names are read via closure at the moment content/mount changes; depending on
    // them would re-run this effect on every parent render and risk caret disruption.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [content, mountKey]);

  useEffect(() => {
    if (!enableExternalInsertion || !editorRef.current) return;
    document.addEventListener('selectionchange', snapshotExternalCaret);
    return () => {
      document.removeEventListener('selectionchange', snapshotExternalCaret);
      savedExternalCaretRef.current = null;
    };
  }, [enableExternalInsertion, mountKey, snapshotExternalCaret]);

  // DOM → EXTERNAL. Read-only on input: serialize and sync state. Never writes innerHTML back.
  const handleInput = () => {
    const editor = editorRef.current;
    if (!editor) return;
    snapshotExternalCaret();
    const serialized = serializeNode(editor, !!agentScope);
    lastSerializedRef.current = serialized;
    setContent(serialized);

    // Detect a #query OR @query at the caret — only meaningful inside a text node (chips are atomic).
    // The caret is at one position, so at most one picker can be active; they share the trigger-node
    // refs and whichever detection fires first wins.
    const sel = window.getSelection();
    const node = sel?.anchorNode;
    if (sel && sel.rangeCount && node && editor.contains(node) && node.nodeType === Node.TEXT_NODE) {
      const textBefore = (node.textContent || '').slice(0, sel.anchorOffset);
      const hashTrigger = detectHashtagTrigger(textBefore);
      const atTrigger = allMembers && allMembers.length > 0 ? detectMentionTrigger(textBefore) : null;

      // D45.4 "Escape stays closed": fold the detections through the dismissal records BEFORE
      // opening. A record only matches the same text node + trigger start + kind; a vanished or
      // moved trigger clears it, which re-arms the picker.
      const dropDecision = evaluateTrigger(dismissedTriggerRef.current, 'drop',
        hashTrigger ? { node, startIndex: hashTrigger.startIndex } : null);
      const userDecision = allMembers && allMembers.length > 0
        ? evaluateTrigger(dropDecision.state, 'user', atTrigger ? { node, startIndex: atTrigger.startIndex } : null)
        : { open: false, state: dropDecision.state };
      dismissedTriggerRef.current = userDecision.state;

      if ((!agentScope || agentPickerEnabled) && hashTrigger && hashTrigger.query.length > 0 && dropDecision.open) {
        if (agentScope) setAgentPickerContext(externalCaretScope);
        setShowMention(true);
        setMentionQuery(hashTrigger.query);
        mentionTextNodeRef.current = node as Text;
        mentionStartOffsetRef.current = hashTrigger.startIndex;
        setShowUserMention(false);
        setUserMentionQuery('');
        return;
      }
      // @member picker — only when a member source is wired (composer). Without allMembers the @
      // trigger stays inert, so the inline edit box and the drop-note editor remain @-free (v1).
      if (allMembers && allMembers.length > 0 && atTrigger && atTrigger.query.length > 0 && userDecision.open) {
        setShowUserMention(true);
        setUserMentionQuery(atTrigger.query);
        mentionTextNodeRef.current = node as Text;
        mentionStartOffsetRef.current = atTrigger.startIndex;
        setShowMention(false);
        setMentionQuery('');
        return;
      }
      // Suppressed or no live trigger: fall through and close.
    } else {
      // Caret not in a text node (chip adjacency, outside the editor): nothing to compare
      // against, so re-arm the pickers for the next #/@.
      dismissedTriggerRef.current = NO_DISMISSED_TRIGGERS;
    }
    setShowMention(false);
    setMentionQuery('');
    setShowUserMention(false);
    setUserMentionQuery('');
    mentionTextNodeRef.current = null;
  };

  const insertMention = (drop: Drop) => {
    if (agentScope) {
      const current = allDrops.find(item => item.id === drop.id);
      if (!agentPickerEnabled || agentPickerContext !== externalCaretScope || !isAgentDropEligible(current, agentScope)) {
        setAgentPickToken(value => value + 1);
        return;
      }
      drop = current;
    }
    if (agentScope) {
      const editor = editorRef.current;
      if (!editor) return;
      const selection = window.getSelection();
      const node = mentionTextNodeRef.current;
      const range = document.createRange();
      if (node && editor.contains(node) && node.nodeType === Node.TEXT_NODE) {
        const length = node.textContent?.length ?? 0;
        const start = Math.min(mentionStartOffsetRef.current, length);
        const end = selection?.anchorNode === node ? selection.anchorOffset : length;
        range.setStart(node, start);
        range.setEnd(node, Math.max(start, Math.min(end, length)));
      } else if (selection?.rangeCount && rangeIsInsideEditor(selection.getRangeAt(0), editor)) {
        range.setStart(selection.getRangeAt(0).startContainer, selection.getRangeAt(0).startOffset);
        range.setEnd(selection.getRangeAt(0).endContainer, selection.getRangeAt(0).endOffset);
      } else {
        range.selectNodeContents(editor);
        range.collapse(false);
      }
      const caret = insertUndoableAgentChip(editor, range, createChipElement(drop, foundClassName));
      if (externalCaretScope) savedExternalCaretRef.current = { range: caret, scope: externalCaretScope };
      const serialized = serializeNode(editor, true);
      lastSerializedRef.current = serialized;
      setContent(serialized);
      setShowMention(false);
      setMentionQuery('');
      setMentionIndex(0);
      mentionTextNodeRef.current = null;
      dismissedTriggerRef.current = NO_DISMISSED_TRIGGERS; // a pick re-arms both pickers
      return;
    }
    if (allDrops.find((item) => item.id === drop.id)?.isStaged || !allDrops.some((item) => item.id === drop.id)) return;
    const editor = editorRef.current;
    if (!editor) return;
    editor.focus();
    const sel = window.getSelection();
    const chip = createChipElement(drop, foundClassName);
    const zwsp = document.createTextNode(ZWSP);

    const node = mentionTextNodeRef.current;
    if (node && editor.contains(node) && node.nodeType === Node.TEXT_NODE) {
      // Replace the tracked #query range with [chip][zwsp].
      const len = node.textContent?.length ?? 0;
      const start = Math.min(mentionStartOffsetRef.current, len);
      let end = sel && sel.anchorNode === node ? sel.anchorOffset : len;
      end = Math.max(start, Math.min(end, len));
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, end);
      range.deleteContents();
      range.insertNode(zwsp);
      zwsp.parentNode?.insertBefore(chip, zwsp); // chip lands just before the ZWSP → [chip][zwsp]
    } else {
      // No tracked trigger — drop the chip at the current caret, else at the end.
      if (sel && sel.rangeCount && editor.contains(sel.anchorNode)) {
        const range = sel.getRangeAt(0);
        range.deleteContents();
        range.insertNode(zwsp);
        zwsp.parentNode?.insertBefore(chip, zwsp);
      } else {
        editor.appendChild(chip);
        editor.appendChild(zwsp);
      }
    }

    // Caret just after the ZWSP that follows the chip.
    const newRange = document.createRange();
    newRange.setStartAfter(zwsp);
    newRange.collapse(true);
    sel?.removeAllRanges();
    sel?.addRange(newRange);

    // Sync state from the mutated DOM (content will equal lastSerialized → no innerHTML rewrite).
    const serialized = serializeNode(editor, !!agentScope);
    lastSerializedRef.current = serialized;
    setContent(serialized);

    setShowMention(false);
    setMentionQuery('');
    setMentionIndex(0);
    mentionTextNodeRef.current = null;
    dismissedTriggerRef.current = NO_DISMISSED_TRIGGERS; // a pick re-arms both pickers
  };

  // Insert an @member chip — mirrors insertMention (drop) but for the member picker: replaces the
  // tracked @query range with [chip][zwsp], places the caret after, and re-serializes. Shares the
  // trigger-node refs (only one picker is active per input).
  const insertUserMention = (member: MemberInfo) => {
    const editor = editorRef.current;
    if (!editor) return;
    editor.focus();
    const sel = window.getSelection();
    const chip = createMemberChipElement(member, memberClassName || '');
    const zwsp = document.createTextNode(ZWSP);

    const node = mentionTextNodeRef.current;
    if (node && editor.contains(node) && node.nodeType === Node.TEXT_NODE) {
      const len = node.textContent?.length ?? 0;
      const start = Math.min(mentionStartOffsetRef.current, len);
      let end = sel && sel.anchorNode === node ? sel.anchorOffset : len;
      end = Math.max(start, Math.min(end, len));
      const range = document.createRange();
      range.setStart(node, start);
      range.setEnd(node, end);
      range.deleteContents();
      range.insertNode(zwsp);
      zwsp.parentNode?.insertBefore(chip, zwsp);
    } else {
      if (sel && sel.rangeCount && editor.contains(sel.anchorNode)) {
        const range = sel.getRangeAt(0);
        range.deleteContents();
        range.insertNode(zwsp);
        zwsp.parentNode?.insertBefore(chip, zwsp);
      } else {
        editor.appendChild(chip);
        editor.appendChild(zwsp);
      }
    }

    const newRange = document.createRange();
    newRange.setStartAfter(zwsp);
    newRange.collapse(true);
    sel?.removeAllRanges();
    sel?.addRange(newRange);

    const serialized = serializeNode(editor);
    lastSerializedRef.current = serialized;
    setContent(serialized);

    setShowUserMention(false);
    setUserMentionQuery('');
    setUserMentionIndex(0);
    mentionTextNodeRef.current = null;
    dismissedTriggerRef.current = NO_DISMISSED_TRIGGERS; // a pick re-arms both pickers
  };

  const insertExternalDrop = useCallback((
    drop: Drop,
    requestScope: string,
  ): 'not-ready' | 'inserted' | 'invalid' => {
    if (!enableExternalInsertion || !externalCaretScope || requestScope !== externalCaretScope) return 'invalid';
    const editor = editorRef.current;
    if (!editor || lastSerializedRef.current !== content) return 'not-ready';

    const currentDrop = allDrops.find((item) => item.id === drop.id);
    if (!currentDrop || currentDrop.isStaged || currentDrop.type === 'call' || currentDrop.workspaceId !== requestScope) {
      return 'invalid';
    }

    const liveSelection = window.getSelection();
    let insertionRange: Range | null = null;
    if (liveSelection && liveSelection.rangeCount) {
      const liveRange = liveSelection.getRangeAt(0);
      if (rangeIsInsideEditor(liveRange, editor)) {
        insertionRange = liveRange.cloneRange();
        if (!insertionRange.collapsed) insertionRange.collapse(false);
      }
    }
    if (!insertionRange) {
      const saved = savedExternalCaretRef.current;
      if (saved && saved.scope === requestScope && rangeIsInsideEditor(saved.range, editor)) {
        insertionRange = saved.range.cloneRange();
        if (!insertionRange.collapsed) insertionRange.collapse(false);
      }
    }
    if (!insertionRange) {
      insertionRange = document.createRange();
      insertionRange.selectNodeContents(editor);
      insertionRange.collapse(false);
    }

    editor.focus();
    const selection = window.getSelection();
    if (selection) {
      selection.removeAllRanges();
      selection.addRange(insertionRange);
    }

    const chip = createChipElement(currentDrop, foundClassName);
    const zwsp = document.createTextNode(ZWSP);
    insertionRange.insertNode(chip);
    chip.parentNode?.insertBefore(zwsp, chip.nextSibling);

    const newRange = document.createRange();
    newRange.setStartAfter(zwsp);
    newRange.collapse(true);
    selection?.removeAllRanges();
    selection?.addRange(newRange);
    savedExternalCaretRef.current = { range: newRange.cloneRange(), scope: requestScope };

    const serialized = serializeNode(editor);
    lastSerializedRef.current = serialized;
    setContent(serialized);

    setShowMention(false);
    setMentionQuery('');
    setMentionIndex(0);
    setShowUserMention(false);
    setUserMentionQuery('');
    setUserMentionIndex(0);
    mentionTextNodeRef.current = null;
    mentionStartOffsetRef.current = 0;
    dismissedTriggerRef.current = NO_DISMISSED_TRIGGERS; // a pick re-arms both pickers
    return 'inserted';
  }, [enableExternalInsertion, externalCaretScope, content, allDrops, foundClassName, setContent]);

  const insertAgentDrop = useCallback((
    drop: Drop,
    requestScope: string | null,
    requestScopeKey: string,
  ): 'not-ready' | 'inserted' | 'invalid' => {
    if (!agentScope || !enableExternalInsertion || !externalCaretScope ||
        requestScopeKey !== externalCaretScope || requestScope !== agentScope.workspaceId) return 'invalid';
    const editor = editorRef.current;
    if (!editor || lastSerializedRef.current !== content) return 'not-ready';

    const currentDrop = allDrops.find((item) => item.id === drop.id);
    if (!isAgentDropEligible(currentDrop, agentScope)) {
      return 'invalid';
    }

    const liveSelection = window.getSelection();
    let insertionRange: Range | null = null;
    if (liveSelection && liveSelection.rangeCount) {
      const liveRange = liveSelection.getRangeAt(0);
      if (rangeIsInsideEditor(liveRange, editor)) {
        insertionRange = liveRange.cloneRange();
        if (!insertionRange.collapsed) insertionRange.collapse(false);
      }
    }
    if (!insertionRange) {
      const saved = savedExternalCaretRef.current;
      if (saved && saved.scope === requestScopeKey && rangeIsInsideEditor(saved.range, editor)) {
        insertionRange = saved.range.cloneRange();
        if (!insertionRange.collapsed) insertionRange.collapse(false);
      }
    }
    if (!insertionRange) {
      insertionRange = document.createRange();
      insertionRange.selectNodeContents(editor);
      insertionRange.collapse(false);
    }

    editor.focus();
    const selection = window.getSelection();
    if (selection) {
      selection.removeAllRanges();
      selection.addRange(insertionRange);
    }

    const caret = insertUndoableAgentChip(editor, insertionRange, createChipElement(currentDrop, foundClassName));
    savedExternalCaretRef.current = { range: caret, scope: requestScopeKey };

    const serialized = serializeNode(editor, true);
    lastSerializedRef.current = serialized;
    setContent(serialized);

    setShowMention(false);
    setMentionQuery('');
    setMentionIndex(0);
    setShowUserMention(false);
    setUserMentionQuery('');
    setUserMentionIndex(0);
    mentionTextNodeRef.current = null;
    mentionStartOffsetRef.current = 0;
    dismissedTriggerRef.current = NO_DISMISSED_TRIGGERS; // a pick re-arms both pickers
    return 'inserted';
  }, [agentScope, enableExternalInsertion, externalCaretScope, content, allDrops, foundClassName, setContent]);

  // Record the trigger occurrence Escape just dismissed so handleInput keeps it closed (D45.4).
  const dismissActiveTrigger = (kind: PickerKind) => {
    const node = mentionTextNodeRef.current;
    if (!node) return;
    dismissedTriggerRef.current = dismissTrigger(
      dismissedTriggerRef.current, kind, { node, startIndex: mentionStartOffsetRef.current });
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (agentScope && e.nativeEvent.isComposing) return;
    if (agentScope && showMention && e.key === 'Escape') {
      e.preventDefault();
      dismissActiveTrigger('drop');
      setShowMention(false);
      setMentionQuery('');
      setMentionIndex(0);
      return;
    }
    if (showUserMention && filteredMembers.length > 0) {
      if (e.key === 'ArrowUp') { e.preventDefault(); setUserMentionIndex((p) => Math.max(0, p - 1)); return; }
      if (e.key === 'ArrowDown') { e.preventDefault(); setUserMentionIndex((p) => Math.min(filteredMembers.length - 1, p + 1)); return; }
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); const m = filteredMembers[userMentionIndex]; if (m) insertUserMention(m); return; }
      if (e.key === 'Escape') {
        e.preventDefault();
        dismissActiveTrigger('user');
        setShowUserMention(false);
        setUserMentionQuery('');
        setUserMentionIndex(0);
        return;
      }
    }
    if (showMention && filteredMentionDrops.length > 0) {
      if (e.key === 'ArrowUp') { e.preventDefault(); setMentionIndex((p) => Math.max(0, p - 1)); return; }
      if (e.key === 'ArrowDown') { e.preventDefault(); setMentionIndex((p) => Math.min(filteredMentionDrops.length - 1, p + 1)); return; }
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); const sel = filteredMentionDrops[mentionIndex]; if (sel) insertMention(sel); return; }
      if (e.key === 'Escape') {
        e.preventDefault();
        dismissActiveTrigger('drop');
        setShowMention(false);
        setMentionQuery('');
        setMentionIndex(0);
        return;
      }
    }
    // Otherwise default: Enter inserts a newline (browser); we map <br>/<div>/<p> → \n on serialize.
  };

  const handleBlur = (e: FocusEvent<HTMLDivElement>) => {
    if (dropdownRef.current?.contains(e.relatedTarget as Node)) return;
    if (userDropdownRef.current?.contains(e.relatedTarget as Node)) return;
    setShowMention(false);
    setShowUserMention(false);
    // Leaving the editor re-arms both pickers.
    dismissedTriggerRef.current = NO_DISMISSED_TRIGGERS;
  };

  const focusEditor = () => {
    const editor = editorRef.current;
    if (!editor) return;
    editor.focus();
    placeCaretAtEnd(editor);
  };

  return {
    editorRef,
    setEditorRef,
    dropdownRef,
    showMention: agentPickerOpen,
    mentionQuery,
    mentionIndex,
    setMentionIndex,
    filteredMentionDrops,
    handleInput,
    handleKeyDown,
    handleBlur,
    insertMention,
    insertExternalDrop,
    insertAgentDrop,
    snapshotExternalCaret,
    editorMountKey: mountKey,
    focusEditor,
    // @member picker API (composer-only; no-op where no member source is wired)
    userDropdownRef,
    showUserMention,
    userMentionQuery,
    userMentionIndex,
    setUserMentionIndex,
    filteredMembers,
    insertUserMention,
  };
}
