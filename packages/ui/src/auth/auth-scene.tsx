import type { ReactNode } from 'react';
import { AuthLayout } from './auth-layout.js';

export interface AuthSceneProps {
  /** 兼容保留，960 已升级为数字团队机甲舞台（auth.html） */
  readonly image?: string;
  readonly title: string;
  readonly subtitle: string;
  readonly placeholders?: readonly string[];
  readonly children: ReactNode;
}

/** 商家身份入口场景容器：统一复用 960 冻结原型 auth.html 的双栏数字团队机甲舞台 */
export function AuthScene({ title, subtitle, children }: AuthSceneProps) {
  return (
    <AuthLayout variant="merchant" title={title} subtitle={subtitle}>
      {children}
    </AuthLayout>
  );
}
