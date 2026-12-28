import { hasPermission } from '@lingshu/shared/permissions';
import type { WorkbenchOnboardingStepItem } from '@lingshu/ui';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { merchantFetch } from '../../api-client';
import { geoApi } from '../../api/geo-api';
import { useMerchantSession } from '../../session/merchant-session';
import type { useWorkbenchController } from './useWorkbenchController';
import { getPromoCheckPrompt } from './workbench-rules';

function useGuideFlag(key: string) {
  const read = () => {
    try {
      return window.localStorage.getItem(key) === '1';
    } catch {
      return false;
    }
  };
  const [value, setValue] = useState(read);
  useEffect(() => { setValue(read()); }, [key]);
  const change = (next: boolean) => {
    setValue(next);
    try {
      if (next) window.localStorage.setItem(key, '1');
      else window.localStorage.removeItem(key);
    } catch {
      // 存储不可用时仅在当前页面生效。
      return;
    }
  };
  return [value, change] as const;
}

function useShopContext() {
  const { currentStoreId, user, tenant } = useMerchantSession();
  const canSeeDesktop = user && hasPermission(user.role, 'desktop.operate');
  const [profile, setProfile] = useState<Partial<Record<string, string>>>();
  const [desktopReady, setDesktopReady] = useState(false);
  useEffect(() => {
    let current = true;
    setProfile(undefined);
    setDesktopReady(false);
    const qs = currentStoreId ? `?storeId=${encodeURIComponent(currentStoreId)}` : '';
    void merchantFetch<{ readonly effectiveProfile?: Partial<Record<string, string>> }>(
      `/api/v1/merchant/agent/business-profile${qs}`, { skipAuthRedirect: true },
    ).then(data => {
      if (current) setProfile(data?.effectiveProfile ?? {});
    }).catch(() => {
      // 未读到画像时继续展示通用行业示例。
      if (current) setProfile(undefined);
    });
    if (canSeeDesktop) {
      void geoApi.getDesktopOnlineStatus(currentStoreId ?? undefined).then(status => {
        if (current) setDesktopReady(status.hasOnlineDevice);
      });
    }
    return () => { current = false; };
  }, [currentStoreId, canSeeDesktop, tenant?.id, user?.id]);
  return { profile, desktopReady };
}

const profilePrompt = '帮我梳理门店的经营画像，包括行业、主打产品、客单价和目标客群。请一步步问我。';

export function useWorkbenchGuide(ctrl: ReturnType<typeof useWorkbenchController>, focus: () => void) {
  const { currentStoreId, user, tenant } = useMerchantSession();
  const scope = `${tenant?.id ?? 'default'}_${user?.id ?? 'anon'}`;
  const [dismissed, dismiss] = useGuideFlag(`ls_wb_onboarding_dismissed_${scope}`);
  const [checked, setChecked] = useGuideFlag(`ls_wb_copy_checked_${scope}_${currentStoreId ?? 'global'}`);
  const { profile, desktopReady } = useShopContext();
  const hasProfile = profile && Object.values(profile).some(v => typeof v === 'string' && v.trim());
  const eligible = hasProfile === false || !ctrl.sessions.length;
  const navigate = useNavigate();
  const industry = profile?.industry ?? null;
  const pick = (text: string, id: string) => {
    // 连续试选只替换文字，撤回始终回到试选前的手写原稿，保留工具和附件。
    ctrl.updateDraft(prev => {
      const last = prev.starter;
      const original = last?.original ?? prev.text;
      const previousId = last?.original === undefined ? last?.id : last.previousId;
      const suggested = last?.original === undefined ? prev.suggested : last.suggested;
      const starter = original === text ? { id } : { id, original, previousId, suggested };
      return { ...prev, text, suggested: undefined, starter };
    });
    focus();
  };
  const steps: WorkbenchOnboardingStepItem[] = [
    { id: 'profile', title: '介绍我的店', subtitle: '梳理行业、主打产品、客单价和目标客群',
      done: Boolean(hasProfile), onClick: () => pick(profilePrompt, 'profile') },
    { id: 'audit_compliance', title: '检查宣传语', subtitle: '填入示例文案，检查用词风险',
      done: checked, onClick: () => pick(getPromoCheckPrompt(industry), 'audit_compliance') },
    { id: 'desktop', title: '连接电脑助手', subtitle: desktopReady ? '电脑助手已在线' : '查看电脑助手连接方式',
      done: desktopReady, onClick: () => void navigate('/settings/desktop') },
  ];
  const restore = () => {
    ctrl.updateDraft(prev => prev.starter?.original ? {
      ...prev, text: prev.starter.original, suggested: prev.starter.suggested,
      starter: prev.starter.previousId ? { id: prev.starter.previousId } : undefined,
    } : prev);
    focus();
  };
  return {
    industry, desktopReady, pick,
    restore: ctrl.draft.starter?.original ? restore : undefined,
    onboarding: eligible && !dismissed ? { steps, activeId: ctrl.draft.starter?.id, onDismiss: () => dismiss(true) } : null,
    onRestoreGuide: eligible && dismissed ? () => dismiss(false) : undefined,
    onSent: () => { if (ctrl.draft.starter?.id === 'audit_compliance') setChecked(true); },
  };
}
