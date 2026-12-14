-- 让「数据治理」成为所有域可见的平台应用（幂等）
--
-- 背景：平台的应用可见性由 object_policy_grant 的 ENTRY 授权决定，产品应用默认只对
-- 安装域授权。把应用标记为 native 并把条目授权补到每个域后，它就和仪表盘/对象浏览器
-- 一样对所有域可见；数据隔离仍由治理侧「域 -> 项目」绑定保证。
--
-- 用法（平台 PostgreSQL）：
--   psql -U ontoplato -d ontoplato_engine -f ensure_datagov_app.sql
-- 新域创建后重跑一次即可。

BEGIN;

UPDATE sys_application
SET kind = 'product', domain_id = NULL,
    entry_path = '/applications/app-datagov-workbench',
    entry = jsonb_set(entry::jsonb, '{path}', '"/applications/app-datagov-workbench"'::jsonb)::json,
    panel_uses = jsonb_set(
        jsonb_set(
            jsonb_set(panel_uses::jsonb, '{0,path}', '"/applications/app-datagov-workbench"'::jsonb),
            '{0,id}', '"datagov-workbench-main"'::jsonb),
        '{0,pageKey}', '"datagov-workbench-main"'::jsonb)::json
WHERE id = 'app-datagov-workbench';

-- 面板 use 的 id/pageKey 必须是 <panelId>-main，否则面板入口解析不到
DELETE FROM object_policy_grant WHERE target_key = 'app-datagov-workbench/datagov-overview';

-- 以每个域已授权的 home 条目为模板，取该域的成员策略
INSERT INTO object_policy_grant(domain_id, policy_id, target_kind, target_key, verb, scope)
SELECT domain_id, policy_id, 'ENTRY', 'app-datagov-workbench/datagov-workbench-main', 'ENTER', 'null'::jsonb
FROM object_policy_grant
WHERE target_key = 'home/home'
ON CONFLICT DO NOTHING;

INSERT INTO object_policy_grant(domain_id, policy_id, target_kind, target_key, verb, scope)
SELECT domain_id, policy_id, 'PANEL', 'datagov-workbench', 'USE', 'null'::jsonb
FROM object_policy_grant
WHERE target_key = 'home/home'
ON CONFLICT DO NOTHING;

COMMIT;
