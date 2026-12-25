import { Route, Routes } from 'react-router';
import { AppToaster, EmptyState } from '@lingshu/ui';
import { WecomPublicMediaPreviewPage } from './WecomPublicMediaPreviewPage';
import { WecomSidebarPage } from './WecomSidebarPage';
import { WecomSidebarReminderPage } from './WecomSidebarReminderPage';

/** 企微侧边栏 H5 与 1A 公开素材独立路由根（零 MerchantSessionProvider 依赖，物理隔离 ls_sid） */
export function SidebarPublicRoot() {
  return (
    <>
      <AppToaster />
      <Routes>
        <Route path="/wecom-sidebar" element={<WecomSidebarPage />} />
        <Route path="/wecom-sidebar/reminder" element={<WecomSidebarReminderPage />} />
        <Route path="/p/wecom-media/:signedToken" element={<WecomPublicMediaPreviewPage />} />
        <Route path="*" element={<EmptyState title="页面不存在" description="请检查访问链接是否正确。" />} />
      </Routes>
    </>
  );
}
