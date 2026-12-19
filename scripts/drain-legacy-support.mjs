export function hasDeliveryId(data) {
  const envelope = data?.originalEnvelope ?? data;
  return typeof envelope?.deliveryId === 'string' && envelope.deliveryId.trim().length > 0;
}

export async function loadBullMqJobIdBuilder() {
  const redis = await import(new URL('../packages/redis/dist/bullmq/job-id.js', import.meta.url).href);
  return redis.buildBullMqJobId;
}

export function jobPayload(data) {
  const envelope = data?.originalEnvelope ?? data;
  return envelope?.payload ?? envelope;
}

export async function listJobs(queue, states) {
  const jobs = [];
  for (let start = 0; ; start += 500) {
    const batch = await queue.getJobs(states, start, start + 499, true);
    jobs.push(...batch);
    if (batch.length < 500) break;
  }
  return jobs;
}

export async function waitForActiveIdle(queues, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const counts = await Promise.all(queues.map((queue) => queue.getJobCounts('active')));
    if (counts.every((item) => (item.active ?? 0) === 0)) return;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('仍有 active 任务未结束。请先停止旧 Worker，并等待锁过期后再排空');
}

export async function pauseAndRemoveSchedulers(queues) {
  const removed = [];
  for (const queue of queues) {
    await queue.pause();
    const schedulers = await queue.getJobSchedulers(0, 200, true);
    for (const scheduler of schedulers) {
      await queue.removeJobScheduler(scheduler.key);
      removed.push(scheduler.key);
    }
  }
  return removed;
}

export async function drainLegacyJobsFromQueue(queue, tenantId) {
  let removed = 0;
  // active 必须先自然结束；锁定中的任务不能强删，否则脚本失败且旧信封残留
  const jobs = await listJobs(queue, ['waiting', 'prioritized', 'delayed', 'failed', 'completed', 'paused']);
  for (const job of jobs) {
    const envelope = job.data?.originalEnvelope ?? job.data;
    if (tenantId && envelope?.tenantId !== tenantId) continue;
    if (hasDeliveryId(job.data)) continue;
    await job.remove();
    removed += 1;
  }
  return removed;
}

export async function listLiveIngestTargets(queue) {
  const jobs = await listJobs(queue, ['waiting', 'prioritized', 'delayed', 'paused', 'active']);
  const keys = new Set();
  for (const job of jobs) {
    if (job.name !== 'kb.ingest-document' || !hasDeliveryId(job.data)) continue;
    const payload = jobPayload(job.data);
    if (payload?.documentId && payload?.targetVersion) {
      keys.add(`${payload.documentId}:v${payload.targetVersion}`);
    }
  }
  return keys;
}

export async function loadDrainRuntime() {
  const db = await import(new URL('../packages/db/dist/index.js', import.meta.url).href);
  const redis = await import(new URL('../packages/redis/dist/index.js', import.meta.url).href);
  const shared = await import(new URL('../packages/shared/dist/index.js', import.meta.url).href);
  const billing = await import(new URL('../packages/billing/dist/index.js', import.meta.url).href);
  const credit = await import(new URL('../packages/core-domains/dist/credit/index.js', import.meta.url).href);
  const pricing = await import(new URL('../packages/core-domains/dist/catalog-pricing/index.js', import.meta.url).href);
  return { db, redis, shared, billing, credit, pricing };
}
