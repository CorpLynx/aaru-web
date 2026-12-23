# AARU: public service status (CorpLynx/aaru design/specs/live-data-api.md).
import asyncio
import datetime
import time

import aiohttp
from fastapi import APIRouter, Response

CACHE_SECONDS = 15
PROBE_TIMEOUT_SECONDS = 3


async def probe_gateway(url: str, key: str) -> bool:
    from open_webui.env import AIOHTTP_CLIENT_SESSION_SSL

    endpoint = url.rstrip('/') + '/models'
    headers = {'Authorization': f'Bearer {key}'} if key else {}
    try:
        async with aiohttp.ClientSession(
            timeout=aiohttp.ClientTimeout(total=PROBE_TIMEOUT_SECONDS), trust_env=True
        ) as session:
            async with session.get(
                endpoint, headers=headers, allow_redirects=False, ssl=AIOHTTP_CLIENT_SESSION_SSL
            ) as response:
                return 200 <= response.status < 300
    except (aiohttp.ClientError, asyncio.TimeoutError, ValueError):
        return False


async def load_connections() -> list[tuple[str, str]]:
    from open_webui.routers.openai import get_openai_runtime_config

    enabled, urls, keys, configs = await get_openai_runtime_config()
    if not enabled:
        return []
    connections: list[tuple[str, str]] = []
    configs = configs or {}
    keys = keys or []
    for idx, url in enumerate(urls):
        if not url:
            continue
        config = configs.get(str(idx), configs.get(url, {})) or {}
        if config.get('enable', True) is False:
            continue
        key = keys[idx] if idx < len(keys) else ''
        connections.append((url, key))
    return connections


async def build_status(connections, probe, db_ping) -> dict:
    connections = list(connections)
    try:
        await asyncio.wait_for(db_ping(), timeout=PROBE_TIMEOUT_SECONDS)
        web_status = 'operational'
    except Exception:
        web_status = 'degraded'

    components = [{'id': 'web', 'label': 'Web app', 'status': web_status}]

    if connections:
        results = await asyncio.gather(*[probe(url, key) for url, key in connections], return_exceptions=True)
        up_count = sum(1 for result in results if not isinstance(result, BaseException) and result)
        if up_count == len(connections):
            models_status = 'operational'
        elif up_count > 0:
            models_status = 'degraded'
        else:
            models_status = 'outage'
        components.append({'id': 'models', 'label': 'Models', 'status': models_status})

    status_rank = {'operational': 0, 'degraded': 1, 'outage': 2}
    overall = max((component['status'] for component in components), key=lambda status: status_rank[status])
    updated_at = datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    return {'overall': overall, 'updated_at': updated_at, 'components': components}


class StatusCache:
    def __init__(self, build, ttl=CACHE_SECONDS, clock=time.monotonic):
        self._build = build
        self._ttl = ttl
        self._clock = clock
        self._lock = asyncio.Lock()
        self._cached = None
        self._cached_at = 0.0
        self._has_cached = False

    async def get(self) -> dict:
        if self._has_cached and (self._clock() - self._cached_at < self._ttl):
            return self._cached
        async with self._lock:
            if self._has_cached and (self._clock() - self._cached_at < self._ttl):
                return self._cached
            result = await self._build()
            self._cached = result
            self._cached_at = self._clock()
            self._has_cached = True
            return result


async def _build_live() -> dict:
    try:
        connections = await load_connections()
    except Exception:

        async def failed_db_ping():
            raise RuntimeError('database unavailable')

        return await build_status([], probe_gateway, failed_db_ping)

    from open_webui.main import async_db_ping

    return await build_status(connections, probe_gateway, async_db_ping)


_cache = StatusCache(_build_live)
router = APIRouter()


@router.get('')
async def get_status(response: Response):
    response.headers['Cache-Control'] = f'public, max-age={CACHE_SECONDS}'
    return await _cache.get()
