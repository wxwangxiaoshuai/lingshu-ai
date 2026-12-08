import type { ReactNode } from 'react';
import { Mail, MessageCircle, MessagesSquare, Music2 } from 'lucide-react';
import { BrandMark } from '../brand-logo.js';
import { Button } from '../button.js';
import { AuthStreet } from './auth-street.js';

export interface AuthSceneProps {
  readonly image: string;
  readonly title: string;
  readonly subtitle: string;
  readonly placeholders: readonly string[];
  readonly children: ReactNode;
}

const ALTERNATIVE_ICONS = [MessagesSquare, Music2, Mail, MessageCircle] as const;

/** 插画是独立的装饰层，品牌介绍与表单按各自的内容和视口尺寸布局。 */
export function AuthScene({ image, title, subtitle, placeholders, children }: AuthSceneProps) {
  return (
    <div className="auth-scene">
      <div className="auth-scene-form-area">
        <main id="main-content" className="auth-scene-panel">
          <header className="auth-scene-heading">
            <div className="auth-scene-brand" translate="no">
              <BrandMark title="" size={96} />
              <div><strong>灵枢系统</strong><span>LingShu AI</span></div>
            </div>
            <h1>{title}</h1>
            <p>{subtitle}</p>
          </header>
          {children}
          <div role="group" aria-label="其他方式登录" className="auth-scene-alternatives">
            <p>其他方式登录</p>
            <div className="auth-scene-icons">
              {placeholders.map((label, index) => {
                const Icon = ALTERNATIVE_ICONS[index] ?? MessageCircle;
                return (
                  <Button key={label} type="button" variant="ghost" size="icon" aria-label={label} title={label} disabled>
                    <Icon aria-hidden="true" />
                  </Button>
                );
              })}
            </div>
          </div>
        </main>
      </div>
      <AuthStreet image={image} />
    </div>
  );
}
