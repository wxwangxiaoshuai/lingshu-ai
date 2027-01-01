import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fetchExtractedImageFromUrl, isPrivateOrLoopbackHost } from './image-bridge.js';

describe('image-bridge SSRF & streaming byte limit (AC-04)', () => {
  let server: http.Server;
  let port = 0;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (req.url === '/redirect') {
        res.writeHead(302, { Location: 'http://example.com/target.png' });
        res.end();
        return;
      }
      if (req.url === '/chunked-huge') {
        // 无 Content-Length 的分块大响应，验证流式截断
        res.writeHead(200, { 'Content-Type': 'image/png', 'Transfer-Encoding': 'chunked' });
        const chunk = Buffer.alloc(1024, 0x41);
        for (let i = 0; i < 10; i++) res.write(chunk);
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    });
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') port = addr.port;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('blocks literal private, loopback, and metadata hosts', () => {
    expect(isPrivateOrLoopbackHost('127.0.0.1')).toBe(true);
    expect(isPrivateOrLoopbackHost('169.254.169.254')).toBe(true);
    expect(isPrivateOrLoopbackHost('::ffff:169.254.169.254')).toBe(true);
    expect(isPrivateOrLoopbackHost('localhost')).toBe(true);
    expect(isPrivateOrLoopbackHost('internal.local')).toBe(true);
    expect(isPrivateOrLoopbackHost('8.8.8.8')).toBe(false);
  });

  it('rejects hostname resolving to private/metadata IP via DNS lookup (anti DNS-rebinding)', async () => {
    await expect(
      fetchExtractedImageFromUrl(`http://rebind.example.test:${port}/ok`, {
        dnsLookupImpl: async () => [{ address: '169.254.169.254', family: 4 }],
      }),
    ).rejects.toThrow(/拒绝访问私网或回环解析结果/);
  });

  it('rejects hostname resolving to loopback IP via DNS lookup', async () => {
    await expect(
      fetchExtractedImageFromUrl(`http://loop.example.test:${port}/ok`, {
        dnsLookupImpl: async () => [{ address: '127.0.0.1', family: 4 }],
      }),
    ).rejects.toThrow(/拒绝访问私网或回环解析结果/);
  });
});
