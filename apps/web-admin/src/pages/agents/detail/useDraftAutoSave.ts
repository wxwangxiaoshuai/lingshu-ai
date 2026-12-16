import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_AGENT_CONNECTOR_POLICY,
  DEFAULT_AGENT_KB_POLICY,
  type AgentBuiltinToolCode,
  type AgentConnectorPolicy,
  type AgentKbPolicy,
  type AgentPresetVersionDto,
  type AgentProfileGuide,
  type HarnessRunPolicyInput,
  type HitlLevel,
} from '@lingshu/shared';
import { adminCapabilityApi } from '../../../api/capability-api';

export interface EditableVersionFormState {
  readonly systemPrompt: string;
  readonly modelProfileKey: string;
  readonly allowedTools: readonly AgentBuiltinToolCode[];
  readonly featuredSkillCodes: readonly string[] | null;
  readonly connectorPolicy: AgentConnectorPolicy;
  readonly kbPolicy: AgentKbPolicy;
  readonly profileGuide: AgentProfileGuide | null;
  readonly delegateTargetCodes: readonly string[] | null;
  readonly handoffTargetCodes: readonly string[] | null;
  readonly boundSkillCodes: readonly string[] | null;
  readonly harnessPolicy: HarnessRunPolicyInput;
  readonly hitlActionOverrides: Readonly<Record<string, HitlLevel>>;
  readonly changeNote: string;
}

export function versionToFormState(ver: AgentPresetVersionDto): EditableVersionFormState {
  return {
    systemPrompt: ver.systemPrompt,
    modelProfileKey: ver.modelProfileKey,
    allowedTools: ver.allowedTools as readonly AgentBuiltinToolCode[],
    featuredSkillCodes: ver.featuredSkillCodes ?? null,
    connectorPolicy: ver.connectorPolicy ?? DEFAULT_AGENT_CONNECTOR_POLICY,
    kbPolicy: ver.kbPolicy ?? DEFAULT_AGENT_KB_POLICY,
    profileGuide: ver.profileGuide ?? null,
    delegateTargetCodes: ver.delegateTargetCodes ?? null,
    handoffTargetCodes: ver.handoffTargetCodes ?? null,
    boundSkillCodes: ver.boundSkillCodes ?? null,
    harnessPolicy: ver.harnessPolicy ?? {},
    hitlActionOverrides: ver.hitlActionOverrides ?? {},
    changeNote: ver.changeNote ?? '',
  };
}

export interface DraftAutoSaveController {
  readonly state: 'IDLE' | 'SAVING' | 'ERROR' | 'CONFLICT';
  readonly hasUnsavedChanges: boolean;
  readonly errorMessage: string | null;
  readonly conflictServerVersion: AgentPresetVersionDto | null;
  readonly isComposingRef: React.MutableRefObject<boolean>;
  readonly scheduleSave: (nextForm: EditableVersionFormState, mode: 'DEBOUNCED' | 'IMMEDIATE') => void;
  readonly flushPendingSave: () => Promise<boolean>;
  readonly retrySave: () => Promise<boolean>;
  readonly clearConflict: () => void;
}

/**
 * 单草稿静默自动保存状态机（TECH_DESIGN §6 / AC-09 / AC-14）：
 * - 文本 450ms 防抖且避开中文 IME 组词；开关/选项/批量规则立即保存
 * - 单飞串行队列，防旧响应覆盖新输入
 * - 无草稿时修改正式版自动调用 POST /versions 派生草稿并无缝切入
 * - 409 冲突保留本地输入，提供最新服务端版本供核对
 */
