#!/usr/bin/env bash
# 融合部署：确保「平台 → 同步引擎」只读桥接容器存在且可用。
#
# 桥接不再维护「域 → 项目」静态映射：它把平台身份（域:用户）交给治理后端
# `GET /api/v1/platform/projects?subject=...`，只读取该身份有成员关系的项目批次。
# 因此新域、新项目第一次访问后即可看到记录，部署侧不需要改配置。
#
# 用法：
#   ./ensure_sync_read_bridge.sh \
#     --docker-host unix:///var/run/docker.sock \
#     --engine-container data-sync-backend \
#     --platform-url http://platform:3000 \
#     --socket-dir /var/lib/fusion/live-sync-ipc \
#     --network datagov-net
#
# 旧部署若仍想固定某域到某项目，可加 --projects-file ./sync-projects.json 作为覆盖
# （覆盖只在成员集合内生效）。
set -euo pipefail

DOCKER_HOST_VALUE="unix:///var/run/docker.sock"
ENGINE_CONTAINER="datagov-fusion-sync-api"
PLATFORM_URL="http://127.0.0.1:3000"
GOVERNANCE_URL=""
SOCKET_DIR=""
PROJECTS_FILE=""
NETWORK="datagov-4410_datagov-net"
NAME="datagov-fusion-sync-read-bridge"
IMAGE=""

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --docker-host) DOCKER_HOST_VALUE="$2"; shift 2 ;;
    --engine-container) ENGINE_CONTAINER="$2"; shift 2 ;;
    --platform-url) PLATFORM_URL="$2"; shift 2 ;;
    --governance-url) GOVERNANCE_URL="$2"; shift 2 ;;
    --socket-dir) SOCKET_DIR="$2"; shift 2 ;;
    --projects-file) PROJECTS_FILE="$2"; shift 2 ;;
    --network) NETWORK="$2"; shift 2 ;;
    --name) NAME="$2"; shift 2 ;;
    --image) IMAGE="$2"; shift 2 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done

if [[ -z "$SOCKET_DIR" ]]; then
  echo "--socket-dir is required (must be the directory the platform mounts)" >&2
  exit 2
fi
if [[ -n "$PROJECTS_FILE" && ! -f "$PROJECTS_FILE" ]]; then
  echo "projects file not found: $PROJECTS_FILE" >&2
  exit 2
fi

docker_cmd() { DOCKER_HOST="$DOCKER_HOST_VALUE" docker "$@"; }

work_dir="$(mktemp -d)"
trap 'rm -rf "$work_dir"' EXIT
engine_env="$work_dir/engine.env"

if [[ -z "$IMAGE" ]]; then
  IMAGE="$(docker_cmd inspect "$ENGINE_CONTAINER" --format '{{.Config.Image}}')"
fi
token="$(docker_cmd exec "$ENGINE_CONTAINER" sh -c 'echo "$DATA_SYNC_INTERNAL_TOKEN"')"
if [[ -z "$token" ]]; then
  echo "engine container has no DATA_SYNC_INTERNAL_TOKEN" >&2
  exit 3
fi
printf 'DATA_SYNC_INTERNAL_TOKEN=%s\n' "$token" > "$engine_env"

args=(--engine "http://${ENGINE_CONTAINER}:19081" --platform "$PLATFORM_URL"
      --engine-env /engine.env --socket /ipc/read.sock)
mounts=(-v "$SCRIPT_DIR/serve_sync_read.py:/app/serve_sync_read.py:ro"
        -v "$SCRIPT_DIR/sync_read_port.py:/app/sync_read_port.py:ro"
        -v "$engine_env:/engine.env:ro")
if [[ -n "$GOVERNANCE_URL" ]]; then
  args+=(--governance "$GOVERNANCE_URL")
fi
if [[ -n "$PROJECTS_FILE" ]]; then
  cp "$PROJECTS_FILE" "$work_dir/projects.json"
  mounts+=(-v "$work_dir/projects.json:/projects.json:ro")
  args+=(--projects /projects.json)
fi

mkdir -p "$SOCKET_DIR"
rm -f "$SOCKET_DIR/read.sock"

docker_cmd rm -f "$NAME" >/dev/null 2>&1 || true
docker_cmd run -d \
  --name "$NAME" \
  --network "$NETWORK" \
  --restart unless-stopped \
  "${mounts[@]}" \
  -v "$SOCKET_DIR:/ipc" \
  --entrypoint python3 \
  "$IMAGE" /app/serve_sync_read.py "${args[@]}" >/dev/null

for _ in $(seq 1 30); do
  [[ -S "$SOCKET_DIR/read.sock" ]] && break
  sleep 1
done
if [[ ! -S "$SOCKET_DIR/read.sock" ]]; then
  docker_cmd logs --tail 30 "$NAME" >&2 || true
  echo "sync read bridge did not create $SOCKET_DIR/read.sock" >&2
  exit 4
fi
echo "sync read bridge ready: $NAME (socket $SOCKET_DIR/read.sock)"
