import { describe, expect, it, vi, afterEach } from 'vitest';
import { describeStatus, fetchStatus, parseStatus, startStatusPolling } from './status';
import type { StatusResponse } from './status';

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

const sampleStatus: StatusResponse = {
	overall: 'operational',
	updated_at: '2026-12-23T10:00:00Z',
	components: [
		{ id: 'web', label: 'Web app', status: 'operational' },
		{ id: 'models', label: 'Models', status: 'operational' }
	]
};

describe('parseStatus', () => {
	it('parses a valid response and ignores extra fields', () => {
		const result = parseStatus({
			overall: 'degraded',
			updated_at: '2026-12-23T10:00:00Z',
			extra: true,
			components: [
				{ id: 'web', label: 'Web app', status: 'operational', extra: 1 },
				{ id: 'models', label: 'Models', status: 'degraded' }
			]
		});
		expect(result).toEqual({
			overall: 'degraded',
			updated_at: '2026-12-23T10:00:00Z',
			components: [
				{ id: 'web', label: 'Web app', status: 'operational' },
				{ id: 'models', label: 'Models', status: 'degraded' }
			]
		});
	});

	it('rejects non-object values and missing fields', () => {
		expect(parseStatus(null)).toBeNull();
		expect(parseStatus('operational')).toBeNull();
		expect(parseStatus(42)).toBeNull();
		expect(parseStatus({ updated_at: '2026-12-23T10:00:00Z', components: [] })).toBeNull();
		expect(parseStatus({ overall: 'operational', components: [] })).toBeNull();
		expect(parseStatus({ overall: 'operational', updated_at: '2026-12-23T10:00:00Z' })).toBeNull();
	});

	it('rejects unknown statuses and malformed components', () => {
		expect(parseStatus({ overall: 'unknown', updated_at: 'x', components: [] })).toBeNull();
		expect(
			parseStatus({
				overall: 'operational',
				updated_at: '2026-12-23T10:00:00Z',
				components: { id: 'web' }
			})
		).toBeNull();
		expect(
			parseStatus({
				overall: 'operational',
				updated_at: '2026-12-23T10:00:00Z',
				components: [{ id: 'models', label: 'Models', status: 'down' }]
			})
		).toBeNull();
		expect(
			parseStatus({
				overall: 'operational',
				updated_at: '2026-12-23T10:00:00Z',
				components: [{ id: 'web', status: 'operational' }]
			})
		).toBeNull();
		expect(
			parseStatus({
				overall: 'operational',
				updated_at: '2026-12-23T10:00:00Z',
				components: ['web']
			})
		).toBeNull();
	});
});

describe('describeStatus', () => {
	it('reports offline for null', () => {
		expect(describeStatus(null)).toEqual({
			label: 'Offline',
			detail: 'Server not reachable',
			tone: 'bad'
		});
	});

	it('warns when no models component is configured', () => {
		expect(
			describeStatus({
				overall: 'operational',
				updated_at: '2026-12-23T10:00:00Z',
				components: [{ id: 'web', label: 'Web app', status: 'operational' }]
			})
		).toEqual({ label: 'Online', detail: 'No models connected', tone: 'warn' });
	});

	it('reports ready when everything is operational', () => {
		expect(describeStatus(sampleStatus)).toEqual({
			label: 'Online',
			detail: 'Model gateway connected',
			tone: 'ok'
		});
	});

	it('reports models down when models are in outage', () => {
		expect(
			describeStatus({
				overall: 'outage',
				updated_at: '2026-12-23T10:00:00Z',
				components: [
					{ id: 'web', label: 'Web app', status: 'operational' },
					{ id: 'models', label: 'Models', status: 'outage' }
				]
			})
		).toEqual({ label: 'Models down', detail: 'Chat is unavailable', tone: 'bad' });
	});

	it('reports degraded for other partial failures', () => {
		expect(
			describeStatus({
				overall: 'degraded',
				updated_at: '2026-12-23T10:00:00Z',
				components: [
					{ id: 'web', label: 'Web app', status: 'operational' },
					{ id: 'models', label: 'Models', status: 'degraded' }
				]
			})
		).toEqual({
			label: 'Degraded',
			detail: 'Some services are slow or down',
			tone: 'warn'
		});
	});
});

describe('fetchStatus', () => {
	it('returns parsed status on an ok response', async () => {
		const fetcher = vi.fn(async () => ({
			ok: true,
			json: async () => sampleStatus
		}));
		const result = await fetchStatus('https://example.test', fetcher as unknown as typeof fetch);
		expect(result).toEqual(sampleStatus);
	});

	it('omits credentials and Authorization header', async () => {
		const fetcher = vi.fn(async () => ({
			ok: true,
			json: async () => sampleStatus
		}));
		await fetchStatus('https://example.test', fetcher as unknown as typeof fetch);
		expect(fetcher).toHaveBeenCalledTimes(1);
		const call = fetcher.mock.calls[0] as unknown as [string, RequestInit];
		expect(call[0]).toBe('https://example.test/api/status');
		expect(call[1].credentials).toBe('omit');
		expect(call[1].headers).toBeUndefined();
	});

	it('returns null on a non-ok response', async () => {
		const fetcher = vi.fn(async () => ({
			ok: false,
			status: 503,
			json: async () => sampleStatus
		}));
		const result = await fetchStatus('https://example.test', fetcher as unknown as typeof fetch);
		expect(result).toBeNull();
	});

	it('returns null when the fetcher throws', async () => {
		const fetcher = vi.fn(async () => {
			throw new Error('network down');
		});
		const result = await fetchStatus('https://example.test', fetcher as unknown as typeof fetch);
		expect(result).toBeNull();
	});

	it('returns null on bad JSON', async () => {
		const fetcher = vi.fn(async () => ({
			ok: true,
			json: async () => {
				throw new SyntaxError('Unexpected token');
			}
		}));
		const result = await fetchStatus('https://example.test', fetcher as unknown as typeof fetch);
		expect(result).toBeNull();
	});

	it('returns null when the request times out and aborts', async () => {
		vi.useFakeTimers();
		const fetcher = vi.fn(
			(_url: string, init?: RequestInit) =>
				new Promise<never>((_resolve, reject) => {
					init?.signal?.addEventListener('abort', () => {
						const error = new Error('Aborted');
						error.name = 'AbortError';
						reject(error);
					});
				})
		);
		const promise = fetchStatus('https://example.test', fetcher as unknown as typeof fetch, 1000);
		await vi.advanceTimersByTimeAsync(1000);
		await expect(promise).resolves.toBeNull();
		expect(fetcher).toHaveBeenCalledTimes(1);
	});
});

