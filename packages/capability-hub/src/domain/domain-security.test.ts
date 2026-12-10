import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildNamespacedToolName, parseNamespacedToolName } from './namespace.js';
import { assertToolOverrideAllowed, inferToolGovernance } from './inference.js';
import { normalizeToolJsonSchema, validateArgsAgainstJsonSchema } from './json-schema-normalizer.js';
import { extractByJsonPath, isValidJsonPathLite } from './jsonpath-lite.js';
import { buildAuditedResponsePreview, redactAuditValue } from './audit-redactor.js';
import { assertSafeRemoteIp, assertSafeRemoteUrl, isPrivateOrReservedIp } from './ssrf-policy.js';
import { compileHttpRequest, parseCurlCommand, parseOpenApiSpec } from './http-compiler.js';
import {
  decryptCredentialPayload,
  encryptCredentialPayload,
  maskSecretValue,
  resolveCredentialKeyRing,
} from '../security/credential-cipher.js';
import { createSsrfSafeFetch, readResponseWithByteLimit } from '../security/ssrf-fetch.js';

describe('capability-hub domain & security layer (T3)', () => {
  it('builds unique, <=64-char namespaced tool names', () => {
    const a = buildNamespacedToolName('conn_1', 'feige_crm', 'create_order');
    const b = buildNamespacedToolName('conn_2', 'feige_crm', 'create_order');
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
    expect(parseNamespacedToolName(a)?.slugPrefix).toBe('feige_crm');

    const longName = buildNamespacedToolName('conn_long', 'very_long_connector_slug_name', 'a'.repeat(80));
    expect(longName.length).toBeLessThanOrEqual(64);
    expect(longName).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
  });

  it('infers read/write governance across 3 layers and protects L3 from override', () => {
    // 1. 协议原生信号
    expect(
      inferToolGovernance({ rawToolName: 'anything', mcpAnnotations: { readOnlyHint: true } }),
    ).toEqual({
      isWriteExternal: false,
      hitlLevel: 'L1_AUTO',
      inferenceSource: 'PROTOCOL_ANNOTATION',
    });
    expect(
      inferToolGovernance({ rawToolName: 'get_data', mcpAnnotations: { destructiveHint: true } }).hitlLevel,
    ).toBe('L2_INLINE_CONFIRM');
    expect(inferToolGovernance({ rawToolName: 'x', httpMethod: 'GET' }).hitlLevel).toBe('L1_AUTO');
    expect(inferToolGovernance({ rawToolName: 'x', httpMethod: 'DELETE' }).hitlLevel).toBe('L2_INLINE_CONFIRM');

    // 2. 语义关键词
    expect(inferToolGovernance({ rawToolName: 'list_orders', httpMethod: 'POST' })).toEqual({
      isWriteExternal: false,
      hitlLevel: 'L1_AUTO',
      inferenceSource: 'SEMANTIC_HEURISTIC',
    });
    expect(inferToolGovernance({ rawToolName: 'get_and_delete_order', httpMethod: 'POST' }).hitlLevel).toBe(
      'L2_INLINE_CONFIRM',
    );

    // 3. 保守兜底
    expect(inferToolGovernance({ rawToolName: 'sync_erp_state' })).toEqual({
      isWriteExternal: true,
      hitlLevel: 'L2_INLINE_CONFIRM',
      inferenceSource: 'CONSERVATIVE_DEFAULT',
    });

    // 4. L3 不可降级
    expect(
      inferToolGovernance({
        rawToolName: 'refund_order',
        baseHitlLevel: 'L3_STRONG_APPROVAL',
        overrideLevel: 'L1_AUTO',
      }).hitlLevel,
    ).toBe('L3_STRONG_APPROVAL');
    expect(() => assertToolOverrideAllowed('L3_STRONG_APPROVAL', 'L1_AUTO')).toThrow(/L3/);
  });

  it('normalizes external JSON Schema and validates nested args', () => {
    const schema = normalizeToolJsonSchema({
      properties: {
        status: { type: 'string', enum: ['open', 'closed'] },
        items: { type: 'array', items: { type: 'object', required: ['sku'], properties: { sku: { type: 'string' } } } },
      },
      required: ['status'],
    });
    expect(schema.type).toBe('object');
    expect(validateArgsAgainstJsonSchema(schema, { status: 'open', items: [{ sku: 'A1' }] }).ok).toBe(true);
    const bad = validateArgsAgainstJsonSchema(schema, { status: 'invalid', items: [{}] });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.issues.length).toBeGreaterThanOrEqual(2);
    }
  });

  it('evaluates safe whitelist JSONPath and blocks prototype/script injection', () => {
    const data = { data: { items: [{ id: 1, name: 'A' }, { id: 2, name: 'B' }] } };
    expect(extractByJsonPath(data, '$.data.items[*].name')).toEqual(['A', 'B']);
    expect(extractByJsonPath(data, '$.data.items[0].id')).toBe(1);
    expect(extractByJsonPath(data, '$.__proto__.polluted')).toBeUndefined();
    expect(isValidJsonPathLite('$.items[?(@.price > 10)]')).toBe(false);
    expect(() => extractByJsonPath(data, '$.items[?(@.a)]')).toThrow();
  });

  it('redacts sensitive audit payloads and truncates responses over 16KB', () => {
    const redacted = redactAuditValue({
      orderId: 'ord_1',
      apiKey: 'secret-value',
      nested: { password: '123', note: 'Bearer abc.def.ghi' },
    }) as Record<string, unknown>;
    expect(redacted.orderId).toBe('ord_1');
    expect(redacted.apiKey).toBe('[REDACTED]');
    expect((redacted.nested as Record<string, unknown>).password).toBe('[REDACTED]');
    expect((redacted.nested as Record<string, unknown>).note).toBe('Bearer [REDACTED]');

    const huge = 'x'.repeat(20 * 1024);
    const preview = buildAuditedResponsePreview(huge);
    expect(preview.responseTruncated).toBe(true);
    expect(Buffer.byteLength(preview.responsePreview, 'utf8')).toBeLessThanOrEqual(16 * 1024);
  });

  it('compiles cURL & OpenAPI specs and prevents path traversal', () => {
    const curlDraft = parseCurlCommand(
      `curl -X POST "https://api.example.com/v1/orders/{{orderId}}?lang=zh" -H "Authorization: Bearer secret" -H "X-Custom: 1" -d '{"status":"paid"}'`,
    );
    expect(curlDraft.httpSpec.method).toBe('POST');
    expect(curlDraft.httpSpec.headers?.Authorization).toBeUndefined();
    expect(curlDraft.httpSpec.headers?.['X-Custom']).toBe('1');
    expect(curlDraft.hitlLevel).toBe('L2_INLINE_CONFIRM');

    const compiled = compileHttpRequest(curlDraft.httpSpec, { orderId: 'ORD-100', status: 'shipped' });
    expect(compiled.url).toContain('/v1/orders/ORD-100');
    expect(() => compileHttpRequest(curlDraft.httpSpec, { orderId: '../admin' })).toThrow(/非法穿越/);

    const openApiDrafts = parseOpenApiSpec({
      servers: [{ url: 'https://crm.example.com' }],
      paths: {
        '/customers/{id}': {
          get: {
            operationId: 'getCustomer',
            summary: '查询客户',
            parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          },
        },
      },
    });
    expect(openApiDrafts).toHaveLength(1);
    expect(openApiDrafts[0]!.hitlLevel).toBe('L1_AUTO');
    expect(openApiDrafts[0]!.httpSpec.urlTemplate).toBe('https://crm.example.com/customers/{{id}}');
  });

  it('encrypts/decrypts credentials with key ring rotation support', () => {
    const ringV1 = { activeVersion: 'k1', keys: { k1: 'secret-key-version-1-at-least-32-chars' } };
    const ringV2 = {
      activeVersion: 'k2',
      keys: {
        k1: 'secret-key-version-1-at-least-32-chars',
        k2: 'secret-key-version-2-at-least-32-chars',
      },
    };
    const enc = encryptCredentialPayload({ apiKey: 'sk-live-12345678' }, ringV1);
    expect(enc.keyVersion).toBe('k1');
    expect(enc.encryptedPayload.startsWith('v1:k1:')).toBe(true);
    // 轮换到 k2 后仍可无痛解密 k1 旧密文
    const dec = decryptCredentialPayload<{ apiKey: string }>(enc.encryptedPayload, ringV2);
    expect(dec.apiKey).toBe('sk-live-12345678');
    expect(maskSecretValue('sk-live-12345678')).toBe('sk-****5678');
    expect(() => resolveCredentialKeyRing({ NODE_ENV: 'production' })).toThrow(/CAPABILITY_CREDENTIAL_KEY_RING/);
  });

  it('blocks private, loopback, IPv6-mapped and cloud metadata IPs', () => {
    expect(isPrivateOrReservedIp('169.254.169.254')).toBe(true);
    expect(isPrivateOrReservedIp('127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('10.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('::1')).toBe(true);
    expect(isPrivateOrReservedIp('::ffff:127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('8.8.8.8')).toBe(false);

    expect(() => assertSafeRemoteIp('169.254.169.254', true)).toThrow(/私网/);
    expect(() => assertSafeRemoteUrl('http://169.254.169.254/latest/meta-data/', false)).toThrow();
    expect(() => assertSafeRemoteUrl('https://metadata.google.internal/computeMetadata', false)).toThrow();
  });

  describe('ssrfSafeFetch redirect & 1MB stream protection', () => {
    let server: http.Server;
    let baseUrl = '';
    let lastAuthHeader: string | undefined;

    beforeAll(async () => {
      server = http.createServer((req, res) => {
        if (req.url === '/redirect-private') {
          res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
          res.end();
          return;
        }
        if (req.url === '/redirect-303') {
          res.writeHead(303, { Location: `${baseUrl}/echo` });
          res.end();
          return;
        }
        if (req.url === '/echo') {
          lastAuthHeader = req.headers.authorization;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ method: req.method }));
          return;
        }
        if (req.url === '/huge') {
          res.writeHead(200, { 'Content-Type': 'text/plain' });
          res.end('A'.repeat(1_200_000));
          return;
        }
        res.writeHead(404);
        res.end();
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        baseUrl = `http://127.0.0.1:${addr.port}`;
      }
    });

    afterAll(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    it('blocks 302 redirect to cloud metadata IP', async () => {
      const safeFetch = createSsrfSafeFetch({ allowLocalhostDev: true });
      await expect(safeFetch(`${baseUrl}/redirect-private`)).rejects.toThrow();
    });

    it('converts 303 redirect to GET and enforces 1MB stream limit', async () => {
      const safeFetch = createSsrfSafeFetch({ allowLocalhostDev: true });
      const res = await safeFetch(`${baseUrl}/redirect-303`, {
        method: 'POST',
        headers: { Authorization: 'Bearer tok_123' },
        body: JSON.stringify({ a: 1 }),
      });
      const json = (await res.json()) as { method: string };
      expect(json.method).toBe('GET');
      expect(lastAuthHeader).toBe('Bearer tok_123');

      const hugeRes = await safeFetch(`${baseUrl}/huge`);
      await expect(readResponseWithByteLimit(hugeRes, 1_048_576)).rejects.toThrow(/超过上限/);
    });
  });
});
