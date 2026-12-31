# syntax=docker/dockerfile:1.7
# 灵枢 AI（LingShu AI）后端生产多目标 Dockerfile（Node 24 ESM + pnpm + Turborepo）
#
# 构建方式（仓库根目录执行）：
#   docker build -f docker/Dockerfile --target api          -t lingshu/api:latest .
#   docker build -f docker/Dockerfile --target job-worker   -t lingshu/job-worker:latest .
#   docker build -f docker/Dockerfile --target agent-worker -t lingshu/agent-worker:latest .
#
# 说明：
# - api 与 job-worker 继承 runtime-media，内置 ffmpeg（含 ffprobe），用于 932 素材库媒体校验、封面抽取与 60s 音轨切片。
# - agent-worker 继承 runtime-base，不安装 ffmpeg，保持镜像精简。

FROM node:24-slim AS base
ENV CI="true"
ENV PNPM_HOME="/pnpm"
ENV PATH="$PNPM_HOME:$PATH"
ENV TZ="Asia/Shanghai"
RUN corepack enable && corepack prepare pnpm@10.5.2 --activate
WORKDIR /app

# ==============================================================================
# 阶段 1：安装依赖并编译后端服务与共享包
# ==============================================================================
FROM base AS builder

# 先仅拷贝全部 workspace 成员的 package.json（满足 --frozen-lockfile 校验）以最大化利用 Docker 层缓存
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml turbo.json tsconfig.base.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/job-worker/package.json apps/job-worker/package.json
COPY apps/agent-worker/package.json apps/agent-worker/package.json
COPY apps/web-merchant/package.json apps/web-merchant/package.json
COPY apps/web-admin/package.json apps/web-admin/package.json
COPY apps/web-site/package.json apps/web-site/package.json
COPY apps/desktop-agent/package.json apps/desktop-agent/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/db/package.json packages/db/package.json
COPY packages/redis/package.json packages/redis/package.json
COPY packages/billing/package.json packages/billing/package.json
COPY packages/compliance/package.json packages/compliance/package.json
COPY packages/capability-hub/package.json packages/capability-hub/package.json
COPY packages/kb/package.json packages/kb/package.json
COPY packages/model-runtime/package.json packages/model-runtime/package.json
COPY packages/agent-runtime/package.json packages/agent-runtime/package.json
COPY packages/core-domains/package.json packages/core-domains/package.json
COPY packages/ui/package.json packages/ui/package.json

RUN --mount=type=cache,id=lingshu-pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --ignore-scripts

# 拷贝后端与共享包源码并编译
COPY packages ./packages
COPY apps/api ./apps/api
COPY apps/job-worker ./apps/job-worker
COPY apps/agent-worker ./apps/agent-worker

RUN pnpm --filter @lingshu/api... \
         --filter @lingshu/job-worker... \
         --filter @lingshu/agent-worker... \
         build

# 裁剪 devDependencies，仅保留全部 workspace 成员的生产运行依赖（pnpm prune --prod 在 monorepo 根目录会清空子包依赖）
RUN --mount=type=cache,id=lingshu-pnpm-store,target=/pnpm/store \
    pnpm install --prod --frozen-lockfile --ignore-scripts --offline

# 整理最小运行产物目录，使用 cp -a 保留 pnpm symlink，并保留非 TS 运行时静态资源（字体、SQL 迁移）
RUN mkdir -p /prod/packages /prod/apps \
 && cp package.json pnpm-workspace.yaml /prod/ \
 && cp -a node_modules /prod/node_modules \
 && for pkg in shared db redis billing compliance capability-hub kb model-runtime agent-runtime core-domains; do \
      mkdir -p "/prod/packages/$pkg" \
      && cp "packages/$pkg/package.json" "/prod/packages/$pkg/" \
      && cp -a "packages/$pkg/dist" "/prod/packages/$pkg/dist" \
      && if [ -d "packages/$pkg/node_modules" ]; then cp -a "packages/$pkg/node_modules" "/prod/packages/$pkg/node_modules"; fi; \
    done \
 && cp -a packages/core-domains/assets /prod/packages/core-domains/assets \
 && cp -a packages/db/migrations /prod/packages/db/migrations \
 && for app in api job-worker agent-worker; do \
      mkdir -p "/prod/apps/$app" \
      && cp "apps/$app/package.json" "/prod/apps/$app/" \
      && cp -a "apps/$app/dist" "/prod/apps/$app/dist" \
      && if [ -d "apps/$app/node_modules" ]; then cp -a "apps/$app/node_modules" "/prod/apps/$app/node_modules"; fi; \
    done

# ==============================================================================
# 阶段 2A：精简运行基底（供 agent-worker 使用，不含 ffmpeg）
# ==============================================================================
FROM node:24-slim AS runtime-base
ENV NODE_ENV="production"
ENV TZ="Asia/Shanghai"
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates tzdata \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app

# ==============================================================================
# 阶段 2B：媒体运行基底（供 api / job-worker 使用，内置 ffmpeg + ffprobe）
# ==============================================================================
FROM runtime-base AS runtime-media
RUN apt-get update \
 && apt-get install -y --no-install-recommends -o Acquire::Retries=3 ffmpeg \
 && rm -rf /var/lib/apt/lists/* \
 && ffmpeg -version | head -n 1 \
 && ffprobe -version | head -n 1

# ==============================================================================
# 目标镜像 1：@lingshu/api（控制面 + 商家 BFF + GEO 公开 SSR）
# ==============================================================================
FROM runtime-media AS api
COPY --from=builder --chown=node:node /prod/package.json /prod/pnpm-workspace.yaml ./
COPY --from=builder --chown=node:node /prod/node_modules ./node_modules
COPY --from=builder --chown=node:node /prod/packages ./packages
COPY --from=builder --chown=node:node /prod/apps/api ./apps/api
USER node
EXPOSE 3000 3010
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.API_PORT || 3000) + '/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "apps/api/dist/server.js"]

# ==============================================================================
# 目标镜像 2：@lingshu/job-worker（BullMQ 异步队列消费者 + 932 素材多模态理解）
# ==============================================================================
FROM runtime-media AS job-worker
COPY --from=builder --chown=node:node /prod/package.json /prod/pnpm-workspace.yaml ./
COPY --from=builder --chown=node:node /prod/node_modules ./node_modules
COPY --from=builder --chown=node:node /prod/packages ./packages
COPY --from=builder --chown=node:node /prod/apps/job-worker ./apps/job-worker
USER node
EXPOSE 3100
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.JOB_WORKER_HEALTH_PORT || 3100) + '/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "apps/job-worker/dist/server.js"]

# ==============================================================================
# 目标镜像 3：@lingshu/agent-worker（无状态 Agent 执行进程）
# ==============================================================================
FROM runtime-base AS agent-worker
COPY --from=builder --chown=node:node /prod/package.json /prod/pnpm-workspace.yaml ./
COPY --from=builder --chown=node:node /prod/node_modules ./node_modules
COPY --from=builder --chown=node:node /prod/packages ./packages
COPY --from=builder --chown=node:node /prod/apps/agent-worker ./apps/agent-worker
USER node
EXPOSE 4102
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.AGENT_WORKER_PORT || 4102) + '/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "apps/agent-worker/dist/server.js"]
