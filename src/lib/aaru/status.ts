// AARU: public service status for the sidebar server card.
export type ServiceStatus = 'operational' | 'degraded' | 'outage';
export type StatusComponent = { id: string; label: string; status: ServiceStatus };
export type StatusResponse = {
	overall: ServiceStatus;
	updated_at: string;
	components: StatusComponent[];
};
export type ServerView = { label: string; detail: string; tone: 'ok' | 'warn' | 'bad' };

const isServiceStatus = (value: unknown): value is ServiceStatus =>
	value === 'operational' || value === 'degraded' || value === 'outage';

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null;

export const parseStatus = (value: unknown): StatusResponse | null => {
	if (!isRecord(value)) return null;
	if (!isServiceStatus(value.overall)) return null;
	if (typeof value.updated_at !== 'string') return null;
	if (!Array.isArray(value.components)) return null;
	const components: StatusComponent[] = [];
	for (const component of value.components) {
		if (!isRecord(component)) return null;
		if (typeof component.id !== 'string') return null;
		if (typeof component.label !== 'string') return null;
		if (!isServiceStatus(component.status)) return null;
		components.push({ id: component.id, label: component.label, status: component.status });
	}
	return { overall: value.overall, updated_at: value.updated_at, components };
};

export const describeStatus = (status: StatusResponse | null): ServerView => {
	if (status === null) {
		return { label: 'Offline', detail: 'Server not reachable', tone: 'bad' };
	}
	const models = status.components.find((component) => component.id === 'models');
	if (!models && status.overall === 'operational') {
		return { label: 'Online', detail: 'No models connected', tone: 'warn' };
	}
	if (
		status.overall === 'operational' &&
		status.components.every((component) => component.status === 'operational')
	) {
		return { label: 'Online', detail: 'Model gateway connected', tone: 'ok' };
	}
	if (models?.status === 'outage') {
		return { label: 'Models down', detail: 'Chat is unavailable', tone: 'bad' };
	}
	return { label: 'Degraded', detail: 'Some services are slow or down', tone: 'warn' };
};

export const fetchStatus = async (
	baseUrl: string,
	fetcher: typeof fetch = fetch,
	timeoutMs = 5000
): Promise<StatusResponse | null> => {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		const response = await fetcher(`${baseUrl}/api/status`, {
			signal: controller.signal,
			credentials: 'omit'
		});
		if (!response.ok) return null;
		const data: unknown = await response.json();
		return parseStatus(data);
	} catch {
		return null;
	} finally {
		clearTimeout(timer);
	}
};

export const startStatusPolling = (
	load: () => Promise<StatusResponse | null>,
	onChange: (status: StatusResponse | null) => void,
	options: { intervalMs?: number; isHidden?: () => boolean } = {}
): (() => void) => {
	const intervalMs = options.intervalMs ?? 15000;
	let stopped = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let consecutiveFailures = 0;

	function scheduleNext(): void {
		if (stopped) return;
		timer = setTimeout(() => {
			void tick();
		}, intervalMs);
	}

	async function tick(): Promise<void> {
		if (stopped) return;
		if (options.isHidden?.()) {
			scheduleNext();
			return;
		}
		let result: StatusResponse | null;
		try {
			result = await load();
		} catch {
			result = null;
		}
		if (stopped) return;
		if (result !== null) {
			consecutiveFailures = 0;
			onChange(result);
		} else {
			consecutiveFailures += 1;
			if (consecutiveFailures >= 2) {
				onChange(null);
			}
		}
		scheduleNext();
	}

	void tick();

	return () => {
		stopped = true;
		if (timer !== undefined) {
			clearTimeout(timer);
		}
	};
};
