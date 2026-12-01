import { useEffect, useId, useState } from 'react';
import { toast } from 'sonner';
import { FeishuButton } from './index.js';
import { ErrorIllustration } from './error-illustrations.js';

export type ErrorPageVariant = '401' | '403' | '404' | '429' | '500' | 'network';

export interface ErrorPageProps {
  variant: ErrorPageVariant;
  title?: string;
  description?: string;
  /** 403 时可附加展示当前角色中文名；500 时可附加展示错误详情/traceId */
  detail?: string;
  primaryLabel?: string;
  secondaryLabel?: string;
  onPrimaryAction?: () => void;
  onSecondaryAction?: () => void;
  primaryLoading?: boolean;
  /** 429 场景可选倒计时秒数，倒计时归零前禁用主按钮 */
  retryAfterSeconds?: number;
  /** fullPage=true 时占满视口居中（如 401 或顶层 ErrorBoundary）；默认在 AppShell 主内容区居中 */
  fullPage?: boolean;
}

const DEFAULT_COPY: Record<
  ErrorPageVariant,
  { title: string; description: string; primaryLabel: string; secondaryLabel: string }
> = {
  '401': {
    title: '401 未登录',
    description: '您尚未登录或登录已过期，请先登录后再访问该页面。',
    primaryLabel: '立即登录',
    secondaryLabel: '返回首页',
  },
  '403': {
    title: '403 无访问权限',
    description: '抱歉，您没有权限访问该资源。如需访问，请联系管理员申请权限。',
    primaryLabel: '申请权限',
    secondaryLabel: '返回首页',
  },
  '404': {
    title: '404 页面未找到',
    description: '抱歉，您访问的页面不存在或已被移动。请检查链接是否正确。',
    primaryLabel: '返回首页',
    secondaryLabel: '上一步',
  },
  '429': {
    title: '429 请求过于频繁',
    description: '您的操作过于频繁，请稍后再试，或降低请求频率。',
    primaryLabel: '稍后再试',
    secondaryLabel: '查看限流策略',
  },
  '500': {
    title: '500 服务器内部错误',
    description: '服务暂时出现异常，我们已记录该问题，正在紧急处理，请稍后再试。',
    primaryLabel: '重新加载',
    secondaryLabel: '查看状态',
  },
  network: {
    title: '网络连接异常',
    description: '无法连接到服务器，请检查您的网络连接，或稍后重试。',
    primaryLabel: '重新连接',
    secondaryLabel: '检查网络',
  },
};

const DEFAULT_PRIMARY_TOAST: Partial<Record<ErrorPageVariant, string>> = {
  '403': '请联系企业主理人或平台管理员开通权限',
};

const DEFAULT_SECONDARY_TOAST: Partial<Record<ErrorPageVariant, string>> = {
  '429': '系统已触发频率保护，请降低请求频率并稍后重试',
  '500': '服务异常已记录，如持续出现请联系平台技术支持并提供发生时间',
  network: '请检查本地网络连接、代理设置或尝试刷新页面',
};

export function ErrorPage(props: ErrorPageProps) {
  const titleId = useId();
  const preset = DEFAULT_COPY[props.variant];
  const normalizedRetry = Math.max(0, Math.ceil(props.retryAfterSeconds ?? 0));
  const [countdown, setCountdown] = useState(normalizedRetry);

  useEffect(() => {
    setCountdown(normalizedRetry);
  }, [normalizedRetry]);

  useEffect(() => {
    if (countdown <= 0) return;
    const timer = globalThis.setTimeout(() => setCountdown((s) => Math.max(0, s - 1)), 1000);
    return () => globalThis.clearTimeout(timer);
  }, [countdown]);

  const defaultPrimaryMsg = DEFAULT_PRIMARY_TOAST[props.variant];
  const resolvedPrimaryAction =
    props.onPrimaryAction ?? (defaultPrimaryMsg ? () => toast.info(defaultPrimaryMsg) : undefined);

  const defaultSecondaryMsg = DEFAULT_SECONDARY_TOAST[props.variant];
  const resolvedSecondaryAction =
    props.onSecondaryAction ?? (defaultSecondaryMsg ? () => toast.info(defaultSecondaryMsg) : undefined);

  const primaryDisabled = countdown > 0;
  const basePrimaryLabel = props.primaryLabel ?? preset.primaryLabel;
  const primaryText = countdown > 0 ? `${basePrimaryLabel}（${countdown}s）` : basePrimaryLabel;

  return (
    <section
      role={props.variant === '500' || props.variant === 'network' ? 'alert' : 'status'}
      aria-labelledby={titleId}
      className={`flex items-center justify-center p-6 ${props.fullPage ? 'min-h-screen bg-surface-subtle' : 'min-h-[420px] flex-1'}`}
    >
      <div className="w-full max-w-[480px] space-y-5 rounded-2xl border border-outline bg-surface p-8 text-center">
        <div className="mx-auto flex justify-center">
          <ErrorIllustration variant={props.variant} />
        </div>
        <div className="space-y-2">
          <h1 id={titleId} className="text-heading font-semibold text-content">
            {props.title ?? preset.title}
          </h1>
          <p className="text-body text-content-muted">{props.description ?? preset.description}</p>
          {props.detail ? (
            <p className="text-label font-mono text-content-muted">{props.detail}</p>
          ) : null}
        </div>
        {(resolvedPrimaryAction || resolvedSecondaryAction) ? (
          <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
            {resolvedPrimaryAction ? (
              <FeishuButton
                type="button"
                variant="primary"
                loading={props.primaryLoading}
                disabled={primaryDisabled}
                onClick={resolvedPrimaryAction}
              >
                {primaryText}
              </FeishuButton>
            ) : null}
            {resolvedSecondaryAction ? (
              <FeishuButton type="button" variant="secondary" onClick={resolvedSecondaryAction}>
                {props.secondaryLabel ?? preset.secondaryLabel}
              </FeishuButton>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
