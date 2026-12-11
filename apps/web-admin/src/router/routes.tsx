import type { ReactNode } from 'react';
import {
  Activity,
  Bell,
  BookOpen,
  Bot,
  Building2,
  Cpu,
  CreditCard,
  FileCheck2,
  History,
  KeyRound,
  LayoutDashboard,
  ListChecks,
  MonitorSmartphone,
  Plug,
  ReceiptText,
  ScrollText,
  Settings,
  ShieldAlert,
  Store,
  Users,
} from 'lucide-react';
import type { PermissionCode } from '@lingshu/shared/permissions';

export interface AdminNavRouteMeta {
  readonly id: string;
  readonly label: string;
  readonly path: string;
  readonly description: string;
  readonly icon: ReactNode;
  readonly requiredPermissions: readonly PermissionCode[];
  readonly implemented?: boolean;
}

export interface AdminNavGroupMeta {
  readonly id: string;
  readonly title?: string;
  readonly items: readonly AdminNavRouteMeta[];
}

/** 管理端 1 顶部独立入口 + 4 领域轻分组（共 17 个分组入口，严格对齐 PRD §8B） */
export const ADMIN_NAV_GROUPS: readonly AdminNavGroupMeta[] = [
  {
    id: 'overview',
    items: [
      {
        id: 'overview',
        label: '系统概览',
        path: '/overview',
        description: '查看平台核心经营指标、算力毛利率、在线执行节点与合规拦截概览。',
        icon: <LayoutDashboard className="h-4 w-4" strokeWidth={1.75} />,
        requiredPermissions: ['admin.overview.read'],
        implemented: true,
      },
    ],
  },
  {
    id: 'tenants-customers',
    title: '租户与客户',
    items: [
      {
        id: 'tenants',
        label: '租户管理',
        path: '/tenants',
        description: '查看与治理入驻租户、订阅套餐与双账本余额状态。',
        icon: <Building2 className="h-4 w-4" strokeWidth={1.75} />,
        requiredPermissions: ['admin.tenants.manage'],
        implemented: true,
      },
      {
        id: 'stores-users',
        label: '门店与用户',
        path: '/stores-users',
        description: '检索跨租户门店分布、账号绑定状态与角色归属。',
        icon: <Store className="h-4 w-4" strokeWidth={1.75} />,
        requiredPermissions: ['admin.tenants.manage'],
      },
      {
        id: 'kyb',
        label: '企业认证',
        path: '/kyb',
        description: '审核企业主体实名资料、腾讯慧眼核身记录与人工复核工单。',
        icon: <FileCheck2 className="h-4 w-4" strokeWidth={1.75} />,
        requiredPermissions: ['admin.kyb.review', 'admin.overview.read'],
        implemented: true,
      },
      {
        id: 'billing',
        label: '订阅与计费',
        path: '/billing',
        description: '维护商品目录 SKU、双轨计量计价规则、毛利试算与周期守护任务。',
        icon: <CreditCard className="h-4 w-4" strokeWidth={1.75} />,
        requiredPermissions: ['admin.pricing.manage'],
        implemented: true,
      },
      {
        id: 'orders',
        label: '订单与退款',
        path: '/orders',
        description: '跨租户检索交易订单，处理履约异常、重复支付与原路退款。',
        icon: <ReceiptText className="h-4 w-4" strokeWidth={1.75} />,
        requiredPermissions: ['admin.overview.read', 'admin.tenants.manage', 'admin.orders.manage'],
        implemented: true,
      },
    ],
  },
  {
    id: 'ai-runtime',
    title: 'AI 能力与运行',
    items: [
      {
        id: 'llm-gateway',
        label: '模型网关',
        path: '/llm-gateway',
        description: '管理模型渠道、智能路由策略、原位配价与运行大盘。',
        icon: <Cpu className="h-4 w-4" strokeWidth={1.75} />,
        requiredPermissions: ['admin.model_gateway.read'],
        implemented: true,
      },
      {
        id: 'kb',
        label: '知识库',
        path: '/kb',
        description: '维护平台官方行业知识库，观测跨租户解析状态与向量索引重建。',
        icon: <BookOpen className="h-4 w-4" strokeWidth={1.75} />,
        requiredPermissions: ['admin.kb.read'],
        implemented: true,
      },
      {
        id: 'agent-templates',
        label: 'Agent 模板库',
        path: '/agent-templates',
        description: '维护官方数字员工角色模板、Prompt 版本与行业 Skill 资产。',
        icon: <Bot className="h-4 w-4" strokeWidth={1.75} />,
        requiredPermissions: ['admin.overview.read'],
      },
      {
        id: 'connectors',
        label: '插件与连接器',
        path: '/connectors',
        description: '管理平台 MCP 工具连接器、985 计费绑定、沙箱试跑与平台/行业技能。',
        icon: <Plug className="h-4 w-4" strokeWidth={1.75} />,
        requiredPermissions: ['admin.agent.read'],
        implemented: true,
      },
      {
        id: 'desktop-nodes',
        label: '桌面端与节点',
        path: '/desktop-nodes',
        description: '监控在线 Electron 桌面执行端心跳、版本灰度与任务派发健康度。',
        icon: <MonitorSmartphone className="h-4 w-4" strokeWidth={1.75} />,
        requiredPermissions: ['admin.overview.read'],
      },
      {
        id: 'jobs',
        label: '任务与队列',
        path: '/jobs',
        description: '观测异步任务队列吞吐、手动触发周期守护任务及处理死信队列。',
        icon: <ListChecks className="h-4 w-4" strokeWidth={1.75} />,
        requiredPermissions: ['admin.jobs.read'],
        implemented: true,
      },
    ],
  },
  {
    id: 'ops-risk',
    title: '运营与风控',
    items: [
      {
        id: 'observability',
        label: '监控与观测',
        path: '/observability',
        description: '追踪核心接口延迟、错误率、缓存命中率与系统资源告警。',
        icon: <Activity className="h-4 w-4" strokeWidth={1.75} />,
        requiredPermissions: ['admin.overview.read'],
      },
      {
        id: 'sessions',
        label: '会话回放',
        path: '/sessions',
        description: '按时间线回放跨 Agent SessionEvent 轨迹与合规检查记录，支持沙箱复现。',
        icon: <History className="h-4 w-4" strokeWidth={1.75} />,
        requiredPermissions: ['admin.audit.read'],
      },
      {
        id: 'compliance',
        label: '合规与风控',
        path: '/compliance',
        description: '维护平台三层违禁词库、巡检租户资质白名单与审批改写进化候选。',
        icon: <ShieldAlert className="h-4 w-4" strokeWidth={1.75} />,
        requiredPermissions: ['admin.compliance.manage'],
        implemented: true,
      },
      {
        id: 'audit-logs',
        label: '审计日志',
        path: '/audit-logs',
        description: '检索全平台管理端操作审计流水与高敏变更溯源记录。',
        icon: <ScrollText className="h-4 w-4" strokeWidth={1.75} />,
        requiredPermissions: ['admin.audit.read'],
      },
    ],
  },
  {
    id: 'system-config',
    title: '系统配置',
    items: [
      {
        id: 'system-settings',
        label: '平台配置',
        path: '/system/settings',
        description: '管理平台级功能开关、全局限流参数与服务公告配置。',
        icon: <Settings className="h-4 w-4" strokeWidth={1.75} />,
        requiredPermissions: ['admin.tenants.manage'],
      },
      {
        id: 'system-roles',
        label: '权限与角色',
        path: '/system/roles',
        description: '查看平台与商家端原子权限包定义与角色授权矩阵。',
        icon: <KeyRound className="h-4 w-4" strokeWidth={1.75} />,
        requiredPermissions: ['admin.tenants.manage'],
      },
      {
        id: 'system-members',
        label: '组织与成员',
        path: '/system/members',
        description: '维护平台运营管理员账号、安全策略与登录审计。',
        icon: <Users className="h-4 w-4" strokeWidth={1.75} />,
        requiredPermissions: ['admin.tenants.manage'],
      },
      {
        id: 'system-notifications',
        label: '通知与消息',
        path: '/system/notifications',
        description: '配置平台告警通道、站内通知模板与运维值守接收人。',
        icon: <Bell className="h-4 w-4" strokeWidth={1.75} />,
        requiredPermissions: ['admin.overview.read'],
      },
    ],
  },
];

export const ADMIN_ALL_ROUTES: readonly AdminNavRouteMeta[] = ADMIN_NAV_GROUPS.flatMap(
  (group) => group.items,
);
