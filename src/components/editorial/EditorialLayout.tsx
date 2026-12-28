'use client';

import { useModalFade } from '@/hooks/useModalFade';
import { LoadingIndicator } from '@/components/LoadingIndicator';
import { memo, useRef, useState, useEffect } from 'react';
import { AgentDropRequest, ChatDropRequest, Drop, Workspace, ExpirationOption } from '@/types';
import { EditorialPreviewModal } from './EditorialPreviewModal';
import { EditorialCreateWorkspaceModal } from './EditorialCreateWorkspaceModal';
import { EditorialJoinWorkspaceModal } from './EditorialJoinWorkspaceModal';
import { EditorialAuthModal } from './EditorialAuthModal';
import { EditorialVerifyEmailModal } from './EditorialVerifyEmailModal';
import { EditorialSettingsModal } from './EditorialSettingsModal';
import { EditorialHeader } from './EditorialHeader';
import { EditorialDropZone } from './EditorialDropZone';
import { EditorialDropList } from './EditorialDropList';
import { EditorialChatPanel } from './EditorialChatPanel';
import { EditorialStatusPanel } from './EditorialStatusPanel';
import { EditorialThemeSelector } from './EditorialThemeSelector';
import { EditorialSavedPaths } from './EditorialSavedPaths';
import { getEditorialThemeColors } from './editorialTheme';
import { EditorialQuickJump } from './EditorialQuickJump';
import { retractFooterIfUp } from '../SmoothScrollProvider';
import type { DropSortMode } from '@/lib/auth';

// PERF(PF-1, Order 8h): memoized at module scope so its identity never changes. The chat
// toggle's connection churn re-renders the layout many times; the list must skip those
// commits unless one of its own inputs actually changed.
const MemoEditorialDropList = memo(EditorialDropList);

// PERF(PF-1, Order 10): memoized at module scope — the showChat commit re-renders the whole
// layout; these left-column components skip unless one of their own inputs changed.
const MemoEditorialStatusPanel = memo(EditorialStatusPanel);
const MemoEditorialThemeSelector = memo(EditorialThemeSelector);
const MemoEditorialSavedPaths = memo(EditorialSavedPaths);
import { EditorialTextModal } from './EditorialTextModal';
import { EditorialMoveDropModal } from './EditorialMoveDropModal';
import { startDropOperation } from '@/lib/operationCenter';
import WorkspaceOptionsModal from '@/components/WorkspaceOptionsModal';
import { useModalBackClose } from '@/hooks/useModalBackClose';
import { useIsMobile } from '@/hooks/useIsMobile';
import { moveDrop, copyDrop } from '@/lib/drops';
import { ensureCategoriesForTarget } from '@/lib/categories';
import { LiveCallModal } from '../call/LiveCallModal';
import type { CallMeshState } from '@/hooks/useLiveKitCall';
import dynamic from 'next/dynamic';
import { useEditorialClientTier } from '@/hooks/useEditorialClientTier';

// Mobile shell (≤767px only) — lazy so desktop users never download it. ssr:false is safe:
// the server render and first client render both take the desktop path (hook default false).
const EditorialMobileShell = dynamic(
  () => import('./mobile/EditorialMobileShell').then(m => m.EditorialMobileShell),
  { ssr: false }
);

type Theme = 'light' | 'dark' | 'minimal';
type LayoutMode = 'classic' | 'editorial';

