import type { ReactElement } from 'react';
import { BrandMark } from './brand-logo.js';
import { Modal } from './dialog.js';
import { Text } from './primitives.js';

export interface AboutDialogProps {
  readonly trigger?: ReactElement;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  /** 产品版本号，由各端从自身 package.json / 构建注入 */
  readonly version: string;
  /** 字体许可文本的访问路径前缀（默认 /fonts） */
  readonly fontsBasePath?: string;
}

/**
 * 「关于灵枢」弹层：版本与第三方字体声明。
 * HarmonyOS Sans 许可要求在产品内显著声明，因此入口放在头像菜单，双端共用。
 */
export function AboutDialog(props: AboutDialogProps) {
  const base = props.fontsBasePath ?? '/fonts';
  return (
    <Modal trigger={props.trigger} open={props.open} onOpenChange={props.onOpenChange} title="关于灵枢 AI">
      <div className="space-y-5">
        <div className="flex items-center gap-3">
          <BrandMark size={40} title="" />
          <div>
            <Text as="div" weight="semibold">灵枢 AI</Text>
            <Text as="div" size="label" tone="muted" mono>版本 {props.version}</Text>
          </div>
        </div>
        <section aria-label="第三方字体声明" className="space-y-2">
          <Text as="h3" size="label" tone="subtle" weight="medium">第三方字体声明</Text>
          <Text as="p" tone="muted">
            本产品中文界面使用 HarmonyOS Sans SC 字体，版权归华为终端有限公司所有，依据《HarmonyOS Sans 字体许可协议》使用；
            拉丁字母与数字使用 Inter 字体（SIL Open Font License 1.1）。
          </Text>
          <ul className="space-y-1">
            <li>
              <a className="text-body text-brand hover:underline" href={`${base}/harmonyos-sans-sc/LICENSE.txt`} target="_blank" rel="noreferrer">
                HarmonyOS Sans 许可文本
              </a>
            </li>
            <li>
              <a className="text-body text-brand hover:underline" href={`${base}/inter/LICENSE.txt`} target="_blank" rel="noreferrer">
                Inter 许可文本
              </a>
            </li>
          </ul>
        </section>
      </div>
    </Modal>
  );
}
