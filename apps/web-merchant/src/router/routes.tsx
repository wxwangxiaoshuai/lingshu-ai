import type { ReactNode } from 'react';
import {
  BarChart3,
  BookOpen,
  Images,
  Bot,
  CheckCircle2,
  Compass,
  MessageSquare,
  PenTool,
  Radio,
  Settings,
  Sparkles,
  Users,
} from 'lucide-react';
import type { PermissionCode } from '@lingshu/shared/permissions';

export type MerchantNavGroupId = 'workspace' | 'tools' | 'settings';

export interface MerchantNavRouteMeta {
  readonly id: string;
  /** 侧栏分组（R-03）：仅影响导航呈现，不影响路由、权限与权益 */
  readonly group: MerchantNavGroupId;
  readonly label: string;
  readonly path: string;
  readonly description: string;
  readonly icon: ReactNode;
  readonly requiredPermissions?: readonly PermissionCode[];
  readonly entitlementKey?: string;
  readonly canvasMode: 'standard' | 'immersive';
  readonly showApprovalBadge?: boolean;
  /** 即将上线页面的能力预告标签 */
  readonly capabilities?: readonly string[];
  /** 是否收敛至侧栏「即将上线」弹出菜单 */
  readonly comingSoon?: boolean;
}

export interface MerchantSettingsSubRouteMeta {
  readonly id: string;
  readonly path: string;
  readonly label: string;
  readonly description: string;
  /** 为空表示能进入设置的角色都可见，且不参与设置首页的默认跳转 */
  readonly permission?: PermissionCode;
}

/** 商家端 10 个一级场景路由注册表（严格对齐 957 merchant-shell.js） */
export const MERCHANT_PRIMARY_ROUTES: readonly MerchantNavRouteMeta[] = [
  {
    id: 'workbench',
    group: 'workspace',
    label: 'AI 经营总管家',
    path: '/workbench',
    description: '连接全域流量，驱动数字员工自主经营。',
    icon: <Sparkles className="h-[19px] w-[19px]" strokeWidth={1.75} />,
    requiredPermissions: ['workspace.chat'],
    canvasMode: 'immersive',
  },
  {
    id: 'agents',
    group: 'workspace',
    label: '数字员工',
    path: '/agents',
    description: '统一管理数字员工、技能库与外部连接器，让 AI 开箱即用。',
    icon: <Bot className="h-[19px] w-[19px]" strokeWidth={1.75} />,
    requiredPermissions: ['workspace.chat'],
    canvasMode: 'standard',
  },
  {
    id: 'assets',
    group: 'workspace',
    label: '素材库',
    path: '/assets',
    description: '管理品牌图片、短视频与音频。',
    icon: <Images className="h-[19px] w-[19px]" strokeWidth={1.75} />,
    requiredPermissions: ['workspace.chat'],
    canvasMode: 'standard',
  },
  {
    id: 'knowledge',
    group: 'workspace',
    label: '知识库',
    path: '/knowledge',
    description: '维护品牌资料、门店知识、标准 Q&A 与平台行业库，为数字员工提供精准检索依据。',
    icon: <BookOpen className="h-[19px] w-[19px]" strokeWidth={1.75} />,
    requiredPermissions: ['kb.manage'],
    canvasMode: 'standard',
  },
  {
    id: 'approvals',
    group: 'workspace',
    label: '审批中心',
    path: '/approvals',
    description: '集中处理内容对外发布、敏感外呼与高敏经营动作的分级人工确认。',
    icon: <CheckCircle2 className="h-[19px] w-[19px]" strokeWidth={1.75} />,
    requiredPermissions: ['workspace.chat'],
    canvasMode: 'standard',
    showApprovalBadge: true,
    capabilities: ['发布前原位确认', '高敏外呼审批', '合规风险标注', '一键批量通过'],
  },
  {
    id: 'reach',
    group: 'tools',
    label: '直播与外呼',
    path: '/reach',
    description: '管理 AI 直播助播脚本、合规外呼任务与独立通讯线路。',
    icon: <Radio className="h-[19px] w-[19px]" strokeWidth={1.75} />,
    requiredPermissions: ['content.publish', 'lead.follow'],
    entitlementKey: 'reach',
    canvasMode: 'standard',
  },
  {
    id: 'dashboard',
    group: 'tools',
    label: '经营驾驶舱',
    path: '/dashboard',
    description: '每日简报、转化漏斗与异常预警',
    icon: <BarChart3 className="h-[18px] w-[18px]" strokeWidth={1.75} />,
    requiredPermissions: ['brief.view'],
    canvasMode: 'standard',
    comingSoon: true,
    capabilities: ['AI 每日经营简报', '多渠道转化漏斗', '异常指标预警', '单点优化建议'],
  },
  {
    id: 'viral',
    group: 'tools',
    label: '追爆中心',
    path: '/viral',
    description: '一键追爆内容工厂、零时间轴轻量短视频成片与多平台矩阵发布闭环。',
    icon: <PenTool className="h-[18px] w-[18px]" strokeWidth={1.75} />,
    requiredPermissions: ['content.generate'],
    canvasMode: 'standard',
  },
  {
    id: 'growth',
    group: 'tools',
    label: 'AI 搜索获客',
    path: '/geo',
    description: 'AI 搜索获客与全网高意向线索转化。',
    icon: <Compass className="h-[18px] w-[18px]" strokeWidth={1.75} />,
    requiredPermissions: ['lead.view'],
    canvasMode: 'standard',
  },
  {
    id: 'crm',
    group: 'tools',
    label: '线索中心',
    path: '/crm',
    description: '统一沉淀多渠道潜客归因、跨数字员工交接与成交/流失复盘。',
    icon: <Users className="h-[18px] w-[18px]" strokeWidth={1.75} />,
    requiredPermissions: ['lead.view'],
    canvasMode: 'standard',
  },
  {
    id: 'scrm',
    group: 'tools',
    label: '私域中心',
    path: '/scrm',
    description: '企微官方活码强归因、微信客服 7×24 AI 自动承接与手机接管闭环。',
    icon: <MessageSquare className="h-[18px] w-[18px]" strokeWidth={1.75} />,
    requiredPermissions: ['lead.view'],
    canvasMode: 'standard',
  },
  {
    id: 'settings',
    group: 'settings',
    label: '设置',
    path: '/settings',
    description: '管理门店、团队成员、企业认证、合规与词库、订阅账本与桌面执行端。',
    icon: <Settings className="h-[19px] w-[19px]" strokeWidth={1.75} />,
    requiredPermissions: [
      'store.manage',
      'team.manage',
      'kyb.submit',
      'compliance.manage',
      'billing.view',
      'desktop.bind',
    ],
    canvasMode: 'standard',
  },
];