describe('startStatusPolling', () => {
	it('loads immediately and then on the interval', async () => {
		vi.useFakeTimers();
		const load = vi.fn(async () => sampleStatus);
		const onChange = vi.fn();
		const stop = startStatusPolling(load, onChange, { intervalMs: 15000 });
		await vi.advanceTimersByTimeAsync(0);
		expect(load).toHaveBeenCalledTimes(1);
		expect(onChange).toHaveBeenCalledTimes(1);
		expect(onChange).toHaveBeenCalledWith(sampleStatus);
		await vi.advanceTimersByTimeAsync(15000);
		expect(load).toHaveBeenCalledTimes(2);
		stop();
	});

	it('does not overlap loads when a load is slow', async () => {
		vi.useFakeTimers();
		let resolveLoad: ((value: StatusResponse | null) => void) | undefined;
		const load = vi.fn(
			() =>
				new Promise<StatusResponse | null>((resolve) => {
					resolveLoad = resolve;
				})
		);
		const onChange = vi.fn();
		const stop = startStatusPolling(load, onChange, { intervalMs: 1000 });
		await vi.advanceTimersByTimeAsync(0);
		expect(load).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(5000);
		expect(load).toHaveBeenCalledTimes(1);
		resolveLoad?.(sampleStatus);
		await vi.advanceTimersByTimeAsync(0);
		expect(onChange).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1000);
		expect(load).toHaveBeenCalledTimes(2);
		stop();
	});

	it('does not report a single failure', async () => {
		vi.useFakeTimers();
		const results: Array<StatusResponse | null> = [null, sampleStatus];
		const load = vi.fn(async () => results.shift() ?? null);
		const onChange = vi.fn();
		const stop = startStatusPolling(load, onChange, { intervalMs: 15000 });
		await vi.advanceTimersByTimeAsync(0);
		expect(onChange).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(15000);
		expect(onChange).toHaveBeenCalledTimes(1);
		expect(onChange).toHaveBeenCalledWith(sampleStatus);
		stop();
	});

	it('reports null after two failures in a row', async () => {
		vi.useFakeTimers();
		const load = vi.fn(async () => null as StatusResponse | null);
		const onChange = vi.fn();
		const stop = startStatusPolling(load, onChange, { intervalMs: 15000 });
		await vi.advanceTimersByTimeAsync(0);
		expect(onChange).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(15000);
		expect(onChange).toHaveBeenCalledTimes(1);
		expect(onChange).toHaveBeenCalledWith(null);
		stop();
	});

	it('recovers after reporting null', async () => {
		vi.useFakeTimers();
		const results: Array<StatusResponse | null> = [null, null, sampleStatus];
		const load = vi.fn(async () => results.shift() ?? null);
		const onChange = vi.fn();
		const stop = startStatusPolling(load, onChange, { intervalMs: 15000 });
		await vi.advanceTimersByTimeAsync(0);
		expect(onChange).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(15000);
		expect(onChange).toHaveBeenCalledWith(null);
		await vi.advanceTimersByTimeAsync(15000);
		expect(onChange).toHaveBeenCalledTimes(2);
		expect(onChange).toHaveBeenLastCalledWith(sampleStatus);
		stop();
	});

	it('skips loads while hidden but keeps polling', async () => {
		vi.useFakeTimers();
		let hidden = true;
		const load = vi.fn(async () => sampleStatus);
		const onChange = vi.fn();
		const stop = startStatusPolling(load, onChange, {
			intervalMs: 1000,
			isHidden: () => hidden
		});
		await vi.advanceTimersByTimeAsync(0);
		await vi.advanceTimersByTimeAsync(2000);
		expect(load).not.toHaveBeenCalled();
		hidden = false;
		await vi.advanceTimersByTimeAsync(1000);
		expect(load).toHaveBeenCalledTimes(1);
		expect(onChange).toHaveBeenCalledWith(sampleStatus);
		stop();
	});

	it('reports nothing when stopped during an in-flight load', async () => {
		vi.useFakeTimers();
		let resolveLoad: ((value: StatusResponse | null) => void) | undefined;
		const load = vi.fn(
			() =>
				new Promise<StatusResponse | null>((resolve) => {
					resolveLoad = resolve;
				})
		);
		const onChange = vi.fn();
		const stop = startStatusPolling(load, onChange, { intervalMs: 1000 });
		await vi.advanceTimersByTimeAsync(0);
		expect(load).toHaveBeenCalledTimes(1);
		stop();
		resolveLoad?.(sampleStatus);
		await vi.advanceTimersByTimeAsync(5000);
		expect(onChange).not.toHaveBeenCalled();
		expect(load).toHaveBeenCalledTimes(1);
	});
});
