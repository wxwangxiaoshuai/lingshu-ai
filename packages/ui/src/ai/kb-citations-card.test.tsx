import '@testing-library/jest-dom/vitest';
import type { A2UIV1Message, SurfaceId } from '@lingshu/shared';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { A2UISurfaceRenderer } from './a2ui-renderer.js';
import './a2ui-business-cards.js';
import type { LiquidActionHostAdapter } from './liquid-action-button.js';

function renderKbCitationsFrame(props: Record<string, unknown>, onInspectModal = vi.fn()) {
  const adapter: LiquidActionHostAdapter = {
    onInspectModal,
  };
  const frame: A2UIV1Message = {
    version: '1.0',
    updateComponents: {
      surfaceId: 'sfc_kbc_test' as SurfaceId,
      rootComponentId: 'kb_citations_root',
      components: [{ id: 'kb_citations_root', component: 'kb_citations', props }],
    },
  };
  return {
    onInspectModal,
    ...render(<A2UISurfaceRenderer frames={[frame]} adapter={adapter} />),
  };
}

describe('KbCitationsCard（929 FR-10 / AC-10 五态与隐私边界）', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('区分未检索、零命中（COPY-11）、命中未采用、检索故障四态，不暴露内部编号', () => {
    renderKbCitationsFrame({ status: 'NOT_SEARCHED', items: [] });
    expect(screen.getByText('本轮未检索企业资料')).toBeInTheDocument();
    cleanup();

    renderKbCitationsFrame({ status: 'ZERO_HIT', items: [] });
    expect(screen.getByText('未找到可引用的企业资料')).toBeInTheDocument();
    cleanup();

    renderKbCitationsFrame({ status: 'SEARCH_ERROR', items: [] });
    expect(screen.getByText('企业资料检索暂时不可用')).toBeInTheDocument();
    cleanup();

    renderKbCitationsFrame({
      status: 'HIT_UNUSED',
      items: [{ citationKey: 'cite_0', documentTitle: '门店运营手册', snippet: '参考内容' }],
    });
    expect(screen.getByText('检索到 1 份企业资料（本轮未采用）')).toBeInTheDocument();
  });

  it('确实引用态可展开查看文档标题与章节，有权限片段点击走 INSPECT_NAV，无权片段不展示原文', () => {
    const onInspectModal = vi.fn();
    renderKbCitationsFrame(
      {
        status: 'CITED',
        querySummary: '核销规则',
        items: [
          {
            citationKey: 'cite_ok',
            documentTitle: '2026 团购核销SOP',
            pageNo: 3,
            sectionPath: ['核销流程', '异常处理'],
            snippet: '顾客到店后先核验团购券码，再在收银台登记。',
          },
          {
            citationKey: 'cite_denied',
            documentTitle: '总部财务制度',
            excerptUnavailableReason: '当前角色无权查看该文档原文',
          },
        ],
      },
      onInspectModal,
    );

    const toggle = screen.getByRole('button', { name: /企业资料引用 · 2 条/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');

    expect(screen.getByText('2026 团购核销SOP')).toBeInTheDocument();
    expect(screen.getByText('第 3 页 · 核销流程 / 异常处理')).toBeInTheDocument();
    expect(screen.getByText('当前角色无权查看该文档原文')).toBeInTheDocument();

    const inspectButtons = screen.getAllByRole('button', { name: '查看片段' });
    expect(inspectButtons).toHaveLength(1);
    fireEvent.click(inspectButtons[0]!);
    expect(onInspectModal).toHaveBeenCalledWith({
      modalKind: 'kb_citation_snippet',
      refId: 'cite_ok',
    });
  });
});
