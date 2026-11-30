import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { Toaster, toast } from 'sonner';

export { toast };

/** 飞书极简零紫色按钮：单视觉区块内最多 1 个 primary 按钮 */
export function FeishuButton(
  props: ButtonHTMLAttributes<HTMLButtonElement> & {
    variant?: 'primary' | 'secondary' | 'danger';
    size?: 'sm' | 'md';
  },
) {
  const { variant = 'secondary', size = 'md', className = '', ...rest } = props;
  const heightCls = size === 'sm' ? 'h-7 px-3 text-xs' : 'h-8 px-4 text-xs';
  const variantCls =
    variant === 'primary'
      ? 'bg-[#3370FF] text-white hover:bg-[#1456F0]'
      : variant === 'danger'
        ? 'bg-[#F54A45] text-white hover:opacity-90'
        : 'bg-[#F5F6F7] text-[#1F2329] hover:bg-[#EFF0F1]';

  return (
    <button
      {...rest}
      className={`inline-flex items-center justify-center rounded-lg font-medium transition-colors disabled:opacity-50 ${heightCls} ${variantCls} ${className}`}
    />
  );
}

/** 飞书风语义状态胶囊 */
export function StatusBadge(props: {
  tone?: 'blue' | 'green' | 'orange' | 'red' | 'gray';
  children: ReactNode;
}) {
  const toneCls = {
    blue: 'bg-[#EBF2FF] text-[#3370FF]',
    green: 'bg-[#E8FFEA] text-[#00B42A]',
    orange: 'bg-[#FFF7E8] text-[#FF8800]',
    red: 'bg-[#FFECE8] text-[#F54A45]',
    gray: 'bg-[#F5F6F7] text-[#646A73]',
  }[props.tone ?? 'gray'];

  return <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${toneCls}`}>{props.children}</span>;
}

/** 轻盈指标胶囊（KPI 数字强制等宽字体 font-mono） */
export function MetricCapsule(props: {
  label: string;
  value: string;
  subText?: string;
  highlight?: boolean;
}) {
  return (
    <div className={`rounded-2xl p-4 space-y-1 ${props.highlight ? 'bg-[#EBF2FF]' : 'bg-[#F5F6F7]'}`}>
      <div className={`text-xs ${props.highlight ? 'text-[#3370FF]' : 'text-[#646A73]'}`}>{props.label}</div>
      <div className={`text-2xl font-semibold font-mono ${props.highlight ? 'text-[#3370FF]' : 'text-[#1F2329]'}`}>{props.value}</div>
      {props.subText ? <div className="text-xs text-[#646A73]">{props.subText}</div> : null}
    </div>
  );
}

/** 飞书 1px 极轻描边卡片容器 */
export function LarkCard(props: { children: ReactNode; className?: string }) {
  return <div className={`rounded-2xl border border-[#E5E6EB] bg-white p-5 ${props.className ?? ''}`}>{props.children}</div>;
}

/** L3 系统级顶部单行告警横幅 */
export function TopBanner(props: { tone: 'warn' | 'error'; message: string; action?: ReactNode }) {
  const cls = props.tone === 'error' ? 'bg-[#FFECE8] text-[#F54A45]' : 'bg-[#FFF7E8] text-[#FF8800]';
  return (
    <div className={`flex h-10 items-center justify-between px-6 text-xs font-medium ${cls}`}>
      <span>{props.message}</span>
      {props.action}
    </div>
  );
}

/** L1 顶部居中轻 Toast 宿主（锚定飞书规范，不遮挡底部输入区） */
export function AppToaster() {
  return <Toaster position="top-center" duration={2500} visibleToasts={3} />;
}
