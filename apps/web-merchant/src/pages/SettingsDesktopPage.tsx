import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { Monitor, Plus } from 'lucide-react';
import {
  Button,
  DataTable,
  EmptyState,
  Heading,
  Icon,
  SegmentedControl,
  SelectInput,
  StatusBadge,
  Surface,
  Text,
  toast,
  type DataTableColumn,
} from '@lingshu/ui';
import { useMerchantSession } from '../session/merchant-session';
import {
  DesktopBindModal,
  DesktopInspectDrawer,
  type DesktopBindStep,
  type DesktopNodeItem,
} from './SettingsDesktopDialogs';

const MAX_DEVICE_QUOTA = 4;

const INITIAL_NODES: readonly DesktopNodeItem[] = [
  {
    id: 'node-1',
    name: '前台工作站',
    storeName: '总店',
    online: true,
    lastSeen: '刚刚',
    busySlots: 2,
    totalSlots: 4,
    slotLabels: ['内容发布 · 门店主账号', '评论跟进 · 设计师账号'],
  },
  {
    id: 'node-2',
    name: '运营笔记本',
    storeName: '滨江店',
    online: true,
    lastSeen: '1 分钟前',
    busySlots: 1,
    totalSlots: 3,
    slotLabels: ['线索监测 · 运营账号'],
  },
  {
    id: 'node-3',
    name: '设计部电脑',
    storeName: '总店',
    online: false,
    lastSeen: '昨天 18:42',
    busySlots: 0,
    totalSlots: 3,
    slotLabels: [],
  },
];

const PENDING_BIND_NODE: DesktopNodeItem = {
  id: 'node-4',
  name: '门店工作站',
  storeName: '城西店',
  online: true,
  lastSeen: '刚刚',
  busySlots: 0,
  totalSlots: 2,
  slotLabels: [],
};

type FilterTab = 'all' | 'online' | 'offline';

