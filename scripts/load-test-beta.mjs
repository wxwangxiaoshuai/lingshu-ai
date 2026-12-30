#!/usr/bin/env node
/**
 * 902 内测发版前全站混合并发压测脚本（零外部依赖，基于 Node 24 原生 fetch）
 *
 * 用法示例：
 *   node scripts/load-test-beta.mjs --base-url http://127.0.0.1:3000 --concurrency 60 --requests 300
 */

function parseArgs(argv) {
  const opts = {
    baseUrl: process.env.LOAD_TEST_BASE_URL ?? 'http://127.0.0.1:3000',
    concurrency: Number(process.env.LOAD_TEST_CONCURRENCY ?? 60),
    requests: Number(process.env.LOAD_TEST_REQUESTS ?? 300),
    cookie: process.env.LOAD_TEST_COOKIE ?? '',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--base-url' && argv[i + 1]) opts.baseUrl = argv[++i];
    else if (arg === '--concurrency' && argv[i + 1]) opts.concurrency = Number(argv[++i]);
    else if (arg === '--requests' && argv[i + 1]) opts.requests = Number(argv[++i]);
    else if (arg === '--cookie' && argv[i + 1]) opts.cookie = argv[++i];
  }
  return opts;
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx] ?? 0;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const baseUrl = opts.baseUrl.replace(/\/+$/, '');
  const paths = opts.cookie
    ? ['/healthz', '/readyz', '/api/v1/merchant/credits/summary', '/api/v1/merchant/stores']
    : ['/healthz', '/readyz'];

  const latencies = [];
  let okCount = 0;
  let rateLimitedCount = 0;
  let serverErrorCount = 0;
  let networkErrorCount = 0;

  let cursor = 0;
  const startedAt = performance.now();

  await Promise.all(
    Array.from({ length: Math.max(1, opts.concurrency) }, async () => {
      while (cursor < opts.requests) {
        const idx = cursor++;
        const path = paths[idx % paths.length];
        const t0 = performance.now();
        try {
          const res = await fetch(`${baseUrl}${path}`, {
            method: 'GET',
            headers: opts.cookie ? { cookie: opts.cookie } : undefined,
            signal: AbortSignal.timeout(10_000),
          });
          await res.arrayBuffer();
          latencies.push(performance.now() - t0);
          if (res.status >= 200 && res.status < 400) okCount += 1;
          else if (res.status === 429) rateLimitedCount += 1;
          else if (res.status >= 500) serverErrorCount += 1;
        } catch {
          latencies.push(performance.now() - t0);
          networkErrorCount += 1;
        }
      }
    }),
  );

  const elapsedSec = Math.max(0.001, (performance.now() - startedAt) / 1000);
  latencies.sort((a, b) => a - b);

  const report = {
    baseUrl,
    total: opts.requests,
    concurrency: opts.concurrency,
    success: okCount,
    rateLimited429: rateLimitedCount,
    serverError5xx: serverErrorCount,
    networkError: networkErrorCount,
    p50Ms: Number(percentile(latencies, 50).toFixed(2)),
    p95Ms: Number(percentile(latencies, 95).toFixed(2)),
    p99Ms: Number(percentile(latencies, 99).toFixed(2)),
    rps: Number((opts.requests / elapsedSec).toFixed(1)),
  };

  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (serverErrorCount > 0 || networkErrorCount > 0) {
    process.exitCode = 1;
  }
}

await main();