interface EditorialLayoutProps {
  theme: Theme;
  setTheme: (t: Theme) => void;
  themeColors: {
    isDark: boolean;
    isMinimal: boolean;
    bgColor: string;
    cardBg: string;
    borderColor: string;
    textColor: string;
    textMuted: string;
    headerBg: string;
    accentColor: string;
    dropZoneBg: string;
  };
  user: any;
  layoutMode: LayoutMode;
  quickJumpExternalBlocked: boolean;
  setLayoutMode: (l: LayoutMode) => void;
  showChat: boolean;
  setShowChat: (v: boolean) => void;
  pendingChatDropRequest?: ChatDropRequest;
  pendingAgentDropRequest?: AgentDropRequest;
  onSendDropToAgent?: (drop: Drop) => void;
  onAgentDropHandled?: (requestId: number) => void;
  onSendDropToChat?: (drop: Drop) => void;
  onChatDropHandled?: (requestId: number) => void;
  onToggleChat?: () => void;
  chatMode?: 'ai' | 'group';
  setChatMode: (v: 'ai' | 'group') => void;
  unreadCount?: number;
  notifPermission?: NotificationPermission;
  notifMuted?: boolean;
  onToggleNotifications?: () => void;
  footerEnabled?: boolean;
  onToggleFooterEnabled?: () => void;
  onSortModeChange?: (mode: DropSortMode, spaceKey: string) => void;
  showSettingsModal: boolean;
  setShowSettingsModal: (v: boolean) => void;
  showAuthModal: boolean;
  setShowAuthModal: (v: boolean) => void;
  showVerifyModal: boolean;
  setShowVerifyModal: (v: boolean) => void;
  verifyEmail: string;
  showCreateModal: boolean;
  setShowCreateModal: (v: boolean) => void;
  showJoinModal: boolean;
  setShowJoinModal: (v: boolean) => void;
  createdWorkspace: { name: string; inviteCode: string } | null;
  setCreatedWorkspace: (v: { name: string; inviteCode: string } | null) => void;
  workspaceToDelete: Workspace | null;
  setWorkspaceToDelete: (v: Workspace | null) => void;
  workspaceToLeave: Workspace | null;
  setWorkspaceToLeave: (v: Workspace | null) => void;
  isDeletingWorkspace: boolean;
  isLeavingWorkspace: boolean;
  isKicking: boolean;
  onKick: (memberUid: string) => void;
  previewDrop: Drop | null;
  setPreviewDrop: (v: Drop | null) => void;
  previewLoading: boolean;
  setPreviewLoading: (v: boolean) => void;
  encryptionInitializing: boolean;
  workspaces: Workspace[];
  currentWorkspace: Workspace | null;
  currentWorkspaceId: string | null;
  workspaceMembers: any[];
  resolvedWorkspaceMembers: any[];
  mentionedWorkspaceIds: Set<string>;
  presenceMap: Record<string, { lastSeen: number; online: boolean }>;
  switchWorkspace: (id: string | null) => void;
  drops: Drop[];
  dropsLoading: boolean;
  refreshDrops: () => void;
  categories: any[];
  handleCreateCategory: (name: string) => Promise<string | null>;
  handleDeleteCategory: (id: string, name: string) => void;
  handleCreateWorkspace: (name: string) => Promise<void>;
  handleJoinWorkspace: (code: string) => Promise<{ success: boolean; error?: string }>;
  handleDeleteWorkspace: (forceEndAck?: boolean) => void;
  forceEndPending: boolean;
  handleLeaveWorkspace: () => void;
  handleLeaveAndTransfer: (newOwnerId: string) => void;
  handlePreview: (drop: Drop) => void;
  handleOpenRootDrop: (drop: Drop) => void;
  handleOpenMentionedDrop: (drop: Drop) => void;
  handlePreviewBack: () => void;
  handleClosePreview: () => void;
  clearPreviewTrail: () => void;
  dropTrailLength: number;
  handleShowVerifyModal: (email: string) => void;
  handleCheckVerification: () => Promise<boolean>;
  signIn: () => Promise<void>;
  emailSignIn: (e: string, p: string) => Promise<{ error?: string; needsVerification?: boolean }>;
  signUp: (e: string, p: string) => Promise<{ error?: string; success?: boolean }>;
  resetPassword: (e: string) => Promise<{ success: boolean; error?: string }>;
  resendVerification: () => Promise<{ success: boolean; error?: string }>;
  signOutUser: () => void;
  updateDisplayName: (n: string) => void;
  reauthenticateUser: (p?: string) => Promise<{ success: boolean; error?: string }>;
  editDrop: Drop | null;
  setEditDrop: (d: Drop | null) => void;
  handleEditDrop: (drop: Drop) => void;
  handleEditSubmit: (drop: Drop, updates: { name?: string; content?: string; category?: string | null; categories?: string[]; expirationOption?: ExpirationOption; imageFile?: File | null; imageRemoved?: boolean; locked?: boolean; imagePreviewData?: string; reminderAt?: Date | null; reminderSetByUid?: string | null; reminderDismissedBy?: string | null }) => Promise<boolean>;
  // Closes the edit modal and re-opens the preview with the pre-edit drop (X/backdrop/cancel paths).
  onEditClose: () => void;
  // Invalidates any in-flight preview decrypt (page-level epoch) — called when an overlay the
  // layout opens from the preview (the move modal) supersedes it.
  handlePreviewInvalidate: () => void;
  // True while the edit modal is being prepared — the preview's Edit button shows a spinner.
  editPreparing: boolean;
  // LIVE CALL
  hoverable: boolean;
  activeCallDrop: Drop | null;
  callMinimized: boolean;
  callState: CallMeshState;
  reopenCallDropId?: string;
  callCanStart: boolean;
  callAccessLoading: boolean;
  callAccessError: string | null;
  onRefreshCallAccess: () => Promise<void>;
  onExportWorkspace?: () => void;
  onImportWorkspace?: () => void;
  onExportPersonal?: () => void;
  onOpenPersonalOptions?: () => void;
  youtubeBackfillVisible: boolean;
  onOpenYoutubeBackfill: () => void;
  onStartCall: (callDropId: string, stream: MediaStream | null, callInfo?: { created?: boolean; callState?: 'live' | 'pending'; attemptToken?: string | null; livekitRoomName?: string; callHostUid?: string; creatorName?: string; callParticipantUids?: string[] }) => void | Promise<void>;
  onJoinCall: (drop: Drop) => void;
  onMinimizeCall: () => void;
  onLeaveCall: () => void;
}

