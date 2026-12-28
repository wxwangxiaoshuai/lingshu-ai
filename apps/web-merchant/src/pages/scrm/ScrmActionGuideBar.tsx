import { Link } from 'react-router';
import { Button, InlineCallout, Text, buttonVariants } from '@lingshu/ui';
import type { ScrmConnectionSummaryDto, ScrmOverviewDto } from './scrm.api';

export interface ScrmActionGuideBarProps {
  readonly overview: ScrmOverviewDto | null;
  readonly connection: ScrmConnectionSummaryDto | null;
  readonly onFixConnection: () => void;
  readonly onGoPendingHuman: () => void;
  readonly onGoSidebarConfig: () => void;
  readonly onCreateFirstCode: () => void;
}

/** 私域中心唯一动态行动指引条：按优先级仅展示 1 条最紧迫任务与一键直达操作 */
export function ScrmActionGuideBar({
  overview,
  connection,
  onFixConnection,
  onGoPendingHuman,
  onGoSidebarConfig,
  onCreateFirstCode,
}: ScrmActionGuideBarProps) {
  if (!overview) return null;

  if (overview.connectionStatus === 'ERROR') {
    return (
      <InlineCallout tone="warn">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Text size="body">微信客服权限已失效，AI 自动接待已暂停，请在企微后台恢复权限后重新检测。</Text>
          <Button variant="primary" size="sm" onClick={onFixConnection}>
            立即检测修复
          </Button>
        </div>
      </InlineCallout>
    );
  }

  if (overview.overdraftUsedPoints > 0) {
    return (
      <InlineCallout tone="warn">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Text size="body">
            算力余额不足，已启用私域应急透支（已用{' '}
            <Text mono>{overview.overdraftUsedPoints}</Text>/
            {overview.emergencyOverdraftLimitPoints || 50} 点），建议及时充值避免接待中断。
          </Text>
          <Link to="/settings/billing" className={buttonVariants({ variant: 'primary', size: 'sm' })}>
            立即充值
          </Link>
        </div>
      </InlineCallout>
    );
  }

  if (overview.pendingHumanCount > 0) {
    return (
      <InlineCallout tone="warn">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Text size="body">
            当前有 <Text mono weight="semibold">{overview.pendingHumanCount}</Text> 位客户请求人工接管，AI 已静音等待顾问回复。
          </Text>
          <Button variant="primary" size="sm" onClick={onGoPendingHuman}>
            立即查看待人工
          </Button>
        </div>
      </InlineCallout>
    );
  }

  if (overview.enabledChannelCodeCount === 0) {
    return (
      <InlineCallout tone="info">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Text size="body">企微已连接成功！下一步创建首个获客活码或客服入口，客户扫码即可自动归因入池。</Text>
          <Button variant="primary" size="sm" onClick={onCreateFirstCode}>
            新建首个活码
          </Button>
        </div>
      </InlineCallout>
    );
  }

  if (connection && !connection.sidebarDomainVerifiedAt) {
    return (
      <InlineCallout tone="info">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Text size="body">企微聊天侧边栏尚未完成域名验证，配通后顾问在企微聊天窗即可 3 秒看简报、一键发实拍图。</Text>
          <Button variant="secondary" size="sm" onClick={onGoSidebarConfig}>
            前往 3 步配通侧边栏
          </Button>
        </div>
      </InlineCallout>
    );
  }

  return null;
}