/** 商家端设置二级子路由注册表（严格对齐 957 merchant-shell.js） */
export const MERCHANT_SETTINGS_ROUTES: readonly MerchantSettingsSubRouteMeta[] = [
  {
    id: 'company',
    path: '/settings/company',
    label: '企业设置',
    description: '维护企业所属行业与细分赛道，同步品牌名片与内容增长方案',
  },
  {
    id: 'stores',
    path: '/settings/stores',
    label: '门店管理',
    description: '管理门店信息、负责人和营业状态',
    permission: 'store.manage',
  },
  {
    id: 'team',
    path: '/settings/team',
    label: '团队成员',
    description: '管理成员权限，邀请同事或处理加入申请',
    permission: 'team.manage',
  },
  {
    id: 'kyb',
    path: '/settings/kyb',
    label: '企业认证',
    description: '查看认证状态与提交记录',
  },
  {
    id: 'billing',
    path: '/settings/billing',
    label: '订阅与账本',
    description: '查看套餐权益、积分余额和使用明细',
    permission: 'billing.view',
  },
  {
    id: 'orders',
    path: '/settings/orders',
    label: '订单与账单',
    description: '查询订单、支付状态和账单',
    permission: 'billing.view',
  },
  {
    id: 'compliance',
    path: '/settings/compliance',
    label: '合规与词库',
    description: '管理企业词库与 AI 触达规范',
    permission: 'compliance.manage',
  },
  {
    id: 'desktop',
    path: '/settings/desktop',
    label: '桌面执行端',
    description: '连接门店电脑，查看在线节点与浏览器槽位',
    permission: 'desktop.bind',
  },
];

export interface MerchantNavGroupMeta {
  readonly id: MerchantNavGroupId;
  readonly title: string;
}

/** 商家端导航分组注册表（对齐 957 merchant-shell.js：工作台 / 经营工具 / 设置） */
export const MERCHANT_NAV_GROUPS: readonly MerchantNavGroupMeta[] = [
  { id: 'workspace', title: '工作台' },
  { id: 'tools', title: '经营工具' },
  { id: 'settings', title: '设置' },
];
