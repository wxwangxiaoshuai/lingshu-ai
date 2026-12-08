import { Bell, Box, ChartNoAxesColumn, Pencil, Rocket, Users } from 'lucide-react';
import { BrandMark } from '../brand-logo.js';

const STREET_ACTIONS = [
  { icon: Pencil, title: '写推广文案', description: '把新品卖点写成种草笔记' },
  { icon: Users, title: '找意向顾客', description: '从留言里整理咨询线索' },
  { icon: Bell, title: '提醒客户跟进', description: '把待回访的顾客列成清单' },
] as const;

const CAPABILITIES = [
  { icon: Rocket, title: '智能内容创作', description: '高效产出，种草转化' },
  { icon: Users, title: '客户线索管理', description: '自动整理，持续跟进' },
  { icon: ChartNoAxesColumn, title: '经营数据分析', description: '洞察趋势，优化决策' },
  { icon: Box, title: '多场景 AI 助手', description: '营销、客服、运营、增长' },
] as const;

export function AuthStreet({ image }: { readonly image: string }) {
  return (
    <section className="auth-scene-street" aria-label="灵枢 AI 商家经营能力">
      <div className="auth-scene-art-frame" aria-hidden="true">
        <img className="auth-scene-art" src={image} alt="" width={1254} height={1254} fetchPriority="high" />
        <div className="auth-scene-shop-sign" translate="no">
          <BrandMark title="" variant="dark" size={48} />
          <span>灵枢 AI</span>
        </div>
      </div>
      <header className="auth-scene-intro">
        <p className="auth-scene-eyebrow">灵枢系统 · AI 经营工作台</p>
        <h2>让经营，有一位<wbr /><em>全天候总管家</em></h2>
        <p>AI 驱动的经营增长平台 · 从内容推广到客户跟进的全流程伙伴</p>
      </header>
      <ul className="auth-scene-street-actions">
        {STREET_ACTIONS.map(({ icon: Icon, title, description }) => (
          <li key={title}>
            <Icon aria-hidden="true" />
            <div><strong>{title}</strong><span>{description}</span></div>
          </li>
        ))}
      </ul>
      <ul className="auth-scene-capabilities">
        {CAPABILITIES.map(({ icon: Icon, title, description }) => (
          <li key={title}>
            <Icon aria-hidden="true" />
            <div><strong>{title}</strong><span>{description}</span></div>
          </li>
        ))}
      </ul>
    </section>
  );
}
