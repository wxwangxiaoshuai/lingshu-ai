import type { ConnectorDto, ConnectorId } from '@lingshu/shared';
import { Button, Divider, Popover, StatusBadge, Switch, Text, TextInput, toast } from '@lingshu/ui';
import { Plug, Search } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { merchantCapabilityApi } from '../../api/capability-api';
import { canUserConnectConnector, isConnectorReady } from '../agents/connector-permissions';
import { startOAuthPopupSession } from '../agents/oauth-popup';

export interface ConnectorQuickPickerProps {
  readonly connectors: readonly ConnectorDto[];
  readonly canManageTeam?: boolean;
  readonly mode: 'AUTO' | 'CUSTOM';
  readonly selectedIds: readonly ConnectorId[];
  readonly onChangeSelection: (mode: 'AUTO' | 'CUSTOM', selectedIds: readonly ConnectorId[]) => void;
  readonly onRefreshConnectors: () => void;
  /** 可选外部受控开关，供 + 菜单「连接器」项共用同一面板（FR-19） */
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
}

/**
 * 工作台连接器快选面板（FR-19 升级）：
 * - 独立工具栏胶囊与 + 菜单共用；
 * - 支持搜索过滤、逐项开关、授权已过期警示、一键连接，并清晰区分默认按需 / 显式限定 / 本轮屏蔽全部 / 恢复自动；
 * - 仅有管理权限时展示管理入口。
 */
