# Fusion scripts

融合迁移的运行时与验收工具。这些脚本在隔离测试机上运行；**只有验收与部署脚本会长期保留**，一次性探针用完即删（见 `docs/zh/fusion/2026-12-09-fusion-design-notes.md` 第七节）。

| 脚本 | 用途 |
| --- | --- |
| `build_fusion_ui.sh` | 用本仓前端源码构建工作台界面（强制 `VITE_DATAGOV_SHELL=ontoplato`，并断言产物里有 `index.html`） |
| `deploy_fusion_preview.sh` | 启动只读预览：托管界面产物 + 同步界面，按同源代理业务 API |
| `serve_readonly_preview.py` | 只读预览服务：托管界面、代理业务 API、把同步界面挂到应用路径下 |
| `verify_fusion.sh` | 验收：平台、业务后端、平台会话、预览、旅程五项 |
| `check_175_journey.cjs` | 端到端旅程：应用画廊 → 三栏模块 → 同步页（只读）→ 知识交接 |
| `check_host_network.sh` | 部署前网络体检：防火墙兜底 REJECT、网络 internal、容器到宿主端口与外部库可达 |
| `check_sync_token.sh` | 部署自检：后端与同步引擎的 `DATA_SYNC_INTERNAL_TOKEN` 必须一致，否则同步接口整体 403（只比哈希，不打印明文） |
| `post_deploy.sh` | 部署收尾：模型投影 → 网络体检 → 可选验收（区分平台引擎与业务引擎） |
| `project_platform_model.py` | 从平台读默认模型、解封密钥、幂等写入治理侧通用/轻量配置 |
| `release_manifest.py` | 发布清单：版本、提交、镜像 id/digest、界面产物校验和、迁移脚本 |
| `build_release_bundle.sh` | 打离线发布包：清单 + 镜像 tar + 安装说明 + SHA256SUMS（`--skip-images` 可预演） |
| `serve_sync_read.py` / `sync_read_port.py` | 平台到发布引擎的只读桥（回环 HTTP / Unix socket），校验平台身份、域映射与应用准入 |
| `ensure_sync_worker.sh` | 幂等拉起同步引擎发布 worker（没有它 ReleaseBatch 永远停在 running） |
| `ensure_sync_read_bridge.sh` | 幂等拉起「平台 → 同步引擎」只读桥接，并校验域→项目映射；没有它数据同步页显示 0 条记录 |
| `check_sync_source.py` | 独立来源库的只读预检（原行视图、列类型、权限、关系函数） |
| `check_gallery_preview.cjs` | 画廊/面板冒烟检查（对着预览源） |
| `workbench-session-layer/` | 会话路由层的镜像构建上下文（平台侧 `/api/datagov-session`） |

## Panel registration

面板源码在 `applications/data-governance/panels/datagov-workbench/`。`panel.html` 保留占位符 `__DATAGOV_WORKBENCH_URL__`，注册时必须替换成实际地址，否则框架加载无效地址、面板停在加载态。**从源码注册**，不要通过改数据库补丁——历史上叠补丁把处理器嵌进了错误分支，静默破坏了中继。

## Requirements

Python 3.11（桥与预检不依赖第三方包），Node 20+ 与 Playwright/Chromium（浏览器检查）。环境相关的值（主机、凭据、会话夹具）通过环境变量或挂载文件传入，不入库。


## 同步页可见性（所有环境通用）

数据同步页读的是**桥接服务**，不是直接读同步引擎。部署后必须保证两件事，否则页面看起来“没有记录”：

1. **发布 worker 在跑**：只有 API 容器时，批次建出来但没人消费，状态永远 `running`。
2. **桥接能解析到项目**：桥接把平台身份（`域:用户`）交给治理后端 `/api/v1/platform/projects`，
   只读取该身份所属项目的批次。项目归属在治理项目 `config.platform_domain_id`，由平台首次访问自动开通时写入。

平台用户第一次打开工作台时，`/api/v1/platform/session?projectId=N` 会幂等创建治理项目 N（id 与平台项目一致），
因此新项目、新域不需要人工建项目和改映射。若某域已经安装应用但读不到记录，先查该项目的 `platform_domain_id`
是否等于当前域。

两个脚本都是幂等的，环境差异全部走参数：

```bash
# 发布 worker（镜像/环境从 API 容器继承，源库连接从后端 DATABASE_URL 派生）
./ensure_sync_worker.sh --docker-host unix:///var/run/docker.sock \
  --api-container data-sync-backend --backend-container backend \
  --network datagov-net

# 只读桥接（不再需要域映射）
./ensure_sync_read_bridge.sh --docker-host unix:///var/run/docker.sock \
  --engine-container data-sync-backend --platform-url http://platform:3000 \
  --socket-dir /var/lib/fusion/live-sync-ipc --network datagov-net
```

`post_deploy.sh` 已接入这两步：传 `--backend-container`、`--sync-project-id`、`--sync-domain`（可多次）触发 worker，
传 `--sync-socket-dir` 触发桥接；未传则跳过。**不要把任何测试机的域 id 写进脚本默认值。**
