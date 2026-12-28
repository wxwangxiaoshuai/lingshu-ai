import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { ComplianceRewriteCard } from './compliance-rewrite-card.js';
import { DesktopExecutionCard } from './desktop-execution-card.js';
import { LiquidActionProvider } from './liquid-action-button.js';

afterEach(cleanup);

function review(decision?: string, readonlyMode = false) {
  render(
    <LiquidActionProvider surfaceId="sfc_check" catalogId="lingshu.business" adapter={{
      readonlyMode,
      directApiHandlers: {
        'compliance.rewrite': async () => ({
          rewritten: { title: '改写后标题' },
          fieldDecisions: decision ? { title: decision } : {},
        }),
        'compliance.check': async () => { throw new Error('复检离线'); },
      },
    }}>
      <ComplianceRewriteCard decision="BLOCK" blockCount={1} warnCount={0} affectedFields={['title']}
        fields={[{ key: 'title', label: '标题', decision: 'BLOCK', text: '原文' }]} />
    </LiquidActionProvider>,
  );
}

describe('工作台卡片的失败和恢复', () => {
  it.each(['BLOCK', 'WARN', undefined])('改写结果 %s 不得直接放行', async decision => {
    review(decision);
    fireEvent.click(screen.getByText('AI 改写此项'));
    if (decision) await screen.findByDisplayValue('改写后标题');
    else await screen.findByText(/未收到完整/);
    expect(screen.queryByText('按此版本继续执行')).toBeNull();
  });

  it('复检异常保留输入并显示重试', async () => {
    review();
    fireEvent.click(screen.getByText('重新复检'));
    await screen.findByText(/复检失败/);
    expect(screen.getByDisplayValue('原文')).toBeTruthy();
  });

  it('只读不允许改写', () => {
    review('PASS', true);
    expect(screen.queryByText('AI 一键改写全篇')).toBeNull();
    expect(screen.getByDisplayValue('原文').hasAttribute('readonly')).toBe(true);
  });

  it('失败的发布不能作为普通检索再次执行', () => {
    render(
      <LiquidActionProvider adapter={{}} surfaceId="sfc_publish" catalogId="lingshu.business">
        <DesktopExecutionCard actionCode="douyin.video" lifecycle="FAILED" taskTitle="视频发布"
          slotLabel="总部" deviceName="门店主机" />
      </LiquidActionProvider>,
    );
    expect(screen.getByText('检查电脑助手')).toBeTruthy();
    expect(screen.queryByText('重试执行')).toBeNull();
  });
});
