import type { AssetId, ConnectorDto, ConnectorId } from '@lingshu/shared';
import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { AgentSkillItemDto } from '../../api/agent-api';
import { WorkbenchTextContext } from '../../session/workbench-text';
import { isConnectorReady } from '../agents/connector-permissions';
import type { SelectedWorkbenchAsset } from './WorkbenchAssetPickerModal';
import type { UploadedAttachmentItem } from './WorkbenchComposer';
import {
  readWorkbenchPrefs, readWorkbenchTools, writeWorkbenchPrefs, writeWorkbenchTools,
  type WorkbenchUserPrefs,
} from './workbench-storage';

export interface ComposerDraft extends WorkbenchUserPrefs {
  readonly suggested?: { code: string; text: string } | undefined;
  readonly text: string;
  readonly skills: readonly AgentSkillItemDto[];
  readonly attachments: readonly UploadedAttachmentItem[];
  readonly selectedAssets: readonly SelectedWorkbenchAsset[];
  readonly invalidAssetIds?: readonly AssetId[];
  readonly connectorMode: 'AUTO' | 'CUSTOM';
  readonly selectedConnectorIds: readonly ConnectorId[];
  readonly pendingSkills?: readonly string[] | undefined;
  readonly pendingConnectors?: readonly string[] | undefined;
  readonly starter?: {
    readonly id: string;
    readonly original?: string;
    readonly previousId?: string | undefined;
    readonly suggested?: ComposerDraft['suggested'];
  } | undefined;
}

export const EMPTY_DRAFT: ComposerDraft = {
  text: '', skills: [], attachments: [], selectedAssets: [], thinkingMode: 'AUTO', webSearchMode: 'AUTO',
  connectorMode: 'AUTO', selectedConnectorIds: [],
};

interface DraftContext {
  readonly tenantId: string | null | undefined;
  readonly userId: string | null | undefined;
  readonly storeId: string | null;
  readonly sessionKey: string;
  readonly skills: readonly AgentSkillItemDto[];
  readonly connectors: readonly ConnectorDto[];
}

// 目录异步加载，只用本次可用的实体恢复选择。自定义范围无可用项时绝不退回全选。
function hydrateTools(prev: ComposerDraft, skills: DraftContext['skills'], connectors: DraftContext['connectors']) {
  let next = prev;
  if (prev.pendingSkills && skills.length) {
    const byCode = new Map(skills.filter(s => s.enabled).map(s => [s.skillCode, s]));
    const restored = prev.pendingSkills.flatMap(code => byCode.get(code) ?? []);
    const merged = new Map([...restored, ...prev.skills].map(s => [s.skillCode, s]));
    next = { ...next, skills: [...merged.values()], pendingSkills: undefined };
  }
  if (prev.pendingConnectors && connectors.length) {
    const ready = new Map(connectors.filter(isConnectorReady).map(c => [c.id as string, c.id]));
    const selectedConnectorIds = prev.pendingConnectors.flatMap(id => ready.get(id) ?? []);
    next = { ...next, selectedConnectorIds, pendingConnectors: undefined };
  }
  return next;
}

/** 同页切换时保留各会话的编辑状态。刷新只允许恢复工具选择和偏好。 */
export function useWorkbenchDraft({ tenantId, userId, storeId, sessionKey, skills, connectors }: DraftContext) {
  const drafts = useRef(new Map<string, ComposerDraft>());
  const routeText = useContext(WorkbenchTextContext);
  const makeScopedMemoryKey = useCallback(
    (id: string) => `${tenantId ?? ''}:${userId ?? ''}:${storeId ?? 'global'}:${id}`,
    [tenantId, userId, storeId],
  );
  const readScopedDraft = useCallback((sessionId: string): ComposerDraft => {
    const prefs = readWorkbenchPrefs(tenantId, userId);
    const key = makeScopedMemoryKey(sessionId);
    const mem = drafts.current.get(key);
    if (mem) return { ...mem, ...prefs };
    const { skillCodes, connectorIds } = readWorkbenchTools({ tenantId, userId, storeId, sessionId });
    return {
      ...EMPTY_DRAFT, ...prefs, text: routeText?.get(key) ?? '',
      connectorMode: connectorIds === null ? 'AUTO' : 'CUSTOM',
      pendingConnectors: connectorIds?.length ? connectorIds : undefined,
      pendingSkills: skillCodes.length ? skillCodes : undefined,
    };
  }, [tenantId, userId, storeId, makeScopedMemoryKey, routeText]);
  const [draft, setDraft] = useState(() => readScopedDraft(sessionKey));

  const rememberDraft = useCallback((sessionId: string, next: ComposerDraft, persist = true) => {
    const key = makeScopedMemoryKey(sessionId);
    drafts.current.set(key, next);
    if (next.text) routeText?.set(key, next.text);
    else routeText?.delete(key);
    if (!persist) return;
    writeWorkbenchTools({ tenantId, userId, storeId, sessionId }, {
      skillCodes: [...new Set([...(next.pendingSkills ?? []), ...next.skills.map(s => s.skillCode)])],
      connectorIds: next.connectorMode === 'AUTO' ? null : next.pendingConnectors ?? next.selectedConnectorIds,
    });
  }, [makeScopedMemoryKey, tenantId, userId, storeId, routeText]);

  useEffect(() => {
    if (!draft.pendingSkills && !draft.pendingConnectors) return;
    setDraft(prev => hydrateTools(prev, skills, connectors));
  }, [draft.pendingSkills, draft.pendingConnectors, skills, connectors]);

  const updateDraft = useCallback(
    (updater: (prev: ComposerDraft) => ComposerDraft, options?: { readonly persistPrefs?: boolean }) => {
      setDraft((prev) => {
        const changed = updater(prev);
        const manualSkills = changed.skills !== prev.skills;
        const manualConnectors = changed.connectorMode !== prev.connectorMode ||
          changed.selectedConnectorIds !== prev.selectedConnectorIds;
        const next = {
          ...changed,
          pendingSkills: manualSkills ? undefined : changed.pendingSkills,
          pendingConnectors: manualConnectors ? undefined : changed.pendingConnectors,
          starter: changed.text !== prev.text && changed.starter === prev.starter ? undefined : changed.starter,
        };
        rememberDraft(sessionKey, next, manualSkills || manualConnectors);
        if (options?.persistPrefs !== false &&
            (next.thinkingMode !== prev.thinkingMode || next.webSearchMode !== prev.webSearchMode)) {
          writeWorkbenchPrefs(tenantId, userId, next);
        }
        return next;
      });
    }, [sessionKey, rememberDraft, tenantId, userId],
  );
  return { draft, setDraft, updateDraft, rememberDraft, makeScopedMemoryKey, readScopedDraft };
}
