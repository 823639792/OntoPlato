#!/usr/bin/env bash
# 融合部署：确保「平台 → 同步引擎」只读桥接容器存在且可用。
#
# 背景：数据同步页不直连同步引擎，而是经 Unix socket 桥接读取批次记录。桥接需要一张
# 「平台域 → 治理项目」映射表；映射缺失时页面永远显示 0 条记录，而不是报错。
#
# 本脚本不绑定任何具体环境：
#   - 域列表与项目号由参数给出（单项目环境用 --domains + --project-id，多项目用 --projects-file）；
#   - 引擎地址、令牌、镜像从运行中的引擎容器继承；
#   - socket 目录、平台地址、容器名都可覆盖。
#
# 用法：
#   ./ensure_sync_read_bridge.sh \
#     --docker-host unix:///var/run/docker.sock \
#     --engine-container datagov-fusion-sync-api \
#     --platform-url http://platform:3000 \
#     --socket-dir /data/fusion/live-sync-ipc \
#     --domains 641489841650000,641489841650016 --project-id 1 \
#     --network datagov-4410_datagov-net
#
# 多项目（每个域不同项目）：
#   ./ensure_sync_read_bridge.sh ... --projects-file ./sync-projects.json
#   # 文件内容：{"641489841650000": 1, "641489841650016": 2}
set -euo pipefail

DOCKER_HOST_VALUE="unix:///var/run/docker.sock"
ENGINE_CONTAINER="datagov-fusion-sync-api"
PLATFORM_URL="http://127.0.0.1:3000"
SOCKET_DIR=""
PROJECTS_FILE=""
DOMAINS=""
PROJECT_ID=""
NETWORK="datagov-4410_datagov-net"
NAME="datagov-fusion-sync-read-bridge"
IMAGE=""

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --docker-host) DOCKER_HOST_VALUE="$2"; shift 2 ;;
    --engine-container) ENGINE_CONTAINER="$2"; shift 2 ;;
    --platform-url) PLATFORM_URL="$2"; shift 2 ;;
    --socket-dir) SOCKET_DIR="$2"; shift 2 ;;
    --projects-file) PROJECTS_FILE="$2"; shift 2 ;;
    --domains) DOMAINS="$2"; shift 2 ;;
    --project-id) PROJECT_ID="$2"; shift 2 ;;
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

docker_cmd() { DOCKER_HOST="$DOCKER_HOST_VALUE" docker "$@"; }

work_dir="$(mktemp -d)"
trap 'rm -rf "$work_dir"' EXIT
mapping_file="$work_dir/projects.json"
engine_env="$work_dir/engine.env"

if [[ -n "$PROJECTS_FILE" ]]; then
  cp "$PROJECTS_FILE" "$mapping_file"
elif [[ -n "$DOMAINS" && -n "$PROJECT_ID" ]]; then
  python3 - "$DOMAINS" "$PROJECT_ID" > "$mapping_file" <<'PY'
import json, sys
domains = [d.strip() for d in sys.argv[1].split(',') if d.strip()]
project = int(sys.argv[2])
if not domains:
    raise SystemExit('no domains given')
print(json.dumps({d: project for d in domains}, ensure_ascii=False))
PY
else
  echo "provide either --projects-file or both --domains and --project-id" >&2
  exit 2
fi

python3 - "$mapping_file" <<'PY'
import json, sys
data = json.load(open(sys.argv[1]))
if not isinstance(data, dict) or not data:
    raise SystemExit('projects mapping must be a non-empty JSON object')
values = list(data.values())
if any(not str(d).isdecimal() for d in data):
    raise SystemExit('domain ids must be decimal strings')
if any(type(v) is not int or v < 1 for v in values):
    raise SystemExit('project ids must be positive integers')
print(', '.join(f'{d}->{v}' for d, v in data.items()))
PY

if [[ -z "$IMAGE" ]]; then
  IMAGE="$(docker_cmd inspect "$ENGINE_CONTAINER" --format '{{.Config.Image}}')"
fi
token="$(docker_cmd exec "$ENGINE_CONTAINER" sh -c 'echo "$DATA_SYNC_INTERNAL_TOKEN"')"
if [[ -z "$token" ]]; then
  echo "engine container has no DATA_SYNC_INTERNAL_TOKEN" >&2
  exit 3
fi
printf 'DATA_SYNC_INTERNAL_TOKEN=%s\n' "$token" > "$engine_env"

mkdir -p "$SOCKET_DIR"
rm -f "$SOCKET_DIR/read.sock"

docker_cmd rm -f "$NAME" >/dev/null 2>&1 || true
docker_cmd run -d \
  --name "$NAME" \
  --network "$NETWORK" \
  --restart unless-stopped \
  -v "$SCRIPT_DIR/serve_sync_read.py:/app/serve_sync_read.py:ro" \
  -v "$SCRIPT_DIR/sync_read_port.py:/app/sync_read_port.py:ro" \
  -v "$mapping_file:/projects.json:ro" \
  -v "$engine_env:/engine.env:ro" \
  -v "$SOCKET_DIR:/ipc" \
  --entrypoint python3 \
  "$IMAGE" /app/serve_sync_read.py \
  --engine "http://${ENGINE_CONTAINER}:19081" \
  --platform "$PLATFORM_URL" \
  --projects /projects.json \
  --engine-env /engine.env \
  --socket /ipc/read.sock >/dev/null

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
