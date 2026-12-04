import { useEffect, useState } from 'react';
import { ExternalLink, RefreshCw } from 'lucide-react';
import { Button, Surface, Text } from '@lingshu/ui';

/** 营业执照原件直显预览卡：默认直接渲染原图，仅加载失败（链接过期）时提示刷新。 */
export function KybLicensePreview(props: {
  url?: string;
  title?: string;
  onRefresh?: () => void;
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [props.url]);

  if (!props.url) return null;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <Text size="label" weight="medium" tone="muted">{props.title ?? '营业执照原件'}</Text>
        <div className="flex items-center gap-1">
          {failed && props.onRefresh ? (
            <Button type="button" variant="text" size="sm" onClick={props.onRefresh}>
              <RefreshCw className="size-3.5" aria-hidden="true" />
              刷新预览
            </Button>
          ) : null}
          <Button
            type="button"
            variant="text"
            size="sm"
            onClick={() => window.open(props.url, '_blank', 'noopener,noreferrer')}
          >
            查看原件
            <ExternalLink className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      </div>
      <Surface tone="subtle" radius="md" border="hairline" padding="sm">
        {failed ? (
          <div className="flex flex-col items-center justify-center gap-2 py-6 text-center">
            <Text size="label" tone="muted">预览链接已失效，请点击刷新重新加载</Text>
            {props.onRefresh ? (
              <Button type="button" variant="secondary" size="sm" onClick={props.onRefresh}>
                <RefreshCw className="size-3.5" aria-hidden="true" />
                刷新预览
              </Button>
            ) : null}
          </div>
        ) : (
          <img
            src={props.url}
            alt={props.title ?? '营业执照原件'}
            width={520}
            height={220}
            className="max-h-[220px] w-full object-contain"
            onError={() => setFailed(true)}
          />
        )}
      </Surface>
    </div>
  );
}
