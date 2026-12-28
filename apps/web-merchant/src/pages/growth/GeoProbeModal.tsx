import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { Button, InlineCallout, Modal, RadioGroup, Surface, Text, toast } from '@lingshu/ui';
import type { GeoKeywordItemDto, GeoProbeMode } from '@lingshu/shared';
import { geoApi } from '../../api/geo-api';

/** 重新查一次 / 批量重查弹窗（FR-04, FR-05, BR-04, COPY-09） */
export function GeoProbeModal({
  keywords,
  desktopPerm,
  desktopOnlineCount,
  onClose,
  onSubmitted,
}: {
  readonly keywords: readonly GeoKeywordItemDto[];
  readonly desktopPerm: boolean;
  readonly desktopOnlineCount: number;
  readonly onClose: () => void;
  readonly onSubmitted: () => Promise<void>;
}) {
  const go = useNavigate();
  const canDesktop = desktopPerm && desktopOnlineCount > 0;
  const [probeMode, setProbeMode] = useState<GeoProbeMode>(canDesktop ? 'DESKTOP_REAL' : 'CLOUD_LIGHT');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setProbeMode(canDesktop ? 'DESKTOP_REAL' : 'CLOUD_LIGHT');
  }, [canDesktop, keywords.length]);

  const open = keywords.length > 0;
  const previewNames = keywords.slice(0, 3).map((k) => k.keyword).join('、');
  const extraCount = keywords.length > 3 ? ` 等共 ${keywords.length} 个问题` : '';

  async function handleConfirm() {
    if (!keywords.length) return;
    setBusy(true);
    try {
      await geoApi.probe(
        keywords.map((k) => k.id),
        probeMode,
      );
      toast.success(
        keywords.length > 1
          ? `已发起 ${keywords.length} 个问题的重新查询，稍后刷新查看最新结果`
          : '已发起重新查询，稍后刷新查看最新结果',
      );
      onClose();
      await onSubmitted();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '发起查询失败，请稍后重试');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      title={keywords.length > 1 ? `一起重新查 ${keywords.length} 个问题` : '重新查一下 AI 怎么推荐我'}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      footer={
        <>
          <Button variant="secondary" disabled={busy} onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" disabled={busy || !keywords.length} onClick={() => void handleConfirm()}>
            {busy ? '正在发起…' : '开始查询'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Surface tone="subtle" radius="md" border="hairline" padding="sm">
          <Text size="label" tone="muted">
            本次查询问题
          </Text>
          <Text as="p" size="body" weight="medium" className="mt-1 break-words">
            {previewNames}
            {extraCount}
          </Text>
        </Surface>

        {!canDesktop ? (
          <InlineCallout tone="warn">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Text size="body">
                {desktopPerm
                  ? '店内电脑助手当前离线，已自动切换为云端快速抽查。'
                  : '当前账号无店内电脑操作权限，可使用云端快速抽查。'}
              </Text>
              {desktopPerm ? (
                <Button
                  variant="text"
                  size="sm"
                  onClick={() => {
                    onClose();
                    go('/settings/desktop');
                  }}
                >
                  去绑定电脑助手 →
                </Button>
              ) : null}
            </div>
          </InlineCallout>
        ) : (
          <InlineCallout tone="success">
            当前门店有 {desktopOnlineCount} 台店内电脑助手在线，推荐用免费实查（三引擎共 1 次，0 能量点）。
          </InlineCallout>
        )}

        <div className="flex flex-col gap-2">
          <Text size="label" tone="muted" weight="medium">
            选择查询方式
          </Text>
          <RadioGroup
            aria-label="选择查询方式"
            value={probeMode}
            onValueChange={(v) => setProbeMode(v as GeoProbeMode)}
            options={[
              {
                value: 'DESKTOP_REAL',
                label: '用店内电脑实查（推荐 · 免费，三引擎共 1 次，0 能量点）',
                disabled: !canDesktop,
              },
              {
                value: 'CLOUD_LIGHT',
                label: `云端快速抽查（5 能量点 / 个，本次预计 ${keywords.length * 5} 能量点）`,
              },
            ]}
          />
        </div>
      </div>
    </Modal>
  );
}
