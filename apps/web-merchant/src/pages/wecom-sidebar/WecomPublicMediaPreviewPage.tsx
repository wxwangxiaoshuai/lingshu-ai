import { useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { EmptyState, Heading, Surface, Text } from '@lingshu/ui';
import { wecomSidebarApi, type WecomPublicMediaMetaDto } from './wecom-sidebar.api';

/** 1A 匿名素材落地预览页（/p/wecom-media/:signedToken，30 天有效 HMAC 代理） */
export function WecomPublicMediaPreviewPage() {
  const { signedToken = '' } = useParams();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [meta, setMeta] = useState<WecomPublicMediaMetaDto | null>(null);

  useEffect(() => {
    if (!signedToken) {
      setError('无效的素材链接');
      setLoading(false);
      return;
    }
    void wecomSidebarApi
      .getPublicMediaMeta(signedToken)
      .then((res) => {
        setMeta(res);
        setError(null);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : '素材链接已过期或已下线');
      })
      .finally(() => setLoading(false));
  }, [signedToken]);

  return (
    <div className="mx-auto flex min-h-screen w-full max-w-lg flex-col gap-4 p-4">
      {loading ? (
        <div role="status" aria-live="polite" className="py-6">
          <Text size="label" tone="muted">
            正在加载素材内容…
          </Text>
        </div>
      ) : error || !meta ? (
        <EmptyState title="素材暂不可查看" description={error ?? '链接已失效'} />
      ) : (
        <Surface tone="plain" border="hairline" radius="lg" padding="md">
          <div className="flex flex-col gap-3">
            <Heading level={1} size="section">
              {meta.title}
            </Heading>
            {meta.mediaType === 'VIDEO' ? (
              <video
                src={meta.fileUrl}
                poster={meta.coverUrl ?? undefined}
                controls
                playsInline
                className="w-full"
              />
            ) : (
              <img
                src={meta.fileUrl}
                alt={meta.title}
                width={640}
                height={480}
                className="h-auto w-full object-contain"
              />
            )}
            <Text size="label" tone="muted">
              由 {meta.tenantName} 提供展示
            </Text>
          </div>
        </Surface>
      )}
    </div>
  );
}
