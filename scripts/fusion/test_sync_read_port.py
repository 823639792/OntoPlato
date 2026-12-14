import unittest
from sync_read_port import APP_USES, GOVERNANCE_PROJECTS, Refused, read_release, read_releases


class PortTest(unittest.TestCase):
    def invoke(self, domain='A', access=True, projects=None, requested=None):
        calls = []

        def io(origin, path, headers, method='GET'):
            calls.append((origin, path, headers, method))
            if path == '/api/auth/verify':
                return {'success': True, 'data': {'id': 'user', 'domainId': domain}}
            if path == APP_USES:
                return {'success': access}
            if path.startswith(GOVERNANCE_PROJECTS):
                return {'project_ids': [17] if projects is None else projects}
            return {'data': {'total': 1, 'items': [{'id': 3, 'status': 'draft', 'secret': 'ignored', 'name': 'batch'}]}}

        args = dict(tk='platform-session', platform='platform', governance='governance',
                    internal_token='inner-secret', engine='engine', engine_token='engine-secret',
                    projects={}, requested=requested, io=io)
        return args, calls

    def test_bound_to_verified_domain_and_narrow_output(self):
        args, calls = self.invoke()
        self.assertEqual(read_releases(**args), {'total': 1, 'items': [{'id': 3, 'status': 'draft', 'name': 'batch'}]})
        self.assertEqual(calls[-1], ('engine', '/api/v1/application/releases?project_id=17&page=1&page_size=20', {'X-Data-Sync-Token': 'engine-secret'}, 'GET'))
        self.assertEqual(calls[2], ('governance', GOVERNANCE_PROJECTS + '?subject=A%3Auser',
                                    {'X-Data-Sync-Token': 'inner-secret'}, 'GET'))
        self.assertTrue(all(c[2] == {'tk': 'platform-session'} for c in calls[:2]))

    def test_unmapped_or_unadmitted_never_reaches_engine(self):
        for args, calls in (self.invoke(projects=[]), self.invoke(access=False)):
            with self.assertRaises(Refused) as error:
                read_releases(**args)
            self.assertEqual(error.exception.status, 403)
            self.assertTrue(all(c[0] != 'engine' for c in calls))

    def test_requested_project_must_be_a_membership(self):
        args, _calls = self.invoke(projects=[17, 18])
        args['requested'] = 18
        self.assertEqual(read_releases(**args)['total'], 1)
        args['requested'] = 19
        with self.assertRaises(Refused) as error:
            read_releases(**args)
        self.assertEqual(error.exception.status, 403)

    def test_detail_checks_project_and_omits_private_payloads(self):
        args, calls = self.invoke()
        original = args['io']
        row = {'id': 3, 'project_id': 17, 'status': 'draft', 'logs': ['private'],
               'tasks': [{'id': 9, 'status': 'queued', 'payload': 'private'}],
               'results': [{'id': 5, 'task_id': 9, 'success': False, 'summary': {'source': 'private'}},
                           {'id': 6, 'task_id': 10, 'success': 1, 'verification_summary': {'dsn': 'private'}},
                           {'id': 7, 'task_id': 11, 'success': 'false'},
                           {'id': 8, 'task_id': 12, 'success': 0}]}

        def io(origin, path, headers, method='GET'):
            if origin != 'engine':
                return original(origin, path, headers, method)
            self.assertEqual(path, '/api/v1/application/releases/3?project_id=17')
            return {'data': row}

        args['io'] = io
        self.assertEqual(read_release(**args, batch_id=3), {'id': 3, 'status': 'draft',
                         'tasks': [{'id': 9, 'status': 'queued'}], 'results': [
                             {'id': 5, 'task_id': 9, 'success': False},
                             {'id': 6, 'task_id': 10, 'success': True},
                             {'id': 7, 'task_id': 11},
                             {'id': 8, 'task_id': 12, 'success': False},
                         ]})
        row['project_id'] = 18
        with self.assertRaises(Refused) as error:
            read_release(**args, batch_id=3)
        self.assertEqual(error.exception.status, 502)
