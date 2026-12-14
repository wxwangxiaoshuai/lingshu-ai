import { render, screen } from '@testing-library/react';
import { ShieldCheck } from 'lucide-react';
import { describe, expect, it } from 'vitest';
import { DirectoryBlank, DirectoryCount, DirectoryIdentity, DirectorySheet, DirectoryRow, DirectoryCell, SettingsPageTitle, StatusMark } from './org-directory.js';
import { FaceStage, RecordLines, VerifyHero, VerifyRail, VerifyTip } from './verify-stage.js';

describe('企业设置目录与认证舞台', () => {
  it('标题说明同一行，目录行保留名称、状态与操作', () => {
    render(
      <div>
        <SettingsPageTitle title="门店管理" description="管理门店信息、负责人和营业状态" />
        <DirectoryCount label="营业中门店" value={3} unit="家" />
        <DirectorySheet label="门店管理列表" variant="stores" columns={['门店名称 / 地址', '营业状态', '关联成员', '操作']}>
          <DirectoryRow>
            <DirectoryCell>
              <DirectoryIdentity mark="店" title="云栖装饰" meta="杭州 · 西湖区" badge="总店" />
            </DirectoryCell>
            <DirectoryCell><StatusMark tone="live">营业中</StatusMark></DirectoryCell>
            <DirectoryCell>5 人</DirectoryCell>
            <DirectoryCell ops>编辑</DirectoryCell>
          </DirectoryRow>
        </DirectorySheet>
        <DirectoryBlank title="暂无门店" />
      </div>,
    );

    const title = screen.getByRole('heading', { level: 1 });
    expect(title.textContent).toContain('门店管理');
    expect(title.querySelector('small')?.textContent).toContain('管理门店信息、负责人和营业状态');
    expect(screen.getByRole('table', { name: '门店管理列表' })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: '门店名称 / 地址' })).toBeTruthy();
    expect(screen.getByText('营业中')).toBeTruthy();
    expect(screen.getByText('暂无门店')).toBeTruthy();
  });

  it('认证步骤标出当前步，驳回说明在横幅之前可被读到', () => {
    render(
      <div>
        <VerifyTip tone="warn">营业执照右下角被遮挡</VerifyTip>
        <VerifyHero icon={<ShieldCheck />} title="企业认证已生效" description="直播助播、AI 外呼等能力可按套餐开通。" />
        <VerifyRail
          label="企业认证进度"
          steps={[
            { id: 'info', label: '企业与法人信息', status: 'done' },
            { id: 'face', label: '法人刷脸', status: 'active' },
            { id: 'result', label: '核验结果', status: 'pending' },
          ]}
        />
        <RecordLines items={[{ label: '企业名称', value: '杭州云栖装饰有限公司' }]} />
        <FaceStage title="请法定代表人本人扫码核身" qr={<span>二维码</span>} caption="完成后自动继续" />
      </div>,
    );

    expect(screen.getByRole('status').textContent).toContain('营业执照右下角被遮挡');
    expect(screen.getByRole('list', { name: '企业认证进度' })).toBeTruthy();
    const current = screen.getByText('法人刷脸').closest('li');
    expect(current?.getAttribute('aria-current')).toBe('step');
    expect(screen.getByRole('heading', { name: '请法定代表人本人扫码核身' })).toBeTruthy();
  });
});