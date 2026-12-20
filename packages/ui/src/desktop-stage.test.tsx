import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  DesktopDeviceList,
  DesktopFirstConnectWalk,
  DesktopFleetHero,
  DesktopPairCode,
} from './desktop-stage.js';

describe('DesktopFleetHero / DesktopDeviceList', () => {
  it('渲染舰队英雄区与设备槽位条，并触发查看详情', () => {
    const onInspect = vi.fn();
    render(
      <>
        <DesktopFleetHero boundCount={3} maxQuota={4} onlineCount={2} idleSlots={5} />
        <DesktopDeviceList
          devices={[
            {
              id: 'n1',
              name: '前台工作站',
              storeName: '云栖总店',
              online: true,
              lastSeen: '刚刚',
              busySlots: 2,
              totalSlots: 4,
            },
          ]}
          onInspect={onInspect}
        />
        <DesktopPairCode code="482 619" />
      </>,
    );
    expect(screen.getByText(/2 台在线/)).toBeTruthy();
    expect(screen.getByText('前台工作站')).toBeTruthy();
    expect(screen.getByLabelText('配对码 482 619')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '查看详情' }));
    expect(onInspect).toHaveBeenCalledOnce();
  });

  it('空设备列表展示清除筛选入口，首次连接三步走可点获取配对码', () => {
    const onBind = vi.fn();
    render(
      <>
        <DesktopDeviceList
          devices={[]}
          emptyAction={<button type="button" onClick={() => undefined}>清除筛选</button>}
          onInspect={() => undefined}
        />
        <DesktopFirstConnectWalk
          steps={[
            { where: '在目标电脑', title: '打开桌面执行端', copy: '登录后选择「连接企业」。', art: 'app' },
            {
              where: '网页 → 电脑',
              title: '获取并输入配对码',
              copy: '在电脑端输入下方获取的配对码。',
              art: 'pin',
              action: <button type="button" onClick={onBind}>获取配对码 →</button>,
            },
            { where: '回到本页', title: '核对电脑名称', copy: '确认是自己的电脑，再完成连接。', art: 'verify' },
          ]}
        />
      </>,
    );
    expect(screen.getByText('此筛选下暂无设备')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '获取配对码 →' }));
    expect(onBind).toHaveBeenCalledOnce();
  });
});
