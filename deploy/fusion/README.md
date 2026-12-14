# 融合部署运行期设施

把「平台 + 治理 + 同步引擎」之间**每个环境都要有、但又不该写死环境值**的运行期设施收在一处：

| 设施 | 作用 | 没有它的后果 |
|---|---|---|
| 模型投影（`sync_platform_models.sh` + cron） | 读平台 `agent_runtime.model_settings`，投影到治理侧通用/轻量模型 | 对话报“无可用 LLM 配置” |
| 发布 worker（`ensure_sync_worker.sh`） | 消费 ReleaseBatch | 批次永远停在 `running` |
| 只读桥接（`ensure_sync_read_bridge.sh`） | 平台 → 同步引擎的只读读取 | 数据同步页显示 0 条记录 |

以上全部幂等，重复执行安全。

## 安装

```bash
cd deploy/fusion
cp fusion.env.example fusion.env
vi fusion.env          # 填平台/治理地址、容器名、网络、socket 目录、平台 PG
sudo ./install_fusion_ops.sh --env ./fusion.env --dry-run
sudo ./install_fusion_ops.sh --env ./fusion.env
```

安装器会：

1. 把运维脚本复制到 `OPS_DIR`；
2. 按 `MODEL_SYNC_CRON` 写 `/etc/cron.d/ontoplato-model-sync`；
3. 幂等拉起 worker 与桥接；
4. 配了 `VERIFY_TK` 时自检同步记录读取。

## 不在这里的部署项

以下仍由 compose/环境文件负责，因为它们是环境资产而不是脚本：

- 镜像版本：`EXECUTION_WORKER_IMAGE` 必须与后端同版本；
- 执行器需要与后端相同的 `PLATFORM_MEMBERS_URL` / `PLATFORM_ASSERTION_SECRET` / `REDIS_URL`；
- 同步引擎需要 `DATA_SYNC_SOURCE_DATABASE_URL`（由 worker 脚本从后端 `DATABASE_URL` 派生）；
- 平台侧：数据源属于平台域配置，同步目标由用户在「数据同步 → 概览」里自行添加，均不由本安装器预置。

## 两个 Docker daemon 的现场

平台栈与治理栈可能跑在不同 daemon：`DOCKER_HOST_VALUE` 给治理栈，`DOCKER_CLI` 指向能访问平台库的 docker 包装脚本（安装器在两者一致时会自动生成一个）。

## 验收

```bash
# worker / 桥接
docker ps | grep -E 'sync-worker|sync-read-bridge'
# 模型投影
tail -n 5 "$OPS_DIR/logs/model-sync.log"
# 同步记录
curl -H "tk: <平台会话>" "$PLATFORM_URL/api/datagov-sync/releases?page=1"
```
