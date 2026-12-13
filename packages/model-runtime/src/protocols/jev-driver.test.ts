import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ModelProviderId } from '@lingshu/shared';
import type { DecryptedProviderConfig } from '../types.js';
import { createHttpJevDriver } from './jev-driver.js';
import { calibrateFromRawScores } from '../domain/jev-calibrator.js';

let server: http.Server;
let baseUrl = '';
let lastAuthHeader: string | undefined;
let lastBody: unknown;
let mockHandler: (url: string, body: unknown, res: http.ServerResponse) => void = (_u, _b, res) => {
  res.writeHead(404).end();
};

function makeProvider(protocol: 'jev_vllm_score' | 'jev_jina_classify', apiKey = ''): DecryptedProviderConfig {
  return {
    id: 'mprv_test' as ModelProviderId,
    providerCode: 'mock',
    displayName: 'Mock JEV',
    preset: 'custom',
    protocol,
    baseUrl,
    apiKey,
    customHeaders: {},
    defaultTimeoutMs: 5_000,
  };
}

describe('959 JEV 双协议原生 HTTP 驱动 (AC-02 / AC-03 / NFR-03)', () => {
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        lastAuthHeader = req.headers.authorization;
        const raw = Buffer.concat(chunks).toString('utf8');
        lastBody = raw ? JSON.parse(raw) : undefined;
        mockHandler(req.url ?? '', lastBody, res);
      });
    });
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}/v1`;
        }
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('jev_vllm_score: 免密请求、乱序 index 对齐、支持概率与原始 Logits 校准', async () => {
    mockHandler = (url, _body, res) => {
      expect(url).toBe('/v1/score');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          // 刻意乱序返回 index
          data: [
            { index: 2, score: -1.5 },
            { index: 0, score: 0.4 },
            { index: 1, score: 3.8 },
          ],
          usage: { prompt_tokens: 42 },
        }),
      );
    };

    const driver = createHttpJevDriver({
      ssrfOptions: { allowHttpForLocalMock: true, allowPrivateIpForTest: true },
    });
    const out = await driver.scoreCandidates({
      provider: makeProvider('jev_vllm_score', ''),
      providerModelId: 'bge-reranker-v2-m3',
      queryText: '用户问明天能不能退款',
      candidateLabels: ['售前咨询', '售后退款', '投诉升级'],
      signal: new AbortController().signal,
    });

    expect(lastAuthHeader).toBeUndefined();
    expect(lastBody).toEqual({
      model: 'bge-reranker-v2-m3',
      text_1: '用户问明天能不能退款',
      text_2: ['售前咨询', '售后退款', '投诉升级'],
    });
    expect(out.scores).toEqual([0.4, 3.8, -1.5]);
    expect(out.inputTokens).toBe(42);

    const cal = calibrateFromRawScores(['pre', 'refund', 'escalate'], out.scores);
    expect(cal.winnerKey).toBe('refund');
    expect(cal.calibrated).toBe(true);
    expect(Object.values(cal.probabilities).reduce((a, b) => a + b, 0)).toBe(10_000);
  });

  it('jev_jina_classify: 携带 Bearer Token，解析完整 predictions 分布与 Top-1 兼容分布', async () => {
    const driver = createHttpJevDriver({
      ssrfOptions: { allowHttpForLocalMock: true, allowPrivateIpForTest: true },
    });

    // 1. 完整 predictions[] 分布
    mockHandler = (url, _body, res) => {
      expect(url).toBe('/v1/classify');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: [
            {
              predictions: [
                { label: '投诉升级', score: 0.1 },
                { label: '售后退款', score: 0.82 },
                { label: '售前咨询', score: 0.08 },
              ],
            },
          ],
          usage: { total_tokens: 68 },
        }),
      );
    };

    const fullOut = await driver.scoreCandidates({
      provider: makeProvider('jev_jina_classify', 'jina_secret_token'),
      providerModelId: 'jina-embeddings-v3',
      queryText: '我要申请全额退款',
      candidateLabels: ['售前咨询', '售后退款', '投诉升级'],
      signal: new AbortController().signal,
    });
    expect(lastAuthHeader).toBe('Bearer jina_secret_token');
    expect(fullOut.scores).toEqual([0.08, 0.82, 0.1]);
    expect(fullOut.inputTokens).toBe(68);
    expect(fullOut.top1Synthetic).toBeUndefined();

    // 2. Top-1 兼容返回
    mockHandler = (_url, _body, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: [{ prediction: '售后退款', score: 0.76 }],
          usage: { total_tokens: 50 },
        }),
      );
    };

    const top1Out = await driver.scoreCandidates({
      provider: makeProvider('jev_jina_classify', 'jina_secret_token'),
      providerModelId: 'jina-embeddings-v3',
      queryText: '我要申请全额退款',
      candidateLabels: ['售前咨询', '售后退款', '投诉升级'],
      signal: new AbortController().signal,
    });
    expect(top1Out.top1Synthetic).toBe(true);
    expect(top1Out.scores[1]).toBeCloseTo(0.76, 5);
    expect(top1Out.scores[0]).toBeCloseTo(0.12, 5);
    expect(top1Out.scores[2]).toBeCloseTo(0.12, 5);

    const cal = calibrateFromRawScores(['pre', 'refund', 'escalate'], top1Out.scores);
    expect(cal.winnerKey).toBe('refund');
    expect(Object.values(cal.probabilities).reduce((a, b) => a + b, 0)).toBe(10_000);

    // 3. predictions[] 全部标签未命中候选集合时，抛出可重试异常触发故障切换（不静默均分）
    mockHandler = (_url, _body, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: [
            {
              predictions: [
                { label: '完全不匹配的标签A', score: 0.7 },
                { label: '完全不匹配的标签B', score: 0.3 },
              ],
            },
          ],
          usage: { total_tokens: 40 },
        }),
      );
    };

    await expect(
      driver.scoreCandidates({
        provider: makeProvider('jev_jina_classify', 'jina_secret_token'),
        providerModelId: 'jina-embeddings-v3',
        queryText: '我要申请全额退款',
        candidateLabels: ['售前咨询', '售后退款', '投诉升级'],
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: 'MODEL_PROVIDER_UNAVAILABLE', retryable: true });
  });

  it('HTTP 503/429 归类为可重试 MODEL_PROVIDER_UNAVAILABLE，400 归类为不可重试 VALIDATION_FAILED，云元数据触发 SSRF 拦截', async () => {
    const driver = createHttpJevDriver({
      ssrfOptions: { allowHttpForLocalMock: true, allowPrivateIpForTest: true },
    });

    mockHandler = (_url, _body, res) => {
      res.writeHead(503).end('upstream overloaded');
    };
    await expect(
      driver.scoreCandidates({
        provider: makeProvider('jev_vllm_score'),
        providerModelId: 'bge',
        queryText: 'q',
        candidateLabels: ['a', 'b'],
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: 'MODEL_PROVIDER_UNAVAILABLE', retryable: true });

    mockHandler = (_url, _body, res) => {
      res.writeHead(400).end('bad request');
    };
    await expect(
      driver.scoreCandidates({
        provider: makeProvider('jev_vllm_score'),
        providerModelId: 'bge',
        queryText: 'q',
        candidateLabels: ['a', 'b'],
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED', retryable: false });

    // 默认驱动拦截云元数据地址（SSRF 防护）
    const strictDriver = createHttpJevDriver();
    await expect(
      strictDriver.scoreCandidates({
        provider: {
          ...makeProvider('jev_vllm_score'),
          baseUrl: 'http://169.254.169.254/latest/meta-data',
        },
        providerModelId: 'bge',
        queryText: 'q',
        candidateLabels: ['a', 'b'],
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: 'PROVIDER_MISCONFIGURED' });
  });
});
