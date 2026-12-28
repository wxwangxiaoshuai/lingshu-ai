import { useEffect, useState } from 'react';
import { Button, Text, toast } from '@lingshu/ui';
import { geoApi } from '../../api/geo-api';

export function GeoPublicationCode({ id, finish }: { id: string; finish: () => void }) {
  const [code, set] = useState<{ downloadUrl: string; expiresAtIso: string } | null>(null);
  const [locked, lock] = useState(false);
  useEffect(() => {
    let current = true;
    const load = async () => {
      try {
        const result = await geoApi.publicationCode(id);
        if (current) set(result.data);
      } catch {
        if (current) set(null);
      }
    };
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [id]);
  return (
    <div className="flex flex-col gap-3">
      {code && Date.parse(code.expiresAtIso) > Date.now() ? (
        <>
          <img
            width={208}
            height={208}
            className="h-52 object-contain"
            referrerPolicy="no-referrer"
            alt="公众号管理员本次群发确认码"
            src={code.downloadUrl}
          />
          <Text>扫码后请在桌面端继续。有效至 {new Intl.DateTimeFormat('zh-CN', { timeStyle: 'medium' }).format(new Date(code.expiresAtIso))}</Text>
        </>
      ) : (
        <Text>暂无有效群发确认码。请检查桌面端任务，登录验证需在本机完成。</Text>
      )}
      <div className="flex gap-2">
        <Button
          disabled={locked}
          variant="text"
          onClick={() => {
            lock(true);
            void geoApi
              .refreshVerifyMedia(id)
              .then(() => toast.info('已请求重新获取验证码'))
              .catch((e: Error) => toast.error(e.message));
            setTimeout(() => lock(false), 15000);
          }}
        >
          刷新验证码
        </Button>
        <Button variant="danger" onClick={() => void geoApi.cancel(id).then(finish).catch((e: Error) => toast.error(e.message))}>
          取消发布
        </Button>
      </div>
    </div>
  );
}
