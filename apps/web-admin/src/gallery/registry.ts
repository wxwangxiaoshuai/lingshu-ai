/**
 * 画廊登记表（门禁 U5）：`packages/ui` 每个新增导出的组件，必须出现在 `covers`（已在画廊展示）
 * 或 `exempt`（豁免并写明理由）中。画廊 `GalleryPage` 的各分区逐项展示这些组件。
 */
export const covers: readonly string[] = [
  'Button','Textarea','BrandMark','BrandLogo','Modal','Drawer','FormField','TextInput','TooltipProvider','Tooltip','Popover',
  'AppToaster','TopBanner','InlineCallout','DismissibleNoticeBar','StatusBadge','Card','MetricCapsule','SelectInput',
  'DropdownMenu','DropdownMenuTrigger','DropdownMenuContent','DropdownMenuItem','DropdownMenuSeparator','Notification',
  'PhoneInput','SmsCodeInput','PasswordInput','LightTable','A2UISurface','StepRail','PageContainer','PageSkeleton',
  'EmptyState','ComingSoonState',
  'ButtonGroup',
  'Tag',
  'StatCard',
  'Checkbox',
  'RadioGroup',
  'Switch',
  'SegmentedControl',
  'Avatar',
  'Progress',
  'Skeleton',
  'AppIcon',
  'Breadcrumb',
  'DataTable',
  'Pagination',
  'Combobox',
  'CommandPalette',
  'AlertDialog',
  'Tabs',
  'Topbar',
  'Text',
  'Heading',
  'Surface',
  'Divider',
  'Icon',
  'AboutDialog',
  'AuthHero',
];

export const exempt: Readonly<Record<string, string>> = {
  'UnderlineTabs': '与 Tabs 为同一实现的别名，已在 Tabs 样张中展示',
  'AuthRedirectingView': '整页跳转占位，依赖会话路由上下文，由商家端 / 管理端路由测试覆盖',
  'AppShell': '整屏壳层，无法内嵌；由 shell.test.tsx 与两端 App.test.tsx 覆盖，画廊以三屏样张展示其内容区',
  'AuthLayout': '整屏认证布局，无法内嵌；其主视觉 AuthHero 已在画廊展示，页面由两端认证页测试覆盖',
  'ErrorPage': '整屏错误页，无法内嵌；由 error-page 相关测试与两端 404/403 路由测试覆盖',
  'AppErrorBoundary': '行为型边界组件，无自身视觉；由 error-boundary 测试覆盖',
};