/** 商家端「设置 · 桌面执行端」：1:1 复刻 957 desktop.html 原型（待后续接入真实设备网关接口） */
export function SettingsDesktopPage() {
  const navigate = useNavigate();
  const { tenant } = useMerchantSession();
  const [nodes, setNodes] = useState<readonly DesktopNodeItem[]>(INITIAL_NODES);
  const [filter, setFilter] = useState<FilterTab>('all');
  const [storeFilter, setStoreFilter] = useState('ALL');
  const [bindStep, setBindStep] = useState<DesktopBindStep>('closed');
  const [inspectNode, setInspectNode] = useState<DesktopNodeItem | null>(null);
  const [offlineFeedback, setOfflineFeedback] = useState<string | null>(null);

  const onlineNodes = useMemo(() => nodes.filter((n) => n.online), [nodes]);
  const idleSlots = useMemo(
    () => onlineNodes.reduce((sum, n) => sum + (n.totalSlots - n.busySlots), 0),
    [onlineNodes],
  );
  const storeOptions = useMemo(() => {
    const names = Array.from(new Set(nodes.map((n) => n.storeName)));
    return [{ value: 'ALL', label: '全部门店' }, ...names.map((name) => ({ value: name, label: name }))];
  }, [nodes]);

  const filteredNodes = useMemo(
    () =>
      nodes.filter((n) => {
        if (filter === 'online' && !n.online) return false;
        if (filter === 'offline' && n.online) return false;
        if (storeFilter !== 'ALL' && n.storeName !== storeFilter) return false;
        return true;
      }),
    [nodes, filter, storeFilter],
  );

  const atCapacity = nodes.length >= MAX_DEVICE_QUOTA;

  const columns: DataTableColumn<DesktopNodeItem>[] = [
    {
      key: 'name',
      header: '电脑 / 门店',
      cell: (row) => (
        <div className="flex items-center gap-2.5">
          <Surface tone="selected" radius="md" className="flex size-8 shrink-0 items-center justify-center">
            <Icon tone="brand"><Monitor className="h-4 w-4" aria-hidden="true" /></Icon>
          </Surface>
          <div className="min-w-0">
            <Text as="div" weight="semibold" truncate>{row.name}</Text>
            <Text as="div" size="label" tone="muted" truncate>{row.storeName}</Text>
          </div>
        </div>
      ),
    },
    {
      key: 'status',
      header: '状态',
      cell: (row) => (
        <StatusBadge tone={row.online ? 'green' : 'gray'}>
          {row.online ? '在线' : '离线'}
        </StatusBadge>
      ),
    },
    {
      key: 'slots',
      header: '浏览器槽位',
      cell: (row) => (
        <div className="flex items-center gap-2">
          <div className="flex items-center gap-1" aria-hidden="true">
            {Array.from({ length: row.totalSlots }, (_, idx) => (
              <Surface
                key={idx}
                tone={!row.online ? 'subtle' : idx < row.busySlots ? 'selected' : 'success'}
                radius="sm"
                border="hairline"
                className="h-4 w-3"
              />
            ))}
          </div>
          <Text size="label" tone="muted" mono>
            {row.online ? `${row.busySlots} / ${row.totalSlots} 使用中` : '暂不可用'}
          </Text>
        </div>
      ),
    },
    {
      key: 'lastSeen',
      header: '最近在线',
      cell: (row) => <Text size="label" tone="muted">{row.lastSeen}</Text>,
    },
    {
      key: 'action',
      header: '操作',
      sticky: 'right',
      align: 'right',
      cell: (row) => (
        <Button
          type="button"
          variant="link"
          size="sm"
          onClick={() => {
            setOfflineFeedback(null);
            setInspectNode(row);
          }}
        >
          {row.online ? '查看槽位' : '排查离线'}
        </Button>
      ),
    },
  ];

  function handleConfirmBind() {
    setNodes((prev) => (prev.some((n) => n.id === PENDING_BIND_NODE.id) ? prev : [...prev, PENDING_BIND_NODE]));
    setBindStep('done');
    toast.success(`${PENDING_BIND_NODE.name}已连接`);
  }

  return (
    <div className="space-y-5">
      <Surface tone="plan" radius="xl" padding="lg" className="flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 flex-1 space-y-2">
          <Text as="div" size="label" tone="muted" mono>
            桌面执行端 / 已绑定 {nodes.length} 台，共 {MAX_DEVICE_QUOTA} 台
          </Text>
          <Heading level={2} size="metric">
            {nodes.length === 0
              ? '连接一台电脑，让数字员工执行本地任务'
              : `${onlineNodes.length} 台在线 · ${nodes.length - onlineNodes.length} 台离线`}
          </Heading>
          <Text as="p" size="label" tone="muted">
            {nodes.length === 0
              ? '选择工作时间能保持开机、联网的电脑。'
              : `在线设备共有 ${idleSlots} 个空闲浏览器槽位。每个槽位可运行一个独立浏览器环境。`}
          </Text>
          <div className="pt-1">
            <Button
              type="button"
              variant="primary"
              size="md"
              onClick={() => setBindStep(atCapacity ? 'full' : 'code')}
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              {atCapacity ? '查看设备额度' : '连接电脑'}
            </Button>
          </div>
        </div>
        <Surface tone="plain" radius="xl" border="hairline" padding="lg" className="hidden items-center justify-center sm:flex">
          <Icon tone="brand"><Monitor className="h-10 w-10" strokeWidth={1.6} aria-hidden="true" /></Icon>
        </Surface>
      </Surface>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          aria-label="按在线状态筛选设备"
          value={filter}
          onValueChange={(v) => setFilter(v as FilterTab)}
          options={[
            { value: 'all', label: `全部设备 ${nodes.length}` },
            { value: 'online', label: `在线 ${onlineNodes.length}` },
            { value: 'offline', label: `离线 ${nodes.length - onlineNodes.length}` },
          ]}
        />
        <div className="w-40">
          <SelectInput
            aria-label="筛选门店"
            value={storeFilter}
            onValueChange={setStoreFilter}
            options={storeOptions}
          />
        </div>
      </div>

      {filteredNodes.length === 0 ? (
        <EmptyState
          icon={<Monitor className="h-6 w-6" aria-hidden="true" />}
          title="此筛选下暂无设备"
          description="请切换状态或门店筛选条件。"
          action={
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                setFilter('all');
                setStoreFilter('ALL');
              }}
            >
              清除筛选
            </Button>
          }
        />
      ) : (
        <DataTable label="桌面执行端设备列表" columns={columns} rows={filteredNodes} getRowKey={(r) => r.id} />
      )}

      <DesktopBindModal
        step={bindStep}
        pendingNode={PENDING_BIND_NODE}
        tenantName={tenant?.name ?? '当前企业'}
        maxQuota={MAX_DEVICE_QUOTA}
        onClose={() => setBindStep('closed')}
        onGoConfirm={() => setBindStep('confirm')}
        onConfirmBind={handleConfirmBind}
        onInspectNew={() => {
          setBindStep('closed');
          setInspectNode(PENDING_BIND_NODE);
        }}
        onOpenBilling={() => {
          setBindStep('closed');
          void navigate('/settings/billing');
        }}
      />

      <DesktopInspectDrawer
        node={inspectNode}
        offlineFeedback={offlineFeedback}
        onClose={() => setInspectNode(null)}
        onRetryCheck={() => setOfflineFeedback('仍处于离线状态，请确认执行端已启动并登录当前企业。')}
      />
    </div>
  );
}