export function ConnectorQuickPicker({
  connectors,
  canManageTeam = false,
  mode,
  selectedIds,
  onChangeSelection,
  onRefreshConnectors,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
}: ConnectorQuickPickerProps) {
  const navigate = useNavigate();
  const [internalOpen, setInternalOpen] = useState(false);
  const [searchText, setSearchText] = useState('');

  const open = controlledOpen ?? internalOpen;
  const setOpen = (next: boolean) => {
    if (controlledOnOpenChange) controlledOnOpenChange(next);
    else setInternalOpen(next);
    if (!next) setSearchText('');
  };

  const list = Array.isArray(connectors) ? connectors : [];
  const keyword = searchText.trim().toLowerCase();
  const filterByKeyword = (c: ConnectorDto) =>
    !keyword || c.name.toLowerCase().includes(keyword) || (c.description ?? '').toLowerCase().includes(keyword);

  const readyConnectors = list.filter(isConnectorReady);
  const filteredReady = readyConnectors.filter(filterByKeyword);
  const expiredConnectors = list.filter(
    (c) =>
      c.installedEnabled &&
      !isConnectorReady(c) &&
      (c.credentialStatus === 'EXPIRED' || c.credentialStatus === 'REVOKED') &&
      filterByKeyword(c),
  );
  // 仅推荐当前用户确实有权连接且未被租户停用的官方连接器，杜绝无权角色看到「去连接」后触发 403
  const recommendedUnconnected = list
    .filter(
      (c) =>
        c.ownerScope === 'PLATFORM' &&
        c.installedEnabled &&
        !isConnectorReady(c) &&
        c.credentialStatus !== 'EXPIRED' &&
        c.credentialStatus !== 'REVOKED' &&
        canUserConnectConnector(c, canManageTeam) &&
        filterByKeyword(c),
    )
    .slice(0, 3);

  const activeSet =
    mode === 'AUTO'
      ? new Set(readyConnectors.map((c) => c.id))
      : new Set(selectedIds);
  const isBlockedAll = mode === 'CUSTOM' && selectedIds.length === 0;
  const enabledCount = activeSet.size;

  const triggerLabel = isBlockedAll
    ? '已屏蔽连接器'
    : mode === 'CUSTOM'
      ? `连接器 · ${enabledCount}`
      : readyConnectors.length > 0
        ? `连接器 · ${readyConnectors.length}`
        : '连接器';

  const handleToggle = (id: ConnectorId, nextEnabled: boolean) => {
    const nextIds = new Set(activeSet);
    if (nextEnabled) nextIds.add(id);
    else nextIds.delete(id);

    const allReadyIds = readyConnectors.map((c) => c.id);
    const isAllSelected =
      nextIds.size === allReadyIds.length && allReadyIds.every((cid) => nextIds.has(cid));
    if (isAllSelected) {
      onChangeSelection('AUTO', []);
    } else {
      onChangeSelection('CUSTOM', Array.from(nextIds));
    }
  };

  const handleQuickConnect = async (c: ConnectorDto) => {
    if (!canUserConnectConnector(c, canManageTeam)) return;
    if (c.authType === 'OAUTH_2_1') {
      try {
        const session = await startOAuthPopupSession({
          authorize: () => merchantCapabilityApi.authorizeOAuth(c.id),
        });
        const res = await session.completion;
        if (res.status === 'AUTHORIZED') {
          toast.success(`已完成「${c.name}」授权`);
          onRefreshConnectors();
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '发起授权失败');
      }
      return;
    }
    setOpen(false);
    void navigate(`/agents?tab=connectors&openId=${encodeURIComponent(c.id)}`);
  };

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      side="top"
      align="start"
      contentClassName="w-80"
      trigger={
        <Button
          type="button"
          variant={mode === 'CUSTOM' ? 'secondary' : 'ghost'}
          size="sm"
          aria-pressed={mode === 'CUSTOM'}
          aria-label="选择本轮可用连接器"
        >
          <Plug className="h-4 w-4" aria-hidden="true" />
          <span>{triggerLabel}</span>
        </Button>
      }
    >
      <div className="space-y-3 p-1.5">
        <div className="space-y-0.5">
          <Text as="p" size="label" weight="semibold">
            本轮可用连接器
          </Text>
          <Text as="p" size="label" tone="muted">
            {isBlockedAll
              ? '本轮已屏蔽全部外部连接器'
              : mode === 'CUSTOM'
                ? `已显式限定 ${enabledCount} 个连接器`
                : '默认由 AI 按需调用已连接系统'}
          </Text>
        </div>

        <TextInput
          aria-label="搜索连接器"
          autoComplete="off"
          spellCheck={false}
          prefixIcon={<Search className="h-3.5 w-3.5" />}
          controlSize="md"
          placeholder="搜索连接器名称…"
          value={searchText}
          onChange={(e) => setSearchText(e.target.value)}
        />

        {filteredReady.length > 0 ? (
          <div className="max-h-44 space-y-2 overflow-y-auto">
            {filteredReady.map((c) => (
              <div key={c.id} className="flex items-center justify-between gap-2">
                <Text as="span" size="label" className="min-w-0 truncate">
                  {c.name}
                </Text>
                <Switch
                  checked={activeSet.has(c.id)}
                  aria-label={`本轮启用${c.name}`}
                  onCheckedChange={(checked) => handleToggle(c.id, checked)}
                />
              </div>
            ))}
          </div>
        ) : readyConnectors.length > 0 ? (
          <Text as="p" size="label" tone="muted">
            未找到匹配的连接器。
          </Text>
        ) : (
          <Text as="p" size="label" tone="muted">
            暂未连接外部系统。
          </Text>
        )}

        {expiredConnectors.length > 0 ? (
          <>
            <Divider />
            <div className="space-y-1.5">
              <Text as="p" size="label" tone="warning">
                授权已过期
              </Text>
              {expiredConnectors.map((c) => (
                <div key={c.id} className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <Text as="span" size="label" className="min-w-0 truncate">
                      {c.name}
                    </Text>
                    <StatusBadge tone="orange">已过期</StatusBadge>
                  </div>
                  {canUserConnectConnector(c, canManageTeam) ? (
                    <Button
                      type="button"
                      variant="text"
                      size="sm"
                      onClick={() => void handleQuickConnect(c)}
                    >
                      重新授权
                    </Button>
                  ) : null}
                </div>
              ))}
            </div>
          </>
        ) : null}

        {recommendedUnconnected.length > 0 ? (
          <>
            <Divider />
            <div className="space-y-1.5">
              <Text as="p" size="label" tone="muted">
                官方推荐
              </Text>
              {recommendedUnconnected.map((c) => (
                <div key={c.id} className="flex items-center justify-between gap-2">
                  <Text as="span" size="label" tone="muted" className="min-w-0 truncate">
                    {c.name}
                  </Text>
                  <Button
                    type="button"
                    variant="text"
                    size="sm"
                    onClick={() => void handleQuickConnect(c)}
                  >
                    去连接
                  </Button>
                </div>
              ))}
            </div>
          </>
        ) : null}

        <Divider />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {readyConnectors.length > 0 && !isBlockedAll ? (
              <Button
                type="button"
                variant="text"
                size="sm"
                onClick={() => onChangeSelection('CUSTOM', [])}
              >
                本轮屏蔽全部
              </Button>
            ) : null}
            {mode === 'CUSTOM' ? (
              <Button
                type="button"
                variant="text"
                size="sm"
                onClick={() => onChangeSelection('AUTO', [])}
              >
                恢复自动
              </Button>
            ) : null}
          </div>
          {canManageTeam ? (
            <Button
              type="button"
              variant="text"
              size="sm"
              onClick={() => {
                setOpen(false);
                void navigate('/agents?tab=connectors');
              }}
            >
              管理全部连接器 →
            </Button>
          ) : null}
        </div>
      </div>
    </Popover>
  );
}
