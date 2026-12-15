#!/usr/bin/env bash
# 安装/重建融合部署的同步引擎（api + worker）。
#
# 用法：
#   ./install_sync_engine.sh --env-file /opt/fusion/sync-engine.env [--docker-host unix:///var/run/docker.sock]
#
# 设计要点：
# - 只有宿主（融合）模式：同步引擎向数据治理后端取运行时上下文，不再有 offline 分支；
# - 镜像、网络、后端地址全部来自 env 文件，重新部署时不会丢配置；
# - 容器名固定，重复执行即原地重建，保留数据库与卷。
set -euo pipefail

ENV_FILE=""
DOCKER_HOST_URI="unix:///var/run/docker.sock"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --env-file) ENV_FILE="$2"; shift 2 ;;
    --docker-host) DOCKER_HOST_URI="$2"; shift 2 ;;
    *) echo "未知参数: $1" >&2; exit 2 ;;
  esac
done

[[ -n "$ENV_FILE" && -f "$ENV_FILE" ]] || { echo "缺少 --env-file 或文件不存在" >&2; exit 2; }

# shellcheck disable=SC1090
set -a; . "$ENV_FILE"; set +a

: "${DATA_SYNC_IMAGE:?DATA_SYNC_IMAGE 必填}"
: "${DATA_SYNC_NETWORK_HOST:?DATA_SYNC_NETWORK_HOST 必填}"
: "${DATA_SYNC_NETWORK_APP:?DATA_SYNC_NETWORK_APP 必填}"
: "${DATA_SYNC_INTERNAL_TOKEN:?DATA_SYNC_INTERNAL_TOKEN 必填}"
: "${DATA_SYNC_SOURCE_DB_CONTAINER:?DATA_SYNC_SOURCE_DB_CONTAINER 必填}"

DOCKER=(docker -H "$DOCKER_HOST_URI")
API=datagov-fusion-sync-api
WORKER=datagov-fusion-sync-worker

# 从数据治理后端容器里取同步源库连接串（asyncpg 驱动换成同步 psycopg 可用的 URL）
SOURCE_DB_URL="$("${DOCKER[@]}" exec "$DATA_SYNC_SOURCE_DB_CONTAINER" sh -c 'echo "$DATABASE_URL"' \
  | sed 's#^postgresql+asyncpg://#postgresql://#')"
[[ -n "$SOURCE_DB_URL" ]] || { echo "无法从 $DATA_SYNC_SOURCE_DB_CONTAINER 读取 DATABASE_URL" >&2; exit 1; }

start_api() {
  "${DOCKER[@]}" rm -f "$API" >/dev/null 2>&1 || true
  "${DOCKER[@]}" run -d --name "$API" \
    --network "$DATA_SYNC_NETWORK_HOST" --restart unless-stopped \
    --env-file "$ENV_FILE" \
    -e "DATA_SYNC_SOURCE_DATABASE_URL=$SOURCE_DB_URL" \
    "$DATA_SYNC_IMAGE" python -m uvicorn app.main:app --host 0.0.0.0 --port 19081 >/dev/null
  "${DOCKER[@]}" network connect --alias data-sync-backend "$DATA_SYNC_NETWORK_APP" "$API" >/dev/null
}

start_worker() {
  "${DOCKER[@]}" rm -f "$WORKER" >/dev/null 2>&1 || true
  "${DOCKER[@]}" run -d --name "$WORKER" \
    --network "$DATA_SYNC_NETWORK_APP" --restart unless-stopped \
    --env-file "$ENV_FILE" \
    -e DATA_SYNC_SERVICE_ROLE=worker \
    -e "DATA_SYNC_SOURCE_DATABASE_URL=$SOURCE_DB_URL" \
    --entrypoint python "$DATA_SYNC_IMAGE" -m app.worker >/dev/null
}

start_api
start_worker

echo "等待同步引擎健康检查…"
for _ in $(seq 1 30); do
  if "${DOCKER[@]}" exec "$API" python -c 'import urllib.request;urllib.request.urlopen("http://127.0.0.1:19081/health",timeout=3)' >/dev/null 2>&1; then
    echo "同步引擎已就绪（宿主模式）"
    "${DOCKER[@]}" exec "$API" python -c 'import urllib.request,json;print(json.load(urllib.request.urlopen("http://127.0.0.1:19081/runtime-mode")))'
    exit 0
  fi
  sleep 2
done

echo "同步引擎健康检查超时，请查看 $API 日志" >&2
exit 1
