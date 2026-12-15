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
for name in project_platform_model.py sync_platform_models.sh ensure_sync_worker.sh; do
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
  env_dir=/etc/ontoplato-fusion
  env_file="$env_dir/model-sync.env"
  # 密码等敏感值放 root-only 环境文件，cron 行里不出现凭据。
  if [[ "$DRY_RUN" == "true" ]]; then
    echo "[dry-run] write $env_file (0600) and $cron_file"
  else
    install -d -m 700 "$env_dir"
    umask 077
    cat > "$env_file" <<ENV
PLATFORM_PG=$PLATFORM_PG
ENV_FILE=$PLATFORM_ENV_FILE
GOVERNANCE_API=$GOVERNANCE_API
GOVERNANCE_ADMIN_USER=${GOVERNANCE_ADMIN_USER:-admin}
GOVERNANCE_ADMIN_PASSWORD=${GOVERNANCE_ADMIN_PASSWORD:-}
DOCKER_CLI=$docker_cli
ENV
    chmod 600 "$env_file"
    printf '# 平台模型 -> 治理侧 LLM 配置（幂等，安装器生成）\n%s root /bin/sh -c ". %s && exec %s/sync_platform_models.sh >> %s/logs/model-sync.log 2>&1"\n' \
      "$MODEL_SYNC_CRON" "$env_file" "$OPS_DIR" "$OPS_DIR" > "$cron_file"
    chmod 644 "$cron_file"
    echo "wrote $cron_file (credentials in $env_file, mode 600)"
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

echo
echo "融合运行期设施安装完成。日志：$OPS_DIR/logs"