export function EditorialLayout(props: EditorialLayoutProps) {
  const {
    theme, setTheme, themeColors,
    user, layoutMode, setLayoutMode, quickJumpExternalBlocked,
    showChat, setShowChat,
    pendingChatDropRequest, onSendDropToChat, onChatDropHandled,
    pendingAgentDropRequest, onSendDropToAgent, onAgentDropHandled,
    onToggleChat,
    chatMode = 'ai', setChatMode,
    unreadCount = 0,
    notifPermission, notifMuted, onToggleNotifications,
    footerEnabled, onToggleFooterEnabled, onSortModeChange,
    showSettingsModal, setShowSettingsModal,
    showAuthModal, setShowAuthModal,
    showVerifyModal, setShowVerifyModal,
    verifyEmail,
    showCreateModal, setShowCreateModal,
    showJoinModal, setShowJoinModal,
    createdWorkspace, setCreatedWorkspace,
    workspaceToDelete, setWorkspaceToDelete,
    workspaceToLeave, setWorkspaceToLeave,
    isDeletingWorkspace, isLeavingWorkspace, isKicking, onKick,
    previewDrop, setPreviewDrop,
    previewLoading, setPreviewLoading,
    encryptionInitializing,
    workspaces, currentWorkspace, currentWorkspaceId, workspaceMembers, resolvedWorkspaceMembers, mentionedWorkspaceIds, presenceMap,
    switchWorkspace,
    drops, dropsLoading, refreshDrops,
    categories, handleCreateCategory, handleDeleteCategory,
    handleCreateWorkspace, handleJoinWorkspace,
    handleDeleteWorkspace, forceEndPending, handleLeaveWorkspace, handleLeaveAndTransfer,
    handlePreview, handleOpenRootDrop, handleOpenMentionedDrop, handlePreviewBack,
    handleClosePreview, clearPreviewTrail, dropTrailLength,
    handleShowVerifyModal, handleCheckVerification,
    signIn, emailSignIn, signUp, resetPassword, resendVerification,
    signOutUser, updateDisplayName, reauthenticateUser,
    editDrop, handleEditDrop, handleEditSubmit, onEditClose, handlePreviewInvalidate, editPreparing,
    hoverable, activeCallDrop, callMinimized, callState, reopenCallDropId, callCanStart, callAccessLoading, callAccessError, onRefreshCallAccess,
    onExportWorkspace, onImportWorkspace, onExportPersonal, onOpenPersonalOptions,
    youtubeBackfillVisible, onOpenYoutubeBackfill,
    onStartCall, onJoinCall, onMinimizeCall, onLeaveCall,
  } = props;

  // Ref to always access the latest drops value (avoids stale closure issues)
  const dropsRef = useRef(drops);
  dropsRef.current = drops;
  // Move drop state
  const [moveDrops, setMoveDrops] = useState<Drop[] | null>(null);
  const [wordAnimEnabled, setWordAnimEnabled] = useState(true);
  const [wordAnimStyle, setWordAnimStyle] = useState('cascade');
  const [wordAnimHold, setWordAnimHold] = useState(35000);

  useEffect(() => {
    try {
      const e = localStorage.getItem('dropsync_word_anim_enabled');
      if (e === 'false') setWordAnimEnabled(false);
      const s = localStorage.getItem('dropsync_word_anim_style');
      if (s) setWordAnimStyle(s);
      const h = Number(localStorage.getItem('dropsync_word_anim_hold'));
      if (h === 5000 || h === 15000 || h === 35000) setWordAnimHold(h);
    } catch {}
  }, []);

  const updateWordAnimEnabled = (v: boolean) => {
    setWordAnimEnabled(v);
    try { localStorage.setItem('dropsync_word_anim_enabled', String(v)); } catch {}
  };
  const updateWordAnimStyle = (s: string) => {
    setWordAnimStyle(s);
    try { localStorage.setItem('dropsync_word_anim_style', s); } catch {}
  };
  const updateWordAnimHold = (ms: number) => {
    setWordAnimHold(ms);
    try { localStorage.setItem('dropsync_word_anim_hold', String(ms)); } catch {}
  };
  // Preview-return memory: the drop the preview was showing when the move modal opened from the
  // preview. Re-opens the preview when the modal closes without a successful MOVE (or after a
  // successful COPY). Null for the bulk flow (EditorialDropList owns that modal) and cleared on a
  // MOVE — the drop has left this workspace, so there is nothing to return to.
  const [moveReturnDrop, setMoveReturnDrop] = useState<Drop | null>(null);
  // Browser/mobile back closes the inline member Leave modal (the other modals self-register).
  const { closing: leaveClosing, requestClose: onCloseLeave } = useModalFade(
    () => setWorkspaceToLeave(null), !!workspaceToLeave, workspaceToLeave ? () => undefined : undefined,
  );
  useModalBackClose(!!workspaceToLeave, onCloseLeave);
  // On mobile the chat is a stacked card (not a docked column) — back closes it. Desktop untouched.
  const isMobile = useIsMobile();
  useModalBackClose(!!showChat, () => setShowChat(false), isMobile);

  // Phone gate for the mobile redesign (decision #2: ≤767px). A NEW hook — useIsMobile above
  // is the 1023px stacked-chat behavior and stays exactly as it is. Desktop/tablet JSX below
  // is untouched; this early return is the only mobile-specific code in this file.
  const clientTier = useEditorialClientTier();
  const isPhone = clientTier === 'phone';

  // Re-open the preview with the drop the user was viewing before Move. An already-decrypted drop
  // renders instantly (no skeleton, no re-decrypt); a drop that was still decrypting when Move was
  // clicked runs the normal open flow (skeleton → decrypt → content).
  const returnToPreview = (returnDrop: Drop) => {
    if (previewDrop) return; // defensive: already back (e.g. an in-flight decrypt completed)
    if (returnDrop.encrypted) {
      handlePreview(returnDrop);
    } else {
      setPreviewDrop(returnDrop);
      setPreviewLoading(false);
    }
  };

  // Close the move modal (X / backdrop / Cancel / hardware-back — the modal's onClose contract is
  // unchanged; the parent decides what closing means). Preview-originated: re-open the preview.
  // Bulk (list) flow: no return memory → back to the list, exactly as before.
  const handleCloseMoveModal = () => {
    const returnDrop = moveReturnDrop;
    setMoveDrops(null);
    setMoveReturnDrop(null);
    if (returnDrop) returnToPreview(returnDrop);
  };

  const handleMoveDrop = async (drops: Drop[], targetWorkspaceId: string | null) => {
    if (!user || !drops.length) return;
    if (drops.some((drop) => drop.isStaged) || currentWorkspace?.isImporting) { alert('This item is still importing.'); return; }
    // D28h: EditorialMobileShell shares this handler. The phone keeps the old blocking flow
    // (its own modal spinner, no operations card) — only the ≥768px desktop path hands off.
    if (isPhone) {
      let catMap = new Map<string, string>();
      try {
        const allCatNames = Array.from(new Set(
          drops.flatMap(d => d.categories || (d.category ? [d.category] : []))
        ));
        if (allCatNames.length > 0) {
          catMap = await ensureCategoriesForTarget(targetWorkspaceId, user.uid, allCatNames);
        }
      } catch (error) {
        console.error('Category pre-resolution failed:', error);
        alert('Failed to prepare categories. Please try again.');
        return;
      }
      const results = await Promise.all(drops.map(d => moveDrop(d, targetWorkspaceId, user.uid, catMap)));
      const failures = results.filter(r => !r.success);
      if (failures.length === 0) {
        const previewOriginated = !!moveReturnDrop;
        setMoveDrops(null);
        setMoveReturnDrop(null);
        if (previewOriginated) {
          setPreviewDrop(null);
          setPreviewLoading(false);
        }
        refreshDrops();
      } else {
        alert(`${failures.length}/${drops.length} drops failed to move: ${failures[0].error}`);
      }
      return;
    }
    const previewOriginated = !!moveReturnDrop;
    setMoveDrops(null);
    setMoveReturnDrop(null); // the drop left this workspace — no preview return
    if (previewOriginated) {
      setPreviewDrop(null);
      setPreviewLoading(false);
    }
    startDropOperation({
      kind: 'move',
      drops,
      targetWorkspaceId,
      targetName: workspaces.find(w => w.id === targetWorkspaceId)?.name ?? 'Personal',
      currentUserId: user.uid,
      onSettled: refreshDrops,
    });
  };

  const handleCopyDrop = async (drops: Drop[], targetWorkspaceId: string | null) => {
    if (!user || !drops.length) return;
    // D28h: phone keeps the old blocking copy flow (including its staged guard).
    if (isPhone) {
      if (drops.some((drop) => drop.isStaged) || currentWorkspace?.isImporting) { alert('This item is still importing.'); return; }
      let catMap = new Map<string, string>();
      try {
        const allCatNames = Array.from(new Set(
          drops.flatMap(d => d.categories || (d.category ? [d.category] : []))
        ));
        if (allCatNames.length > 0) {
          catMap = await ensureCategoriesForTarget(targetWorkspaceId, user.uid, allCatNames);
        }
      } catch (error) {
        console.error('Category pre-resolution failed:', error);
        alert('Failed to prepare categories. Please try again.');
        return;
      }
      const results = await Promise.all(drops.map(d => copyDrop(d, targetWorkspaceId, user.uid, catMap)));
      const failures = results.filter(r => !r.success);
      if (failures.length === 0) {
        const returnDrop = moveReturnDrop;
        setMoveDrops(null);
        setMoveReturnDrop(null);
        if (returnDrop) returnToPreview(returnDrop);
        refreshDrops();
      } else {
        alert(`${failures.length}/${drops.length} drops failed to copy: ${failures[0].error}`);
      }
      return;
    }
    const returnDrop = moveReturnDrop;
    setMoveDrops(null);
    setMoveReturnDrop(null);
    // The original still exists in this workspace — return to its preview (the copy is not shown).
    if (returnDrop) returnToPreview(returnDrop);
    startDropOperation({
      kind: 'copy',
      drops,
      targetWorkspaceId,
      targetName: workspaces.find(w => w.id === targetWorkspaceId)?.name ?? 'Personal',
      currentUserId: user.uid,
      onSettled: refreshDrops,
    });
  };

  const tc = getEditorialThemeColors(theme);

  const handleCloseCreateModal = () => {
    setShowCreateModal(false);
    setCreatedWorkspace(null);
  };

  // Handle preview drop from chat — switch workspace if needed, then open
  const handlePreviewDrop = async (dropId: string, workspaceId: string | null) => {
    if (workspaceId !== currentWorkspaceId) {
      switchWorkspace(workspaceId);
      await new Promise(r => setTimeout(r, 1000));
    }
    const found = dropsRef.current.find(d => d.id === dropId);
    if (found) {
      handleOpenRootDrop(found);
    }
  };

  // Phones render the dedicated mobile shell. Everything ≥768px falls through to the
  // original tree below, byte-identical (decision #27 acceptance gate). Nothing merges
  // to main until the whole mobile redesign is complete and owner-approved.
  if (isPhone) {
    return (
      <EditorialMobileShell
        theme={theme}
        setTheme={setTheme}
        encryptionInitializing={encryptionInitializing}
        showChat={showChat}
        setShowChat={setShowChat}
        onToggleChat={onToggleChat}
        unreadCount={unreadCount}
        chatMode={chatMode}
        setChatMode={setChatMode}
        user={user}
        showSettingsModal={showSettingsModal}
        setShowSettingsModal={setShowSettingsModal}
        onOpenSettings={() => { retractFooterIfUp(); setShowSettingsModal(true); }}
        onSettingsClosedOrDismissed={() => { setShowSettingsModal(false); signOutUser(); }}
        onResetPassword={resetPassword}
        onReauthenticate={reauthenticateUser}
        onNameUpdate={updateDisplayName}
        onLayoutChange={setLayoutMode}
        layoutMode={layoutMode}
        notifPermission={notifPermission}
        notifMuted={notifMuted}
        onToggleNotifications={onToggleNotifications}
        footerEnabled={footerEnabled}
        onToggleFooterEnabled={onToggleFooterEnabled}
        wordAnimEnabled={wordAnimEnabled}
        onToggleWordAnim={() => updateWordAnimEnabled(!wordAnimEnabled)}
        wordAnimStyle={wordAnimStyle}
        onWordAnimStyleChange={updateWordAnimStyle}
        wordAnimHold={wordAnimHold}
        onWordAnimHoldChange={updateWordAnimHold}
        currentWorkspaceId={currentWorkspaceId}
        currentWorkspace={currentWorkspace}
        workspaceMembers={resolvedWorkspaceMembers}
        presenceMap={presenceMap}
        drops={drops}
        onPreviewDrop={handlePreviewDrop}
        // ---- Order 2 (Drops view): the gate gains prop lines only; nothing else changes ----
        dropsLoading={dropsLoading}
        refreshDrops={refreshDrops}
        categories={categories}
        onCreateCategory={handleCreateCategory}
        onDeleteCategory={handleDeleteCategory}
        workspaces={workspaces}
        onSwitchWorkspace={switchWorkspace}
        mentionedWorkspaceIds={mentionedWorkspaceIds}
        showCreateModal={showCreateModal}
        setShowCreateModal={setShowCreateModal}
        createdWorkspace={createdWorkspace}
        setCreatedWorkspace={setCreatedWorkspace}
        showJoinModal={showJoinModal}
        setShowJoinModal={setShowJoinModal}
        workspaceToDelete={workspaceToDelete}
        setWorkspaceToDelete={setWorkspaceToDelete}
        workspaceToLeave={workspaceToLeave}
        setWorkspaceToLeave={setWorkspaceToLeave}
        leaveClosing={leaveClosing}
        onCloseLeave={onCloseLeave}
        isDeletingWorkspace={isDeletingWorkspace}
        isLeavingWorkspace={isLeavingWorkspace}
        isKicking={isKicking}
        onKick={onKick}
        onDeleteWorkspace={handleDeleteWorkspace}
        onLeaveWorkspace={handleLeaveWorkspace}
        onLeaveAndTransfer={handleLeaveAndTransfer}
        onOpenPersonalOptions={onOpenPersonalOptions}
        onImportWorkspace={onImportWorkspace}
        onCreateWorkspace={handleCreateWorkspace}
        onJoinWorkspace={handleJoinWorkspace}
        previewDrop={previewDrop}
        setPreviewDrop={setPreviewDrop}
        previewLoading={previewLoading}
        setPreviewLoading={setPreviewLoading}
        onOpenRootDrop={handleOpenRootDrop}
        onPreview={handlePreview}
        onOpenMentionedDrop={handleOpenMentionedDrop}
        onClosePreview={handleClosePreview}
        onPreviewBack={handlePreviewBack}
        clearPreviewTrail={clearPreviewTrail}
        dropTrailLength={dropTrailLength}
        onPreviewInvalidate={handlePreviewInvalidate}
        editPreparing={editPreparing}
        editDrop={editDrop}
        onEditDrop={handleEditDrop}
        onEditSubmit={handleEditSubmit}
        onEditClose={onEditClose}
        onMoveDrops={handleMoveDrop}
        onCopyDrops={handleCopyDrop}
        onSortModeChange={onSortModeChange}
        onExportWorkspace={onExportWorkspace}
        onExportPersonal={onExportPersonal}
        youtubeBackfillVisible={youtubeBackfillVisible}
        onOpenYoutubeBackfill={onOpenYoutubeBackfill}
        onJoinCall={onJoinCall}
        isReopenCallId={reopenCallDropId}
        hoverable={hoverable}
      />
    );
  }

  return (
    <div className={`relative flex h-[100dvh] flex-col overflow-x-hidden ${tc.bg} transition-colors duration-500`}>
      <EditorialQuickJump
        theme={theme}
        currentSpaceName={currentWorkspace?.name ?? 'Personal'}
        resourceScope={currentWorkspace?.id ?? 'personal'}
        userId={user?.uid ?? null}
        currentWorkspaceId={currentWorkspaceId}
        workspaces={workspaces}
        drops={drops}
        dropsLoading={dropsLoading}
        blocked={!!(quickJumpExternalBlocked || !user || encryptionInitializing || previewDrop || editDrop || moveDrops || showSettingsModal || showAuthModal || showVerifyModal || showCreateModal || showJoinModal || workspaceToDelete || workspaceToLeave || (activeCallDrop && !callMinimized) || (showChat && isMobile))}
        onSwitchWorkspace={switchWorkspace}
        onOpenRootDrop={handleOpenRootDrop}
      />
      {/* Encryption initializing overlay */}
      {encryptionInitializing && <LoadingIndicator fullScreen label="Setting up encryption" />}

      {/* Header */}
      <EditorialHeader
        theme={theme}
        onThemeChange={setTheme}
        onOpenSettings={() => { retractFooterIfUp(); setShowSettingsModal(true); }}
        onToggleChat={onToggleChat}
        chatOpen={showChat}
        unreadCount={unreadCount}
        user={user}
        onSignOut={signOutUser}
        workspaces={workspaces}
        currentWorkspace={currentWorkspace}
        currentUserId={user?.uid || null}
        onSwitch={switchWorkspace}
        onCreate={() => { retractFooterIfUp(); setShowCreateModal(true); }}
        onJoin={() => { retractFooterIfUp(); setShowJoinModal(true); }}
        onDelete={(ws) => { retractFooterIfUp(); setWorkspaceToDelete(ws); }}
        onLeave={(ws) => { retractFooterIfUp(); setWorkspaceToLeave(ws); }}
        onPersonalOptions={onOpenPersonalOptions}
        mentionedWorkspaceIds={mentionedWorkspaceIds}
      />

      {/* Main content - responsive: stacked on mobile/tablet, side-by-side on desktop */}
      <main id="app-main" className={`flex flex-col wide:flex-row flex-1 min-h-0 overflow-y-auto overscroll-contain editorial-scroll-hide wide:overflow-hidden py-6 wide:py-[45px] transition-[gap,padding] duration-[350ms] ease-[cubic-bezier(0.4,0,0.2,1)] px-4 sm:px-6 lg:px-[80px] ${showChat ? 'wide:gap-8' : 'wide:gap-[60px]'} gap-6`}>
        {/* Left column: DropZone + Status + Theme */}
        <div className={`wide:border-r ${tc.border} wide:overflow-y-auto editorial-scroll-hide wide:min-h-0 transition-all duration-[350ms] ease-[cubic-bezier(0.4,0,0.2,1)] wide:pr-5 w-full min-w-0 ${showChat ? 'wide:flex-[1.2_0_0px] wide:pl-1.5' : 'wide:flex-1 wide:pl-11'}`}>
          <div className="space-y-6">
            <EditorialDropZone
              theme={theme}
              importing={!!currentWorkspace?.isImporting}
              workspaceId={currentWorkspaceId}
              workspaceMembers={workspaceMembers}
              customCategories={categories.filter(c => !c.isStaged).map(c => c.name)}
              onCreateCategory={handleCreateCategory}
              showChat={showChat}
              editModalOpen={!!editDrop}
              onToggleChat={onToggleChat}
              unreadCount={unreadCount}
               mentionableDrops={drops}
               onStartCall={onStartCall}
                callCanStart={callCanStart}
                callAccessLoading={callAccessLoading}
                callAccessError={callAccessError}
                onRefreshCallAccess={onRefreshCallAccess}
              />

            {youtubeBackfillVisible && (
              <section className={`border ${tc.border} ${tc.cardBg} rounded-lg p-5`}>
                <p className={`text-xs ${tc.fontClass} ${tc.muted}`}>Saved video labels</p>
                <p className={`mt-2 text-sm leading-relaxed ${tc.fontClass} ${tc.muted}`}>
                  Add searchable titles and channel names to saved YouTube links. Existing drop content is not changed.
                </p>
                <button
                  type="button"
                  onClick={onOpenYoutubeBackfill}
                  className={`mt-4 w-full rounded-lg px-4 py-2.5 text-sm ${tc.fontClass} bg-[#1a1a1a] text-white transition-colors hover:bg-[#333]`}
                >
                  Find titles for my saved videos
                </button>
              </section>
            )}

            <MemoEditorialStatusPanel
              dropsCount={drops.length}
              encryptionInitializing={encryptionInitializing}
              theme={theme}
              showChat={showChat}
              showMascot
              animEnabled={wordAnimEnabled}
              animStyle={wordAnimStyle}
              animHold={wordAnimHold}
            />
            <MemoEditorialThemeSelector
              theme={theme}
              onThemeChange={setTheme}
              showChat={showChat}
            />
            <div className="hidden md:block">
              <MemoEditorialSavedPaths theme={theme} showChat={showChat} />
            </div>
          </div>
        </div>

        {/* Right column: Drops + Saved Paths */}
        <div className={`shrink-0 wide:overflow-y-auto editorial-scroll-hide wide:min-h-0 transition-all duration-[350ms] ease-[cubic-bezier(0.4,0,0.2,1)] w-full wide:[overflow-anchor:none] ${showChat ? 'wide:w-[480px] wide:min-w-[480px]' : 'wide:w-[520px] wide:min-w-[520px]'}`}>
          <div>
            <MemoEditorialDropList
              narrowTier={clientTier === 'middle' ? 'middle' : undefined}
              drops={drops}
              loading={dropsLoading}
              onDelete={refreshDrops}
              onPreview={handleOpenRootDrop}
              onEdit={handleEditDrop}
              workspaces={workspaces}
              theme={theme}
              currentUserId={user?.uid}
              categories={categories}
              onDeleteCategory={handleDeleteCategory}
              showChat={showChat}
              currentWorkspace={currentWorkspace}
              activeWorkspaceId={currentWorkspaceId}
              onSendToChat={hoverable ? onSendDropToChat : undefined}
              onSendToAgent={hoverable && !dropsLoading && (currentWorkspaceId === null || (currentWorkspace?.id === currentWorkspaceId && currentWorkspace.deleting !== true)) ? onSendDropToAgent : undefined}
              workspaceMembers={resolvedWorkspaceMembers}
              allDrops={drops}
              onJoinCall={onJoinCall}
              isReopenCallId={reopenCallDropId}
              hoverable={hoverable}
              onSortModeChange={onSortModeChange}
              onExportWorkspace={onExportWorkspace}
              onExportPersonal={onExportPersonal}
            />
          </div>
        </div>

        {/* Black backdrop behind chat — hides app during keyboard animations */}
        {showChat && (
          <div className="fixed inset-0 z-30 bg-black overflow-hidden wide:hidden" />
        )}

        {/* Chat panel: full screen overlay on mobile/tablet, slides in as third column on desktop */}
        <div
          className={`${showChat ? `absolute top-0 left-0 right-0 z-40 ${tc.bg} h-[100dvh] wide:static wide:inset-auto wide:z-auto wide:h-full wide:min-h-0` : 'hidden wide:block wide:w-0 wide:opacity-0 wide:translate-x-[30px]'} wide:shrink-0 wide:relative overflow-hidden transition-[width,opacity,transform,padding] duration-[350ms] ease-[cubic-bezier(0.4,0,0.2,1)] ${showChat ? 'wide:w-[420px] wide:opacity-100 wide:translate-x-0 wide:pl-0' : ''}`}
        >
          {showChat && (
            <EditorialChatPanel
              theme={theme}
              onClose={() => setShowChat(false)}
              onPreviewDrop={handlePreviewDrop}
              workspaceId={currentWorkspaceId}
              workspaceMembers={resolvedWorkspaceMembers}
              chatMode={chatMode}
              onChatModeChange={setChatMode}
              drops={drops}
              ownerId={currentWorkspace?.ownerId ?? null}
              presence={presenceMap}
              pendingChatDropRequest={hoverable ? pendingChatDropRequest : undefined} agentCapability={hoverable} agentScopeReady={!dropsLoading && (currentWorkspaceId === null || (currentWorkspace?.id === currentWorkspaceId && currentWorkspace.deleting !== true))} pendingAgentDropRequest={hoverable ? pendingAgentDropRequest : undefined} onAgentDropHandled={hoverable ? onAgentDropHandled : undefined}
              onChatDropHandled={hoverable ? onChatDropHandled : undefined}
            />
          )}
        </div>
      </main>

      {/* Preview Modal */}
      {previewDrop && (
        <EditorialPreviewModal
          drop={previewDrop}
          canMutate={!!user && (user.uid === previewDrop.userId || (!!currentWorkspace && user.uid === currentWorkspace.ownerId))}
          onClose={handleClosePreview}
          onBack={handlePreviewBack}
          canBack={dropTrailLength > 0}
          theme={theme}
          isLoading={previewLoading}
          onEdit={handleEditDrop}
          editPreparing={editPreparing}
          onMove={(drop) => {
            clearPreviewTrail();
            setPreviewDrop(null);
            setPreviewLoading(false);
            handlePreviewInvalidate(); // a late preview decrypt must not resurrect behind the modal
            setMoveReturnDrop(drop); // use the freshest version the user was viewing
            // Decrypted file previews intentionally have encrypted=false at runtime. Keep the raw
            // file record for Move/Copy's encryption decision, while taking fresh editable metadata
            // from the preview; text previews stay fully runtime-decrypted for the saved content.
            const persistedFile = drop.type === 'file' ? drops.find(d => d.id === drop.id) : null;
            const operationDrop = persistedFile
              ? {
                  ...persistedFile,
                  name: drop.name,
                  expiresAt: drop.expiresAt,
                  expirationOption: drop.expirationOption,
                  category: drop.category,
                  categories: drop.categories,
                  locked: drop.locked,
                  reminderAt: drop.reminderAt,
                  reminderSetByUid: drop.reminderSetByUid,
                  reminderDismissedBy: drop.reminderDismissedBy,
                }
              : drop;
            setMoveDrops([operationDrop]);
          }}
          allDrops={drops}
          onPreview={handleOpenMentionedDrop}
          currentUserId={user?.uid}
        />
      )}

      {/* Live Call Modal — rendered alongside PreviewModal when a call is active + not minimized */}
      {activeCallDrop && !callMinimized && (
        <LiveCallModal
          drop={activeCallDrop}
          variant="editorial"
          theme={theme}
          hoverable={hoverable}
          status={callState.status}
          participantUids={callState.participantUids}
          localStream={callState.localStream}
          localScreenStream={callState.localScreenStream}
          remoteStreams={callState.remoteStreams}
          remoteScreenStreams={callState.remoteScreenStreams}
          micEnabled={callState.micEnabled}
          cameraEnabled={callState.cameraEnabled}
          cameraAvailable={callState.cameraAvailable}
          screenSharing={callState.screenSharing}
          members={resolvedWorkspaceMembers}
          currentUserId={user?.uid}
          callLimitDeadlineAt={callState.callLimitDeadlineAt}
          trustedParticipantCount={callState.trustedParticipantCount}
          dailyMinutesUsed={callState.dailyMinutesUsed}
          callTotalMinutes={callState.callTotalMinutes}
          dailyUsageTrusted={callState.dailyUsageTrusted}
          callJoinedAtMs={callState.callJoinedAtMs}
          onMinimize={onMinimizeCall}
          onLeave={onLeaveCall}
          onToggleMic={callState.toggleMic}
          onToggleCamera={callState.toggleCamera}
          onToggleScreenShare={callState.toggleScreenShare}
        />
      )}

      {/* Move Drop Modal */}
      {moveDrops && (
        <EditorialMoveDropModal
          drops={moveDrops}
          workspaces={workspaces}
          currentWorkspaceId={currentWorkspaceId}
          onMove={handleMoveDrop}
          onCopy={handleCopyDrop}
          onClose={handleCloseMoveModal}
          theme={theme}
        />
      )}

      {/* Edit Text Modal */}
      {editDrop && (
        <EditorialTextModal
          onSubmit={async () => {}}
          onClose={onEditClose}
          theme={theme}
          customCategories={categories.filter(c => !c.isStaged).map(c => c.name)}
          onCreateCategory={handleCreateCategory}
          editDrop={editDrop}
          onEdit={handleEditSubmit}
          currentUserId={user?.uid}
          mentionableDrops={drops}
          canMutate={!!user && !!editDrop && (user.uid === editDrop.userId || (!!currentWorkspace && user.uid === currentWorkspace.ownerId))}
        />
      )}

      {/* Workspace Modals */}
      {showCreateModal && (
        <EditorialCreateWorkspaceModal
          onCreate={handleCreateWorkspace}
          onClose={handleCloseCreateModal}
          theme={theme}
        />
      )}

      {showJoinModal && (
        <EditorialJoinWorkspaceModal
          onJoin={handleJoinWorkspace}
          onClose={() => setShowJoinModal(false)}
          theme={theme}
        />
      )}

      {/* Workspace Options Modal (owner: delete, leave & transfer, or kick a member) */}
      {workspaceToDelete && (
        <WorkspaceOptionsModal
          workspace={workspaceToDelete}
          theme={theme}
          variant="editorial"
          isDeleting={isDeletingWorkspace}
          isLeaving={isLeavingWorkspace}
          isKicking={isKicking}
          onKick={onKick}
          currentUserId={user?.uid || null}
          onDelete={handleDeleteWorkspace}
          onLeaveAndTransfer={handleLeaveAndTransfer}
          onImport={onImportWorkspace ? () => { setWorkspaceToDelete(null); onImportWorkspace(); } : undefined}
          forceEndPending={forceEndPending}
          onClose={() => setWorkspaceToDelete(null)}
        />
      )}

      {/* Leave Workspace Confirmation Modal */}
      {workspaceToLeave && (
        <div className={`fixed inset-0 z-50 flex items-center justify-center overscroll-contain editorial-modal ${leaveClosing ? 'modal-fade-out' : 'modal-fade-in'}`}>
          <div className={`fixed inset-0 ${theme === 'dark' ? 'modal-frost-dark' : 'modal-frost'}`} onClick={() => !isLeavingWorkspace && onCloseLeave()} />
          <div className={`relative z-10 w-96 border ${tc.border} ${tc.cardBg} rounded-lg overflow-hidden`}>
            <div className={`px-5 py-4 border-b ${tc.border}`}>
              <h3 className={`text-sm font-medium ${tc.fontClass} ${tc.text}`}>
                Leave workspace
              </h3>
            </div>
            <div className="p-5">
              <p className={`text-sm mb-5 ${tc.fontClass} ${tc.muted}`}>
                Are you sure you want to leave &ldquo;{workspaceToLeave.name}&rdquo;?
              </p>
              <div className="flex gap-3">
                <button
                  onClick={onCloseLeave}
                  disabled={isLeavingWorkspace}
                  className={`flex-1 px-4 py-2.5 text-sm ${tc.fontClass} border ${tc.border} rounded-lg ${tc.text} hover:bg-[#1a1a1a] hover:text-white transition-colors disabled:opacity-50`}
                >
                  Cancel
                </button>
                <button
                  onClick={handleLeaveWorkspace}
                  disabled={isLeavingWorkspace}
                  className={`flex-1 px-4 py-2.5 text-sm ${tc.fontClass} bg-[#1a1a1a] hover:bg-[#333] text-white rounded-lg transition-colors flex items-center justify-center gap-2 disabled:opacity-50`}
                >
                  {isLeavingWorkspace ? (
                    <>
                      <div className="w-4 h-4 border-2 border-white border-t-transparent animate-spin rounded-full" />
                      Leaving...
                    </>
                  ) : (
                    'Leave'
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Auth Modal */}
      {showAuthModal && (
        <EditorialAuthModal
          onSignIn={emailSignIn}
          onSignUp={signUp}
          onResetPassword={resetPassword}
          onGoogleSignIn={signIn}
          onShowVerifyModal={handleShowVerifyModal}
          onClose={() => setShowAuthModal(false)}
          theme={theme}
        />
      )}

      {/* Verify Email Modal */}
      {showVerifyModal && (
        <EditorialVerifyEmailModal
          email={verifyEmail}
          onResend={resendVerification}
          onClose={() => setShowVerifyModal(false)}
          theme={theme}
        />
      )}

      {/* Settings Modal */}
      {showSettingsModal && user && (
        <EditorialSettingsModal
          user={user}
          onResetPassword={resetPassword}
          onReauthenticate={reauthenticateUser}
          onClose={() => setShowSettingsModal(false)}
          onDeleted={() => { setShowSettingsModal(false); signOutUser(); }}
          onSignOut={() => { setShowSettingsModal(false); signOutUser(); }}
          onNameUpdate={updateDisplayName}
          onLayoutChange={setLayoutMode}
          layoutMode={layoutMode}
          theme={theme}
          notifPermission={notifPermission}
          notifMuted={notifMuted}
          onToggleNotifications={onToggleNotifications}
          footerEnabled={footerEnabled}
          onToggleFooterEnabled={onToggleFooterEnabled}
          wordAnimEnabled={wordAnimEnabled}
          onToggleWordAnim={() => updateWordAnimEnabled(!wordAnimEnabled)}
          wordAnimStyle={wordAnimStyle}
          onWordAnimStyleChange={updateWordAnimStyle}
          wordAnimHold={wordAnimHold}
          onWordAnimHoldChange={updateWordAnimHold}
        />
      )}
    </div>
  );
}
