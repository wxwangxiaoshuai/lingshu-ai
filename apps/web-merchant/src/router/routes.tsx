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

export interface MerchantNavRouteMeta {
  readonly id: string;
  readonly label: string;
  readonly path: string;
  readonly description: string;
  readonly icon: ReactNode;
  readonly requiredPermissions?: readonly PermissionCode[];
  readonly entitlementKey?: string;
  readonly canvasMode: 'standard' | 'immersive';
  readonly showApprovalBadge?: boolean;
}

export interface MerchantSettingsSubRouteMeta {
  readonly id: string;
  readonly path: string;
  readonly label: string;
  readonly description: string;
  readonly permission: PermissionCode;
}

/** 商家端 10 个一级场景路由注册表（SSOT，严格对齐 PRD §8A） */
export const MERCHANT_PRIMARY_ROUTES: readonly MerchantNavRouteMeta[] = [
  {
    id: 'workbench',
    label: 'AI 经营总管家',
    path: '/workbench',
    description: '连接全域流量，驱动数字员工自主经营。',
    icon: <Sparkles className="h-4 w-4" strokeWidth={1.75} />,
    requiredPermissions: ['workspace.chat'],
    canvasMode: 'immersive',
  },
  {
    id: 'dashboard',
    label: '经营驾驶舱',
    path: '/dashboard',
    description: '查看 AI 经营简报、核心增长指标与单点执行建议。',
    icon: <BarChart3 className="h-4 w-4" strokeWidth={1.75} />,
    requiredPermissions: ['brief.view'],
    canvasMode: 'standard',
  },
  {
    id: 'agents',
    label: '数字员工团队',
    path: '/agents',
    description: '统一编排内容、获客、客服与复盘数字员工及协作职责。',
    icon: <Bot className="h-4 w-4" strokeWidth={1.75} />,
    requiredPermissions: ['workspace.chat'],
    canvasMode: 'standard',
  },
  {
    id: 'content',
    label: '内容增长',
    path: '/content',
    description: '跨平台短视频脚本、图文笔记生成、广告合规检查与排期发布。',
    icon: <PenTool className="h-4 w-4" strokeWidth={1.75} />,
    requiredPermissions: ['content.generate'],
    canvasMode: 'standard',
  },
  {
    id: 'growth',
    label: '全域获客',
    path: '/growth',
    description: '监控小红书、抖音、知乎与视频号全域线索捕获与转化漏斗。',
    icon: <Compass className="h-4 w-4" strokeWidth={1.75} />,
    requiredPermissions: ['lead.view'],
    canvasMode: 'standard',
  },
  {
    id: 'reach',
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
    label: '私域客户',
    path: '/crm',
    description: '沉淀高意向线索档案、跟进记录与企业微信私域转化任务。',
    icon: <Users className="h-4 w-4" strokeWidth={1.75} />,
    requiredPermissions: ['lead.view'],
    canvasMode: 'standard',
  },
  {
    id: 'approvals',
    label: '审批中心',
    path: '/approvals',
    description: '集中处理内容对外发布、敏感外呼与高敏经营动作的分级人工确认（HITL）。',
    icon: <CheckCircle2 className="h-4 w-4" strokeWidth={1.75} />,
    requiredPermissions: ['content.publish', 'lead.handoff'],
    canvasMode: 'standard',
    showApprovalBadge: true,
  },
  {
    id: 'knowledge',
    label: '知识库',
    path: '/knowledge',
    description: '维护品牌话术、商品资料、违禁词清单与门店 SOP 知识库。',
    icon: <BookOpen className="h-4 w-4" strokeWidth={1.75} />,
    requiredPermissions: ['kb.manage'],
    canvasMode: 'standard',
  },
  {
    id: 'settings',
    label: '设置',
    path: '/settings',
    description: '管理门店、团队成员、企业认证、订阅账本与桌面执行端。',
    icon: <Settings className="h-4 w-4" strokeWidth={1.75} />,
    requiredPermissions: ['store.manage', 'team.manage', 'kyb.submit', 'billing.view', 'desktop.bind'],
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
    description: '完成企业主体实名认证（KYB），解锁直播、外呼与高敏任务权限。',
    permission: 'kyb.submit',
  },
  {
    id: 'billing',
    path: '/settings/billing',
    label: '订阅与账本',
    description: '管理订阅套餐、算力积分桶与独立通讯余额，查看明细消耗。',
    permission: 'billing.view',
  },
  {
    id: 'desktop',
    path: '/settings/desktop',
    label: '桌面执行端',
    description: '绑定与管理本地桌面执行端节点、指纹浏览器槽位与在线状态。',
    permission: 'desktop.bind',
  },
];
