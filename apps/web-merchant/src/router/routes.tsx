import type { ReactNode } from 'react';
import {
  BarChart3,
  BookOpen,
  Bot,
  CheckCircle2,
  Compass,
  PenTool,
  Radio,
  Settings,
  Sparkles,
  Users,
} from 'lucide-react';
import type { PermissionCode } from '@lingshu/shared/permissions';

export type MerchantNavGroupId = 'hub' | 'growth' | 'reach' | 'agents' | 'settings';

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

/** 商家端 10 个一级场景路由注册表（SSOT，严格对齐 PRD §8A） */
export const MERCHANT_PRIMARY_ROUTES: readonly MerchantNavRouteMeta[] = [
  {
    id: 'workbench',
    group: 'hub',
    label: 'AI 经营总管家',
    path: '/workbench',
    description: '连接全域流量，驱动数字员工自主经营。',
    icon: <Sparkles className="h-4 w-4" strokeWidth={1.75} />,
    requiredPermissions: ['workspace.chat'],
    canvasMode: 'immersive',
  },
  {
    id: 'dashboard',
    group: 'hub',
    label: '经营驾驶舱',
    path: '/dashboard',
    description: '查看 AI 经营简报、核心增长指标与单点执行建议。',
    icon: <BarChart3 className="h-4 w-4" strokeWidth={1.75} />,
    requiredPermissions: ['brief.view'],
    canvasMode: 'standard',
    comingSoon: true,
    capabilities: ['AI 每日经营简报', '多渠道转化漏斗', '异常指标预警', '单点优化建议'],
  },
  {
    id: 'agents',
    group: 'agents',
    label: '数字员工',
    path: '/agents',
    description: '统一管理数字员工、技能库与外部连接器，让 AI 开箱即用。',
    icon: <Bot className="h-4 w-4" strokeWidth={1.75} />,
    requiredPermissions: ['workspace.chat'],
    canvasMode: 'standard',
  },
  {
    id: 'content',
    group: 'growth',
    label: '内容增长',
    path: '/content',
    description: '跨平台短视频脚本、图文笔记生成、广告合规检查与排期发布。',
    icon: <PenTool className="h-4 w-4" strokeWidth={1.75} />,
    requiredPermissions: ['content.generate'],
    canvasMode: 'standard',
    comingSoon: true,
    capabilities: ['爆款图文生成', '短视频脚本', '广告法合规闸门', '多端定时发布'],
  },
  {
    id: 'growth',
    group: 'growth',
    label: '全域获客',
    path: '/growth',
    description: '监控小红书、抖音、知乎与视频号全域线索捕获与转化漏斗。',
    icon: <Compass className="h-4 w-4" strokeWidth={1.75} />,
    requiredPermissions: ['lead.view'],
    canvasMode: 'standard',
    comingSoon: true,
    capabilities: ['小红书线索捕获', '抖音评论截流', '知乎高意向识别', '视频号私信转化'],
  },
  {
    id: 'reach',
    group: 'reach',
    label: '直播与外呼',
    path: '/reach',
    description: '管理 AI 直播助播脚本、合规外呼任务与独立通讯线路。',
    icon: <Radio className="h-4 w-4" strokeWidth={1.75} />,
    requiredPermissions: ['content.publish', 'lead.follow'],
    entitlementKey: 'reach',
    canvasMode: 'standard',
  },
  {
    id: 'crm',
    group: 'reach',
    label: '私域客户',
    path: '/crm',
    description: '沉淀高意向线索档案、跟进记录与企业微信私域转化任务。',
    icon: <Users className="h-4 w-4" strokeWidth={1.75} />,
    requiredPermissions: ['lead.view'],
    canvasMode: 'standard',
    comingSoon: true,
    capabilities: ['潜客意向评分', '企微自动建档', '跟进节奏提醒', '复购激活任务'],
  },
  {
    id: 'approvals',
    group: 'agents',
    label: '审批中心',
    path: '/approvals',
    description: '集中处理内容对外发布、敏感外呼与高敏经营动作的分级人工确认。',
    icon: <CheckCircle2 className="h-4 w-4" strokeWidth={1.75} />,
    requiredPermissions: ['workspace.chat'],
    canvasMode: 'standard',
    showApprovalBadge: true,
    capabilities: ['发布前原位确认', '高敏外呼审批', '合规风险标注', '一键批量通过'],
  },
  {
    id: 'knowledge',
    group: 'agents',
    label: '知识库',
    path: '/knowledge',
    description: '维护品牌资料、门店知识、标准 Q&A 与平台行业库，为数字员工提供精准检索依据。',
    icon: <BookOpen className="h-4 w-4" strokeWidth={1.75} />,
    requiredPermissions: ['kb.manage'],
    canvasMode: 'standard',
  },
  {
    id: 'settings',
    group: 'settings',
    label: '设置',
    path: '/settings',
    description: '管理门店、团队成员、企业认证、合规与词库、订阅账本与桌面执行端。',
    icon: <Settings className="h-4 w-4" strokeWidth={1.75} />,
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

/** 商家端设置二级子路由注册表（严格对齐 PRD §8A 10.1 ~ 10.5） */
export const MERCHANT_SETTINGS_ROUTES: readonly MerchantSettingsSubRouteMeta[] = [
  {
    id: 'stores',
    path: '/settings/stores',
    label: '门店管理',
    description: '新建与维护企业下属门店信息、营业状态与门店数据隔离范围。',
    permission: 'store.manage',
  },
  {
    id: 'team',
    path: '/settings/team',
    label: '团队成员',
    description: '邀请店长与运营专员、分配角色权限与所属门店范围。',
    permission: 'team.manage',
  },
  {
    id: 'kyb',
    path: '/settings/kyb',
    label: '企业认证',
    description: '完成企业主体实名认证，解锁直播、外呼与高敏任务权限。',
  },
  {
    id: 'billing',
    path: '/settings/billing',
    label: '订阅与账本',
    description: '管理订阅套餐、算力积分桶与独立通讯余额，查看明细消耗。',
    permission: 'billing.view',
  },
  {
    id: 'orders',
    path: '/settings/orders',
    label: '订单与账单',
    description: '查看企业消费订单、支付流水与退款记录，处理待支付账单。',
    permission: 'billing.view',
  },
  {
    id: 'compliance',
    path: '/settings/compliance',
    label: '合规与词库',
    description: '维护企业黑名单、持证白名单、东八区触达时段与合规改写试跑。',
    permission: 'compliance.manage',
  },
  {
    id: 'desktop',
    path: '/settings/desktop',
    label: '桌面执行端',
    description: '绑定与管理本地桌面执行端节点、指纹浏览器槽位与在线状态。',
    permission: 'desktop.bind',
  },
];

export interface MerchantNavGroupMeta {
  readonly id: MerchantNavGroupId;
  readonly title: string;
}

/** 商家端导航分组注册表（R-03 SSOT）：标题、顺序；settings 固定在侧栏底部 */
export const MERCHANT_NAV_GROUPS: readonly MerchantNavGroupMeta[] = [
  { id: 'hub', title: '经营中枢' },
  { id: 'growth', title: '获客增长' },
  { id: 'reach', title: '触达转化' },
  { id: 'agents', title: '数字员工' },
  { id: 'settings', title: '设置' },
];
