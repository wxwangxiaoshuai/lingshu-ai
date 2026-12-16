import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { AlertDialog } from './alert-dialog.js';
import { Modal } from './dialog.js';

function bodyOf(dialog: HTMLElement) {
  return dialog.querySelector('[data-slot="modal-body"]');
}

describe('Modal 视口', () => {
  afterEach(() => cleanup());

  it('hug 贴内容，只保留视口上限', () => {
    render(<Modal open title="改名" onOpenChange={() => {}}>字段</Modal>);
    const dialog = screen.getByRole('dialog', { name: '改名' });
    expect(dialog.className).not.toContain('h-[min(36rem');
    expect(dialog.className).toContain('max-h-[calc(100dvh_-_2rem)]');
    expect(bodyOf(dialog)?.className).toContain('overflow-y-auto');
    expect(bodyOf(dialog)?.className).toContain('modal-scroll');
  });

  it('stable 按尺寸锁高，pane 时内容区本身不滚动', () => {
    render(
      <Modal open title="订单详情" size="lg" viewport="stable" scroll="pane" onOpenChange={() => {}}>
        页签
      </Modal>,
    );
    const dialog = screen.getByRole('dialog', { name: '订单详情' });
    expect(dialog.className).toContain('h-[min(44rem,calc(100dvh_-_2rem))]');
    expect(bodyOf(dialog)?.className).toContain('overflow-hidden');
    expect(bodyOf(dialog)?.className).not.toContain('overflow-y-auto');
  });

  it('贴内容弹窗上的 pane 回退为内容区滚动', () => {
    render(
      <Modal open title="短表单" viewport="hug" scroll="pane" onOpenChange={() => {}}>
        一行
      </Modal>,
    );
    expect(bodyOf(screen.getByRole('dialog'))?.className).toContain('overflow-y-auto');
  });

  it('网关外观忽略 viewport，沿用原有固定高度', () => {
    render(
      <Modal open title="网关" appearance="gateway" viewport="stable" size="md" onOpenChange={() => {}}>
        内容
      </Modal>,
    );
    const dialog = screen.getByRole('dialog', { name: '网关' });
    expect(dialog.className).toContain('h-[min(755px,91dvh)]');
    expect(dialog.className).not.toContain('h-[min(36rem');
  });

  it('收银台锁在 44rem', () => {
    render(
      <Modal open title="订单支付" appearance="checkout" onOpenChange={() => {}}>
        支付
      </Modal>,
    );
    expect(screen.getByRole('dialog').className).toContain('h-[min(44rem,calc(100dvh_-_2rem))]');
  });
});

describe('AlertDialog 视口', () => {
  afterEach(() => cleanup());

  it('说明过长时中间区域滚动，确认和取消仍在', () => {
    render(
      <AlertDialog
        open
        title="删除门店"
        description={'删除后成员将失去该门店的经营权限。'.repeat(40)}
        confirmLabel="删除"
        onConfirm={() => {}}
      />,
    );
    const dialog = screen.getByRole('alertdialog', { name: '删除门店' });
    expect(dialog.className).toContain('max-h-[calc(100dvh_-_2rem)]');
    expect(dialog.querySelector('.modal-scroll')).toBeTruthy();
    expect(screen.getByRole('button', { name: '删除' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '取消' })).toBeTruthy();
  });
});
