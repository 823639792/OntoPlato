# 融合部署运行期设施

把「平台 + 治理 + 同步引擎」之间**每个环境都要有、但又不该写死环境值**的运行期设施收在一处：

| 设施 | 作用 | 没有它的后果 |
|---|---|---|
| 模型投影（`sync_platform_models.sh` + cron） | 读平台 `agent_runtime.model_settings`，投影到治理侧通用/轻量模型 | 对话报“无可用 LLM 配置” |
| 发布 worker（`ensure_sync_worker.sh`） | 消费 ReleaseBatch | 批次永远停在 `running` |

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
3. 幂等拉起发布 worker；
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
# worker
docker ps | grep sync-worker
# 模型投影
tail -n 5 "$OPS_DIR/logs/model-sync.log"
```


## 数据治理作为平台应用

`ensure_datagov_app.sql` 把「数据治理」登记为 **product** 平台应用，并把条目、面板定义和授权补到每个域。
平台按域授权应用可见性、按域存面板定义，所以**新域创建后要重跑一次**该脚本；数据隔离仍由治理侧
`config.platform_domain_id` 与项目绑定保证。

## 同步引擎（只有宿主模式）

同步引擎不再支持 offline 独立模式，部署即融合模式：

```bash
cp deploy/fusion/sync-engine.env.example /opt/fusion/sync-engine.env
# 填写镜像、网络、内部令牌、DataSync 数据库连接
deploy/fusion/install_sync_engine.sh --env-file /opt/fusion/sync-engine.env
```

- `MAIN_BACKEND_API_BASE` 指向数据治理后端（默认 `http://backend:8080/api/v1`），发布时实时取血缘/语义上下文；
- 不再需要、也不接受 `DATA_SYNC_CONTEXT_MODE=offline`；
- 重复执行脚本会原地重建 api/worker，保留数据库与卷，不会丢配置。

