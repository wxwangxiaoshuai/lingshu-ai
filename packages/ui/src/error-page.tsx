import { useEffect, useId, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  Clock,
  FileQuestion,
  Lock,
  ShieldOff,
  WifiOff,
} from 'lucide-react';
import { toast } from 'sonner';
import { FeedbackArt, type FeedbackArtTone } from './feedback-art.js';
import { Button } from './index.js';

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
    title: '登录已失效',
    description: '请重新登录后继续使用工作台。',
    primaryLabel: '重新登录',
    secondaryLabel: '返回首页',
  },
  '403': {
    title: '你暂时没有访问权限',
    description: '当前角色访问该页面需要额外权限。',
    primaryLabel: '如何开通',
    secondaryLabel: '返回总管家',
  },
  '404': {
    title: '找不到这个页面',
    description: '链接可能已失效，或页面已移至其他位置。',
    primaryLabel: '返回总管家',
    secondaryLabel: '返回上一页',
  },
  '429': {
    title: '操作过于频繁',
    description: '请稍后再试，或降低请求频率后继续。',
    primaryLabel: '稍后再试',
    secondaryLabel: '查看限流说明',
  },
  '500': {
    title: '暂时无法连接服务',
    description: '登录状态已保留，请稍后重试。',
    primaryLabel: '重试',
    secondaryLabel: '去登录',
  },
  network: {
    title: '网络已断开',
    description: '当前显示上次加载的数据，恢复连接后可继续操作。',
    primaryLabel: '重新连接',
    secondaryLabel: '检查网络',
  },
};

const VARIANT_ICON: Record<ErrorPageVariant, ReactNode> = {
  '401': <Clock className="h-5 w-5" strokeWidth={1.7} aria-hidden="true" />,
  '403': <ShieldOff className="h-5 w-5" strokeWidth={1.7} aria-hidden="true" />,
  '404': <FileQuestion className="h-5 w-5" strokeWidth={1.7} aria-hidden="true" />,
  '429': <Lock className="h-5 w-5" strokeWidth={1.7} aria-hidden="true" />,
  '500': <AlertTriangle className="h-5 w-5" strokeWidth={1.7} aria-hidden="true" />,
  network: <WifiOff className="h-5 w-5" strokeWidth={1.7} aria-hidden="true" />,
};

const VARIANT_TONE: Partial<Record<ErrorPageVariant, FeedbackArtTone>> = {
  '500': 'err',
  network: 'err',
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
      className={`flex items-center justify-center px-3 py-9 ${props.fullPage ? 'min-h-screen bg-canvas' : 'min-h-[320px] flex-1'}`}
    >
      <div className="flex w-full max-w-[420px] flex-col items-center text-center">
        <FeedbackArt
          tone={VARIANT_TONE[props.variant] ?? 'default'}
          icon={VARIANT_ICON[props.variant]}
        />
        <h1 id={titleId} className="mt-3 text-section font-semibold text-content">
          {props.title ?? preset.title}
        </h1>
        <p className="mt-1.5 max-w-[360px] text-body leading-relaxed text-content-muted">
          {props.description ?? preset.description}
        </p>
        {props.detail ? (
          <p className="mt-2 text-label font-mono text-content-muted">{props.detail}</p>
        ) : null}
        {resolvedPrimaryAction || resolvedSecondaryAction ? (
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
            {resolvedPrimaryAction ? (
              <Button
                type="button"
                variant="primary"
                loading={props.primaryLoading}
                disabled={primaryDisabled}
                onClick={resolvedPrimaryAction}
              >
                {primaryText}
              </Button>
            ) : null}
            {resolvedSecondaryAction ? (
              <Button type="button" variant="secondary" onClick={resolvedSecondaryAction}>
                {props.secondaryLabel ?? preset.secondaryLabel}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
