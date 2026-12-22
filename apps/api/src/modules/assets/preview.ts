import type { FastifyReply } from 'fastify';
import type { StorageProviderRegistry } from '@lingshu/core-domains/infra/storage';
import type { createAssetService } from '@lingshu/core-domains/assets';

function parseRange(header: string | undefined, size: number) {
  if (header === undefined) return { start:0, end:size-1 };
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0,size-Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size-1,Number(match[2])) : size-1;
  return start > end || start >= size ? null : {start,end};
}

export async function sendAssetPreview(
  reply: FastifyReply, registry: StorageProviderRegistry, range: string | undefined,
  source: Awaited<ReturnType<ReturnType<typeof createAssetService>['preview']>>,
) {
  const { size, mime, key } = source;
  reply.headers({'Cache-Control':'private, no-store','Accept-Ranges':'bytes',
    'X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin'});
  const bounds = parseRange(range,size);
  if (!bounds) return reply.code(416).header('Content-Range',`bytes */${size}`).send();
  const {start,end} = bounds;
  const provider = registry.get(source.provider);
  const body = provider.readRange ? await provider.readRange(key,start,end)
    : (await provider.getObjectBuffer(key)).subarray(start,end+1);
  if (range) reply.code(206).header('Content-Range',`bytes ${start}-${end}/${size}`);
  return reply.type(mime).header('Content-Length',end-start+1).send(body);
}
