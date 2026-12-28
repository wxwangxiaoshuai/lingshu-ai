import { useState } from 'react';
import type { GeoSyndicateItemDto } from '@lingshu/shared';
import { hasPermission } from '@lingshu/shared/permissions';
import { Button, Modal } from '@lingshu/ui';
import { useMerchantReadOnly, useMerchantSession } from '../../session/merchant-session';
import { GeoVariantReviewPane } from '../growth/GeoVariantReviewPane';

/** 工作台文章精修弹窗：薄包装复用统一 GeoVariantReviewPane，彻底消除双端漂移（FR-08, FR-10） */
export function GeoVariantEditor({
  item,
  onSaved,
  onClose,
}: {
  item: GeoSyndicateItemDto;
  onSaved: (row: GeoSyndicateItemDto) => void;
  onClose: () => void;
}) {
  const { user, currentStoreId } = useMerchantSession();
  const readOnly = useMerchantReadOnly();
  const canEdit = !readOnly && Boolean(user && hasPermission(user.role, 'content.generate'));
  const [current, setCurrent] = useState(item);

  return (
    <Modal
      open
      title="查看并修改文章"
      size="lg"
      viewport="stable"
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      footer={<Button variant="secondary" onClick={onClose}>关闭</Button>}
    >
      <GeoVariantReviewPane
        item={current}
        storeId={currentStoreId}
        edit={canEdit}
        publish={false}
        showPublishControls={false}
        onItemUpdated={(next) => {
          setCurrent(next);
          onSaved(next);
        }}
      />
    </Modal>
  );
}
