/**
 * features/feedback/components/FeedbackSegmentOverlays.tsx —— 反馈页三个弹层（plan 202 从 FeedbackSegment 抽出）
 *
 * 详情/认领抽屉（`IssueDrawer`）、托管排期弹窗（`ManageScheduleModal`）、新建反馈弹窗（`NewIssueModal`）。
 * 两个版式（工作台 / 发现双栏）共用，能力与锚点不变。
 *
 * @module features/feedback/components/FeedbackSegmentOverlays
 */
import React from 'react';

import type { FeedbackIssue, WorkbenchScope } from '../types';
import type { ManageRequest } from '../manageClient';
import { IssueDrawer } from './IssueDrawer';
import { ManageScheduleModal } from './ManageScheduleModal';
import { NewIssueModal } from './NewIssueModal';

export interface FeedbackSegmentOverlaysProps {
  drawerOpen: boolean;
  onCloseDrawer: () => void;
  drawerIssue: FeedbackIssue | null;
  drawerMode: 'detail' | 'claim';
  claimPending: boolean;
  claimError: string | null;
  onBackToDetail: () => void;
  onConfirmClaim: () => void;
  onDrawerHandle: () => void;
  manageTarget: FeedbackIssue | null;
  orgId: string | null;
  instanceId: string | null;
  instanceWarning: string | null;
  onCancelManage: () => void;
  onConfirmManage: (request: ManageRequest) => Promise<void>;
  newIssueOpen: boolean;
  scope: WorkbenchScope;
  onCloseNewIssue: () => void;
  onCreatedNewIssue: (publicNo: string) => void;
}

export function FeedbackSegmentOverlays({
  drawerOpen,
  onCloseDrawer,
  drawerIssue,
  drawerMode,
  claimPending,
  claimError,
  onBackToDetail,
  onConfirmClaim,
  onDrawerHandle,
  manageTarget,
  orgId,
  instanceId,
  instanceWarning,
  onCancelManage,
  onConfirmManage,
  newIssueOpen,
  scope,
  onCloseNewIssue,
  onCreatedNewIssue,
}: FeedbackSegmentOverlaysProps) {
  return (
    <>
      <IssueDrawer
        open={drawerOpen}
        onClose={onCloseDrawer}
        issue={drawerIssue}
        mode={drawerMode}
        claimPending={claimPending}
        claimError={claimError}
        onBackToDetail={onBackToDetail}
        onConfirmClaim={onConfirmClaim}
        onHandle={onDrawerHandle}
      />

      <ManageScheduleModal
        open={Boolean(manageTarget)}
        publicNo={manageTarget?.publicNo ?? ''}
        title={manageTarget?.title ?? ''}
        orgId={orgId}
        instanceId={instanceId}
        instanceWarning={instanceWarning}
        onCancel={onCancelManage}
        onConfirm={onConfirmManage}
      />

      <NewIssueModal
        open={newIssueOpen}
        defaultVisibility={scope === 'mine' ? 'private' : 'public'}
        onClose={onCloseNewIssue}
        onCreated={onCreatedNewIssue}
      />
    </>
  );
}

export default FeedbackSegmentOverlays;
