"""Narrow, read-only sync port for the isolated fusion deployment."""
import json
import re
import urllib.error
import urllib.request
from urllib.parse import urlencode

APP_USES = '/api/data-query/platform/applications/app-datagov-workbench/panel-uses'
GOVERNANCE_PROJECTS = '/api/v1/platform/projects'
ENGINE_RELEASES = '/api/v1/application/releases'


class Refused(Exception):
    def __init__(self, status):
        self.status = status


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        return None


def transport(origin, path, headers, method='GET'):
    try:
        req = urllib.request.Request(origin + path, headers=headers, method=method)
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
        with opener.open(req, timeout=8) as response:
            content = response.read(2_000_001)
            if len(content) > 2_000_000:
                raise Refused(502)
            return json.loads(content)
    except urllib.error.HTTPError as exc:
        if 'X-Data-Sync-Token' in headers and exc.code == 404:
            raise Refused(404) from None
        raise Refused(403 if exc.code in (401, 403, 404) and 'tk' in headers else 502) from None
    except (OSError, ValueError):
        raise Refused(502) from None


def authorized_project(tk, platform, governance, internal_token, projects, io, requested=None):
    """Resolve the governance project the platform reader may read.

    No static domain map: the governance backend answers which projects the platform subject
    (domain:user) is a member of, and only that set is readable. A caller-supplied project is
    honoured only when it is in the set; otherwise a single-project membership is used and a
    multi-project membership requires the caller to name one.
    """
    if not isinstance(tk, str) or not 1 <= len(tk) <= 2048 or re.search(r'\s', tk):
        raise Refused(401)
    headers = {'tk': tk}
    auth = io(platform, '/api/auth/verify', headers, 'POST')
    identity = auth.get('data') or {}
    if auth.get('success') is not True or not identity.get('id') or identity.get('enable') is False:
        raise Refused(401)
    access = io(platform, APP_USES, headers)
    if access.get('success') is not True:
        raise Refused(403)
    domain = str(identity.get('domainId') or '')
    subject = f"{domain}:{identity.get('id')}"
    if not domain or not internal_token:
        raise Refused(403)
    response = io(governance, GOVERNANCE_PROJECTS + '?' + urlencode({'subject': subject}),
                  {'X-Data-Sync-Token': internal_token})
    allowed = [int(value) for value in (response.get('project_ids') or []) if type(value) is int or str(value).isdigit()]
    if requested is not None:
        if int(requested) not in allowed:
            raise Refused(403)
        return int(requested)
    default = response.get('default_project_id')
    if type(default) is int and default in allowed:
        return default
    if projects:
        # 兼容旧部署的显式覆盖；仅在成员集合内生效。
        mapped = projects.get(domain)
        if type(mapped) is int and mapped in allowed:
            return mapped
    if allowed:
        return min(allowed)
    raise Refused(403)


BATCH_FIELDS = ('id', 'batch_code', 'name', 'status', 'progress_percent', 'created_at', 'updated_at')


def public_fields(row, fields):
    if not isinstance(row, dict):
        raise Refused(502)
    return {k: row[k] for k in fields if k in row and (row[k] is None or type(row[k]) in (str, int, float))}


def read_releases(*, tk, platform, governance, internal_token, engine, engine_token, projects=None, page=1, requested=None, io=transport):
    if type(page) is not int or not 1 <= page <= 100:
        raise Refused(400)
    project = authorized_project(tk, platform, governance, internal_token, projects, io, requested)
    result = io(engine, ENGINE_RELEASES + '?' + urlencode({'project_id': project, 'page': page, 'page_size': 20}),
                {'X-Data-Sync-Token': engine_token})
    rows = result.get('data') or {}
    if not isinstance(rows.get('items'), list) or type(rows.get('total')) is not int:
        raise Refused(502)
    return {'items': [public_fields(row, BATCH_FIELDS) for row in rows['items']], 'total': rows['total']}


def read_release(*, tk, platform, governance, internal_token, engine, engine_token, projects=None, batch_id, requested=None, io=transport):
    if type(batch_id) is not int or not 1 <= batch_id < 2**63:
        raise Refused(400)
    project = authorized_project(tk, platform, governance, internal_token, projects, io, requested)
    result = io(engine, f'{ENGINE_RELEASES}/{batch_id}?' + urlencode({'project_id': project}),
                {'X-Data-Sync-Token': engine_token})
    data = result.get('data')
    if not isinstance(data, dict) or data.get('id') != batch_id or data.get('project_id') != project:
        raise Refused(502)
    output = public_fields(data, BATCH_FIELDS)
    # Do not return logs, artifacts, arbitrary error text, target configs or result payloads.
    task_fields = ('id', 'status', 'progress_percent', 'started_at', 'completed_at', 'created_at', 'updated_at')
    result_fields = ('id', 'task_id', 'status', 'created_at', 'updated_at')
    for key, fields in (('tasks', task_fields), ('results', result_fields)):
        rows = data.get(key)
        if not isinstance(rows, list):
            raise Refused(502)
        output[key] = [public_fields(row, fields) for row in rows]
        if key == 'results':
            for receipt, row in zip(output[key], rows):
                success = row.get('success')
                if type(success) is bool or (type(success) is int and success in (0, 1)):
                    receipt['success'] = bool(success)
    return output
