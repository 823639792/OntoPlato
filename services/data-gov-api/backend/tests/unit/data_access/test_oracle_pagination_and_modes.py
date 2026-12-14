"""Oracle 11.2 兼容：ROWNUM 分页、Thin/Thick 双模式、连接报错翻译。"""
from unittest.mock import AsyncMock, Mock

import pytest

from app.api.data_access.core_routes.connectors import _connection_failure_message
from services.connectors.oracle import OracleConnector


def _connector() -> OracleConnector:
    return OracleConnector({
        'host': '202.194.14.34', 'port': 1521, 'database': 'orcl',
        'username': 'YNZNWD', 'password': 'secret',
    })


def test_paginated_sql_never_uses_12c_fetch_clause():
    """11.2 不认 OFFSET/FETCH NEXT，两种偏移都必须退化成 ROWNUM。"""
    first, params = OracleConnector._paginated_sql('SELECT * FROM "T"', 0, 10)
    assert 'ROWNUM' in first and 'OFFSET' not in first and 'FETCH' not in first
    assert params == {'lim': 10}

    later, params = OracleConnector._paginated_sql('SELECT * FROM "T" ORDER BY ID', 20, 10)
    assert 'ROWNUM' in later and 'OFFSET' not in later and 'FETCH' not in later
    assert 'rn > :start_rn' in later
    assert params == {'start_rn': 20, 'end_rn': 30}


class _Cursor:
    description = [('ID',), ('NAME',), ('RN',)]

    def __init__(self, rows):
        self.executed = None
        self._rows = rows
        self.execute = AsyncMock(return_value=None)
        self.fetchmany = AsyncMock(return_value=rows)

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


class _Pool:
    def __init__(self, cursor):
        self._cursor = cursor
        conn = Mock()
        conn.cursor.return_value = cursor
        acquire = Mock()
        acquire.__aenter__ = AsyncMock(return_value=conn)
        acquire.__aexit__ = AsyncMock(return_value=None)
        self.acquire = Mock(return_value=acquire)


@pytest.mark.asyncio
async def test_preview_drops_helper_row_number_and_pages_with_rownum(monkeypatch):
    connector = _connector()
    cursor = _Cursor([(1, '甲', 21)])
    monkeypatch.setattr(connector, '_get_pool', AsyncMock(return_value=_Pool(cursor)))
    monkeypatch.setattr('oracledb.is_thin_mode', lambda: True)

    rows = await connector.preview_data('ORDERS', limit=10, offset=20)

    assert rows == [{'ID': 1, 'NAME': '甲'}]
    sql = cursor.execute.await_args.args[0]
    assert 'ROWNUM' in sql and 'rn > :start_rn' in sql
    assert cursor.execute.await_args.args[1] == {'start_rn': 20, 'end_rn': 30}


@pytest.mark.asyncio
async def test_thick_mode_runs_synchronously_in_thread(monkeypatch):
    """Thick 模式不能用 asyncio API，必须走同步池 + to_thread。"""
    connector = _connector()
    monkeypatch.setattr('oracledb.is_thin_mode', lambda: False)

    calls = {}

    def _sync_query_rows(query, params, limit, drop_row_number):
        calls['query'] = query
        return [{'ID': 1}]

    monkeypatch.setattr(connector, '_sync_query_rows', _sync_query_rows)
    connector._get_pool = AsyncMock(side_effect=AssertionError('Thick 模式不应创建异步池'))

    rows = await connector.preview_data('ORDERS', limit=5)

    assert rows == [{'ID': 1}]
    assert 'ROWNUM' in calls['query']


@pytest.mark.parametrize('raw,expected', [
    ('DPY-6005: cannot connect to database (CONNECTION_ID=x). DPY-3010: connections to this database server version are not supported',
     '该 Oracle 版本低于直连（Thin）驱动支持范围，需要启用 Oracle 客户端兼容模式后重试。'),
    ('ORA-12505: TNS:listener does not currently know of SID given in connect descriptor',
     '监听器不认识该服务名：请确认「数据库」填的是服务名，或改用 SID 连接方式。'),
    ('ORA-01017: invalid username/password; logon denied', '用户名或密码错误。'),
])
def test_oracle_connection_errors_become_actionable(raw, expected):
    assert _connection_failure_message('oracle', RuntimeError(raw)) == expected


def test_unknown_error_keeps_raw_text():
    assert _connection_failure_message('oracle', RuntimeError('boom')) == 'boom'
    assert _connection_failure_message('postgresql', RuntimeError('boom')) == 'boom'