export function useDraftAutoSave(opts: {
  readonly agentCode: string;
  readonly activeVersion: AgentPresetVersionDto | null;
  readonly existingDraft: AgentPresetVersionDto | null;
  readonly canManage: boolean;
  readonly onVersionSaved: (saved: AgentPresetVersionDto, createdNewDraft: boolean) => void;
}): DraftAutoSaveController {
  const [state, setState] = useState<'IDLE' | 'SAVING' | 'ERROR' | 'CONFLICT'>('IDLE');
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [conflictServerVersion, setConflictServerVersion] = useState<AgentPresetVersionDto | null>(null);

  const isComposingRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingFormRef = useRef<EditableVersionFormState | null>(null);
  const inFlightRef = useRef<Promise<boolean> | null>(null);
  const dirtyRef = useRef(false);
  const deriveIdemKeyRef = useRef<string | null>(null);
  /** 同步追踪单飞队列内刚刚派生或保存成功的最新版本，避免 React 异步重渲染前下一次循环拿到旧版本/旧修订号 */
  const effectiveVersionRef = useRef<AgentPresetVersionDto | null>(opts.activeVersion);

  const latestOptsRef = useRef(opts);
  latestOptsRef.current = opts;

  useEffect(() => {
    effectiveVersionRef.current = opts.activeVersion;
  }, [opts.activeVersion]);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const executeSingleSave = useCallback(async (): Promise<boolean> => {
    const form = pendingFormRef.current;
    const { agentCode, existingDraft, canManage, onVersionSaved } = latestOptsRef.current;
    const activeVersion = effectiveVersionRef.current ?? latestOptsRef.current.activeVersion;
    if (!form || !activeVersion || !canManage) return true;
    if (!form.systemPrompt.trim()) {
      setState('ERROR');
      setErrorMessage('工作指令（System Prompt）不能为空');
      return false;
    }

    setState('SAVING');
    setErrorMessage(null);
    dirtyRef.current = false;

    try {
      // 场景 A：当前选中为未灰度草稿 -> 原地 PATCH 乐观锁更新
      if (activeVersion.status === 'DRAFT') {
        const saved = await adminCapabilityApi.updateDraftPresetVersion(agentCode, activeVersion.version, {
          expectedRevision: activeVersion.configRevision,
          ...form,
        });
        deriveIdemKeyRef.current = null;
        effectiveVersionRef.current = saved;
        onVersionSaved(saved, false);
        if (!dirtyRef.current) {
          setState('IDLE');
          setHasUnsavedChanges(false);
        }
        setConflictServerVersion(null);
        return true;
      }

      // 场景 B：当前选中为正式版且全平台无草稿 -> 自动派生新草稿
      if (activeVersion.status === 'PUBLISHED' && !existingDraft) {
        if (!deriveIdemKeyRef.current) {
          deriveIdemKeyRef.current = `auto_draft_${agentCode}_${activeVersion.version}_${Date.now()}`;
        }
        const created = await adminCapabilityApi.createPresetVersion(agentCode, {
          ...form,
          cloneFromVersion: activeVersion.version,
          createIdempotencyKey: deriveIdemKeyRef.current,
          changeNote: form.changeNote || `基于正式版 v${activeVersion.version} 修改`,
        });
        deriveIdemKeyRef.current = null;
        effectiveVersionRef.current = created;
        onVersionSaved(created, true);
        if (!dirtyRef.current) {
          setState('IDLE');
          setHasUnsavedChanges(false);
        }
        setConflictServerVersion(null);
        return true;
      }

      setState('IDLE');
      setHasUnsavedChanges(false);
      return true;
    } catch (err) {
      const apiErr = err as { code?: string; message?: string; meta?: { latestVersion?: AgentPresetVersionDto } };
      if (apiErr?.code === 'AGENT_PRESET_VERSION_CONFLICT' || apiErr?.code === 'AGENT_PRESET_DRAFT_EXISTS') {
        setState('CONFLICT');
        setErrorMessage(apiErr.message ?? '草稿已被其他管理员更新，请重新加载并核对差异');
        setConflictServerVersion(apiErr.meta?.latestVersion ?? null);
      } else {
        setState('ERROR');
        setErrorMessage(err instanceof Error ? err.message : '自动保存失败，请重试');
      }
      return false;
    }
  }, []);

  const drainQueue = useCallback(async (): Promise<boolean> => {
    if (inFlightRef.current) {
      const prevOk = await inFlightRef.current;
      if (!prevOk) return false;
      if (dirtyRef.current) return drainQueue();
      return true;
    }
    const run = (async () => {
      let ok = true;
      while (dirtyRef.current && ok) {
        ok = await executeSingleSave();
      }
      return ok;
    })();
    inFlightRef.current = run;
    try {
      return await run;
    } finally {
      inFlightRef.current = null;
    }
  }, [executeSingleSave]);

  const scheduleSave = useCallback(
    (nextForm: EditableVersionFormState, mode: 'DEBOUNCED' | 'IMMEDIATE') => {
      pendingFormRef.current = nextForm;
      dirtyRef.current = true;
      setHasUnsavedChanges(true);
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (mode === 'IMMEDIATE') {
        void drainQueue();
        return;
      }
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        if (isComposingRef.current) return;
        void drainQueue();
      }, 450);
    },
    [drainQueue],
  );

  const flushPendingSave = useCallback(async (): Promise<boolean> => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (!dirtyRef.current && !inFlightRef.current) {
      return state !== 'ERROR' && state !== 'CONFLICT';
    }
    return drainQueue();
  }, [drainQueue, state]);

  const retrySave = useCallback(async (): Promise<boolean> => {
    if (pendingFormRef.current) {
      dirtyRef.current = true;
    }
    return drainQueue();
  }, [drainQueue]);

  const clearConflict = useCallback(() => {
    dirtyRef.current = false;
    pendingFormRef.current = null;
    setState('IDLE');
    setHasUnsavedChanges(false);
    setErrorMessage(null);
    setConflictServerVersion(null);
  }, []);

  return {
    state,
    hasUnsavedChanges,
    errorMessage,
    conflictServerVersion,
    isComposingRef,
    scheduleSave,
    flushPendingSave,
    retrySave,
    clearConflict,
  };
}
