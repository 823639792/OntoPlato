#!/usr/bin/env bash
# 安装融合部署的运行期设施（与具体环境无关）：
#   1. 复制运维脚本到 OPS_DIR；
#   2. 安装模型投影定时任务（cron）；
#   3. 幂等拉起同步发布 worker 与只读桥接；
#   4. 可选自检同步记录读取。
#
# 用法：
#   cp fusion.env.example fusion.env && vi fusion.env
#   ./install_fusion_ops.sh --env ./fusion.env [--dry-run]
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SOURCE_DIR="$(cd "$SCRIPT_DIR/../../scripts/fusion" && pwd)"

ENV_FILE=""
DRY_RUN=false
while [[ $# -gt 0 ]]; do
  case "$1" in
    --env) ENV_FILE="$2"; shift 2 ;;
    --dry-run) DRY_RUN=true; shift ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
[[ -n "$ENV_FILE" && -f "$ENV_FILE" ]] || { echo "--env <file> is required" >&2; exit 2; }

set -a
# shellcheck disable=SC1090
source "$ENV_FILE"
set +a

: "${PLATFORM_URL:?PLATFORM_URL is required}"
: "${GOVERNANCE_API:?GOVERNANCE_API is required}"
: "${SYNC_CONTAINER:?SYNC_CONTAINER is required}"
: "${BACKEND_CONTAINER:?BACKEND_CONTAINER is required}"
: "${SYNC_NETWORK:?SYNC_NETWORK is required}"
: "${SYNC_SOCKET_DIR:?SYNC_SOCKET_DIR is required}"
: "${PLATFORM_PG:?PLATFORM_PG is required}"
: "${PLATFORM_ENV_FILE:?PLATFORM_ENV_FILE is required}"
: "${OPS_DIR:?OPS_DIR is required}"

DOCKER_HOST_VALUE=${DOCKER_HOST_VALUE:-unix:///var/run/docker.sock}
run() {
  if [[ "$DRY_RUN" == "true" ]]; then
    echo "[dry-run] $*"
    return 0
  fi
  "$@"
}

step() { echo; echo "== $*"; }

step "安装脚本副本到 $OPS_DIR"
run mkdir -p "$OPS_DIR/bin" "$OPS_DIR/logs"
for name in project_platform_model.py sync_platform_models.sh ensure_sync_worker.sh ensure_sync_read_bridge.sh \
            serve_sync_read.py sync_read_port.py; do
  run cp "$SOURCE_DIR/$name" "$OPS_DIR/$name"
done
run chmod +x "$OPS_DIR"/*.sh

docker_cli=${DOCKER_CLI:-}
if [[ -z "$docker_cli" ]]; then
  # 模型投影脚本按字符串调用 docker，经包装脚本补上 DOCKER_HOST（平台库可能在另一个 daemon）。
  shim="$OPS_DIR/bin/docker"
  run bash -c "cat > '$shim' <<'SHIM'
#!/usr/bin/env bash
exec docker -H $DOCKER_HOST_VALUE \"\$@\"
SHIM"
  run chmod +x "$shim"
  docker_cli="$shim"
fi

step "安装模型投影定时任务"
if [[ -n "${MODEL_SYNC_CRON:-}" ]]; then
  cron_file=/etc/cron.d/ontoplato-model-sync
  cron_line="$MODEL_SYNC_CRON root PLATFORM_PG=$PLATFORM_PG ENV_FILE=$PLATFORM_ENV_FILE GOVERNANCE_API=$GOVERNANCE_API GOVERNANCE_ADMIN_USER=${GOVERNANCE_ADMIN_USER:-admin} GOVERNANCE_ADMIN_PASSWORD=${GOVERNANCE_ADMIN_PASSWORD:-admin123} DOCKER_CLI=$docker_cli $OPS_DIR/sync_platform_models.sh >> $OPS_DIR/logs/model-sync.log 2>&1"
  if [[ "$DRY_RUN" == "true" ]]; then
    echo "[dry-run] write $cron_file: $cron_line"
  else
    printf '# 平台模型 -> 治理侧 LLM 配置（幂等，安装器生成）\n%s\n' "$cron_line" > "$cron_file"
    chmod 644 "$cron_file"
    echo "wrote $cron_file"
  fi
else
  echo "MODEL_SYNC_CRON 为空，跳过"
fi

step "同步发布 worker"
if [[ "${ENSURE_WORKER:-true}" == "true" ]]; then
  args=(--docker-host "$DOCKER_HOST_VALUE" --api-container "$SYNC_CONTAINER"
        --backend-container "$BACKEND_CONTAINER" --network "$SYNC_NETWORK")
  [[ -n "${SYNC_IMAGE:-}" ]] && args+=(--image "$SYNC_IMAGE")
  run "$OPS_DIR/ensure_sync_worker.sh" "${args[@]}"
else
  echo "ENSURE_WORKER=false，跳过"
fi

step "同步只读桥接"
if [[ "${ENSURE_BRIDGE:-true}" == "true" ]]; then
  run "$OPS_DIR/ensure_sync_read_bridge.sh" \
    --docker-host "$DOCKER_HOST_VALUE" --engine-container "$SYNC_CONTAINER" \
    --platform-url "$PLATFORM_URL" --socket-dir "$SYNC_SOCKET_DIR" --network "$SYNC_NETWORK"
else
  echo "ENSURE_BRIDGE=false，跳过"
fi

if [[ -n "${VERIFY_TK:-}" ]]; then
  step "自检：同步记录读取"
  url="$PLATFORM_URL/api/datagov-sync/releases?page=1"
  [[ -n "${VERIFY_PROJECT_ID:-}" ]] && url="$url&projectId=$VERIFY_PROJECT_ID"
  response=$(curl -sS -m 20 -H "tk: $VERIFY_TK" "$url")
  if printf '%s' "$response" | grep -q '"items"'; then
    echo "  ✓ 同步记录读取正常"
  else
    echo "  ✗ 同步记录读取异常：$response" >&2
    exit 1
  fi
fi

echo
echo "融合运行期设施安装完成。日志：$OPS_DIR/logs"
