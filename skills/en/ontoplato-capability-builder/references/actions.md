# Saving, trialing, and publishing Actions outside generation sessions

Use this skill's script `node <this-skill>/scripts/capability.mjs action <command>` and stop at the requested stage:

1. **Save the draft**: `action save @action.json`. Omit `id` to create; pass `id` to change an existing draft. Check the exact write helper signatures with `action context` first.
2. **Sandbox trial**: `action trial <id> --sample @sample.json --parameters '{"org_id":"e2e-org-1","name":"New name"}'`; the command exits non-zero when `passed` is `false`.
3. **Publish**. Use `action publish <id>` for a requested release. Use `action retire <id>` only for a requested retirement, preserving history.

## Choose the trial data

Include every class read or written in `sample.objDatas` using its technical name. Supply matching inputs in `parameters`. For an existing object include the target key, relevant preconditions and records expected to change. For creation omit `target` but include sample rows for the destination class to establish its sandbox table. Format timestamps as `yyyy-MM-dd HH:mm:ss`. Omit the sample only for pure computation without reads or writes.

Use `action get <id>` for explanation, trial and publication status. The platform derives the write scope. If it misses a write, check the code and `explanationError` and use `action re-explain --id <id>` as needed. A fresh explanation cannot change the frozen live scope. Create, trial and publish a new Action to change the write scope.

Definition: write `name`, `description`, and an embedded `function` at the top level. An Action that changes an existing object writes `target: {className, keyParameter}` (`keyParameter` names a `TYPE_STRING` parameter declared in `function.parameters`); an Action that creates objects omits `target`. `function.operation` is `OPERATION_WRITE`; write the package as in "Authoring function packages" above, with paths without the `outputs/` prefix, reading inputs from `query_runtime.parameters`. For an Action that drives a Praxis workflow, read `references/praxis-helpers.md` in the `ontoplato-workflow-admin` skill first; never put the platform-injected `ONTOMATO_CALLER_TK` into parameters, logs, ontology objects, or return values.

Complete example (replace class and field names with the real names `schema` returns):

```json
{
  "name": "update_org_name",
  "description": "Rename an organization by key",
  "target": {
    "className": "org",
    "keyParameter": "org_id"
  },
  "function": {
    "name": "update_org_name_fn",
    "description": "Update the organization name",
    "operation": "OPERATION_WRITE",
    "parameters": [
      {
        "name": "org_id",
        "type": "TYPE_STRING",
        "description": "Organization key"
      },
      {
        "name": "name",
        "type": "TYPE_STRING",
        "description": "New organization name"
      }
    ],
    "files": [
      {
        "path": "main.py",
        "content": "# ontomato-python:2\nfrom query_runtime import parameters, update\n\nupdate(\"org\", {\"name\": parameters[\"name\"]}, {\"field\": \"id\", \"operator\": \"=\", \"value\": parameters[\"org_id\"]})\nprint(\"updated\", parameters[\"org_id\"])\n"
      }
    ]
  }
}
```

The trial sample (`--sample`) holds sample rows per class for the sandbox; a vector sample item is `{className, objectId, attrName, text}`:

```json
{
  "objDatas": [
    {
      "className": "org",
      "rows": [
        {
          "id": "e2e-org-1",
          "name": "Sample org"
        }
      ]
    }
  ],
  "relDatas": [],
  "vectorDatas": []
}
```
