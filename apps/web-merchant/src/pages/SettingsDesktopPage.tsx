import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { Plus } from 'lucide-react';
import {
  Button,
  DesktopDeviceList,
  DesktopFirstConnectWalk,
  DesktopFleetHero,
  Heading,
  SegmentedControl,
  SelectInput,
  Text,
  toast,
  type DesktopDeviceRowData,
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
    storeName: '云栖总店',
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
    storeName: '云栖总店',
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

/**
 * 商家端「设置 · 桌面执行端」：1:1 复刻 957 desktop.html。
 * 设备列表与配对流为前端演示态，待设备网关接口接入后替换数据源。
 */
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
  const empty = nodes.length === 0;

  function openBind() {
    setBindStep(atCapacity ? 'full' : 'code');
  }

  function handleConfirmBind() {
    setNodes((prev) => (prev.some((n) => n.id === PENDING_BIND_NODE.id) ? prev : [...prev, PENDING_BIND_NODE]));
    setBindStep('done');
    toast.success(`${PENDING_BIND_NODE.name}已连接`);
  }

  function handleInspect(device: DesktopDeviceRowData) {
    const full = nodes.find((n) => n.id === device.id) ?? null;
    setOfflineFeedback(null);
    setInspectNode(full);
  }

  return (
    <div className="space-y-5">
      <DesktopFleetHero
        boundCount={nodes.length}
        maxQuota={MAX_DEVICE_QUOTA}
        onlineCount={onlineNodes.length}
        idleSlots={idleSlots}
        empty={empty}
        actions={
          empty ? null : (
            <Button type="button" variant="primary" size="md" onClick={openBind}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              {atCapacity ? '查看设备额度' : '连接电脑'}
            </Button>
          )
        }
      />

      {empty ? (
        <>
          <div className="flex flex-wrap items-end justify-between gap-2">
            <Heading level={2} size="section">首次连接</Heading>
            <Text size="label" tone="muted">网页与目标电脑配合完成</Text>
          </div>
          <DesktopFirstConnectWalk
            steps={[
              {
                where: '在目标电脑',
                title: '打开桌面执行端',
                copy: '登录后选择「连接企业」。',
                art: 'app',
              },
              {
                where: '网页 → 电脑',
                title: '获取并输入配对码',
                copy: '在电脑端输入下方获取的配对码。',
                art: 'pin',
                action: (
                  <Button type="button" variant="primary" size="sm" onClick={openBind}>
                    获取配对码 →
                  </Button>
                ),
              },
              {
                where: '回到本页',
                title: '核对电脑名称',
                copy: '确认是自己的电脑，再完成连接。',
                art: 'verify',
              },
            ]}
          />
        </>
      ) : (
        <>
          <div className="desktop-toolbar">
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

          <DesktopDeviceList
            devices={filteredNodes}
            onInspect={handleInspect}
            emptyAction={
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
        </>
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
