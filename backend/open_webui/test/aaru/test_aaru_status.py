import asyncio
import datetime
import importlib.util
import json
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

module_path = Path(__file__).resolve().parents[2] / 'routers' / 'aaru_status.py'
spec = importlib.util.spec_from_file_location('aaru_status_under_test', module_path)
module = importlib.util.module_from_spec(spec)
assert spec.loader is not None
spec.loader.exec_module(module)


async def _db_ok() -> None:
    return None


async def _db_fail() -> None:
    raise RuntimeError('database unavailable')


def _probe_up_for(up_urls):
    async def probe(url, key):
        return url in up_urls

    return probe


def test_all_up():
    connections = [('https://one.example', 'key-one'), ('https://two.example', 'key-two')]
    result = asyncio.run(
        module.build_status(
            connections,
            _probe_up_for({'https://one.example', 'https://two.example'}),
            _db_ok,
        )
    )
    assert result['overall'] == 'operational'
    assert result['components'] == [
        {'id': 'web', 'label': 'Web app', 'status': 'operational'},
        {'id': 'models', 'label': 'Models', 'status': 'operational'},
    ]


def test_one_of_two_down_is_degraded():
    connections = [('https://one.example', 'key-one'), ('https://two.example', 'key-two')]
    result = asyncio.run(module.build_status(connections, _probe_up_for({'https://one.example'}), _db_ok))
    assert result['overall'] == 'degraded'
    assert result['components'][0]['status'] == 'operational'
    assert result['components'][1] == {'id': 'models', 'label': 'Models', 'status': 'degraded'}


def test_all_down_is_outage():
    connections = [('https://one.example', 'key-one'), ('https://two.example', 'key-two')]
    result = asyncio.run(module.build_status(connections, _probe_up_for(set()), _db_ok))
    assert result['overall'] == 'outage'
    assert result['components'][1]['status'] == 'outage'


def test_probe_raising_counts_as_down():
    async def probe(url, key):
        if url == 'https://bad.example':
            raise RuntimeError('probe failed')
        return True

    connections = [('https://good.example', 'key-good'), ('https://bad.example', 'key-bad')]
    result = asyncio.run(module.build_status(connections, probe, _db_ok))
    assert result['overall'] == 'degraded'
    assert result['components'][1]['status'] == 'degraded'


def test_no_connections_only_web_component():
    result = asyncio.run(module.build_status([], _probe_up_for(set()), _db_ok))
    assert result['overall'] == 'operational'
    assert result['components'] == [{'id': 'web', 'label': 'Web app', 'status': 'operational'}]


def test_db_ping_raising_makes_web_degraded():
    connections = [('https://one.example', 'key-one')]
    result = asyncio.run(module.build_status(connections, _probe_up_for({'https://one.example'}), _db_fail))
    assert result['overall'] == 'degraded'
    assert result['components'][0] == {'id': 'web', 'label': 'Web app', 'status': 'degraded'}
    assert result['components'][1]['status'] == 'operational'


def test_result_has_exact_keys_and_leaks_nothing():
    url = 'https://hidden-gateway.example'
    key = 'must-not-appear'
    result = asyncio.run(module.build_status([(url, key)], _probe_up_for({url}), _db_ok))
    assert set(result.keys()) == {'overall', 'updated_at', 'components'}
    for component in result['components']:
        assert set(component.keys()) == {'id', 'label', 'status'}
    serialized = json.dumps(result)
    assert url not in serialized
    assert key not in serialized


def test_updated_at_ends_with_z_and_parses():
    result = asyncio.run(module.build_status([], _probe_up_for(set()), _db_ok))
    assert result['updated_at'].endswith('Z')
    assert '.' not in result['updated_at']
    parsed = datetime.datetime.fromisoformat(result['updated_at'].replace('Z', '+00:00'))
    assert parsed.tzinfo is not None
    assert parsed.microsecond == 0


def test_cache_concurrent_get_builds_once():
    async def scenario():
        calls = []

        async def fake_build():
            calls.append(1)
            await asyncio.sleep(0.01)
            return {'overall': 'operational'}

        cache = module.StatusCache(fake_build, ttl=15)
        results = await asyncio.gather(*[cache.get() for _ in range(20)])
        assert len(calls) == 1
        assert all(result is results[0] for result in results)

    asyncio.run(scenario())


def test_cache_rebuilds_after_ttl_with_fake_clock():
    async def scenario():
        now = [1000.0]
        calls = []

        async def fake_build():
            calls.append(1)
            return {'build_number': len(calls)}

        cache = module.StatusCache(fake_build, ttl=10, clock=lambda: now[0])
        first = await cache.get()
        assert first == {'build_number': 1}
        assert await cache.get() is first
        assert len(calls) == 1
        now[0] += 11.0
        second = await cache.get()
        assert second == {'build_number': 2}
        assert len(calls) == 2

    asyncio.run(scenario())


def test_cache_failed_build_is_not_cached():
    async def scenario():
        calls = []

        async def fake_build():
            calls.append(1)
            if len(calls) == 1:
                raise RuntimeError('build failed')
            return {'build_number': 2}

        cache = module.StatusCache(fake_build, ttl=15)
        with pytest.raises(RuntimeError):
            await cache.get()
        result = await cache.get()
        assert result == {'build_number': 2}
        assert len(calls) == 2
        assert await cache.get() is result

    asyncio.run(scenario())


def test_http_status_endpoint():
    async def fake_build():
        return {
            'overall': 'operational',
            'updated_at': '2024-01-02T03:04:05Z',
            'components': [{'id': 'web', 'label': 'Web app', 'status': 'operational'}],
        }

    original_cache = module._cache
    try:
        module._cache = module.StatusCache(fake_build)
        app = FastAPI()
        app.include_router(module.router, prefix='/api/status')
        with TestClient(app) as client:
            response = client.get('/api/status')
        assert response.status_code == 200
        assert response.headers['cache-control'] == f'public, max-age={module.CACHE_SECONDS}'
        assert response.json() == {
            'overall': 'operational',
            'updated_at': '2024-01-02T03:04:05Z',
            'components': [{'id': 'web', 'label': 'Web app', 'status': 'operational'}],
        }
    finally:
        module._cache = original_cache
