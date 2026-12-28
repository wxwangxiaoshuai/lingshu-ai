import { useState } from 'react';
import {
  Button, DesktopDeviceList, DesktopFirstConnectWalk, DesktopFleetHero, DesktopPairCode,
  DesktopAction, DesktopIcon, DesktopIdentity, DesktopMetrics, DesktopPlatformMark, DesktopRemoveMenu, DesktopRunState,
  DesktopWorkspace, Progress, Surface, Text,
} from '@lingshu/ui';
import { Specimen } from '../Section';

function WindowSpecimen() {
  const [panel, setPanel] = useState<'assets' | 'accounts'>('assets');
  const [paused, setPaused] = useState(false);
  const [notice, setNotice] = useState('仅演示界面，不会上传文件');
  return <Specimen label="桌面执行端 · 常驻窗口" className="space-y-4">
    <div className="overflow-x-auto">
      <Surface border="hairline" radius="lg" className="h-112 min-w-2xl overflow-hidden">
        <DesktopWorkspace value={panel} onChange={setPanel} accountCount={1}
          header={<>
            <DesktopIdentity tenant="晨曦咖啡" store="总店" />
            <DesktopRunState paused={paused} connected running={0} needsHuman={false}
              pending={false} onToggle={() => setPaused(!paused)} />
          </>}
          capacity={<div className="space-y-2">
            <Text size="label" className="flex items-center gap-1"><DesktopIcon name="cloud" />素材库空间</Text>
            <Progress value={35} aria-label="素材库已用空间" />
            <Text size="label" tone="muted">7 GB / 20 GB</Text>
          </div>}
          assets={<DesktopAction kind="assets" title="拖放素材到这里" hint="支持图片、视频和音频，自动去重入库"
            onPick={files => setNotice(`已选择 ${files.length} 份素材，演示模式不会上传`)} />}
          accounts={<div className="space-y-4">
            <DesktopAction kind="accounts" title="平台账号" hint="每个账号使用独立的浏览器环境"
              onAdd={() => setNotice('演示模式不会添加真实账号')} />
            <div className="flex items-center gap-3">
              <DesktopPlatformMark platform="generic" />总店官方号
              <DesktopRemoveMenu name="总店官方号" title="删除演示账号？" action="删除账号"
                description="仅演示二次确认，不影响真实账号。" onConfirm={() => setNotice('已确认演示操作')} />
            </div>
          </div>}
          queue={<Text size="label" role="status">{notice}</Text>} />
      </Surface>
    </div>
    <DesktopMetrics online={2} total={3} used={3} limit={5} />
  </Specimen>;
}

export function DesktopSpecimen() {
  return <>
    <WindowSpecimen />
    <Specimen label="桌面执行端舞台（Fleet / DeviceList / PairCode / Walk）" className="space-y-4">
      <DesktopFleetHero
        boundCount={3}
        maxQuota={4}
        onlineCount={2}
        idleSlots={5}
        actions={<Button type="button" variant="primary" size="sm">＋ 连接电脑</Button>}
      />
      <DesktopDeviceList
        devices={[
          {
            id: 'g1',
            name: '前台工作站',
            storeName: '云栖总店',
            online: true,
            lastSeen: '刚刚',
            busySlots: 2,
            totalSlots: 4,
          },
          {
            id: 'g2',
            name: '设计部电脑',
            storeName: '云栖总店',
            online: false,
            lastSeen: '昨天 18:42',
            busySlots: 0,
            totalSlots: 3,
          },
        ]}
        onInspect={() => undefined}
      />
      <DesktopPairCode code="482 619" />
      <DesktopFirstConnectWalk
        steps={[
          { where: '在目标电脑', title: '打开桌面执行端', copy: '登录后选择「连接企业」。', art: 'app' },
          { where: '网页 → 电脑', title: '获取并输入配对码', copy: '在电脑端输入配对码。', art: 'pin' },
          { where: '回到本页', title: '核对电脑名称', copy: '确认是自己的电脑。', art: 'verify' },
        ]}
      />
    </Specimen>
  </>;
}
