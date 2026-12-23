<!-- AARU: server status card for the sidebar (design/specs/openwebui.md, shared sidebar). -->
<script lang="ts">
	import { getContext, onMount } from 'svelte';
	import { WEBUI_BASE_URL } from '$lib/constants';
	import { describeStatus, fetchStatus, startStatusPolling, type StatusResponse } from './status';

	const i18n: any = getContext('i18n');

	let status: StatusResponse | null = null;
	let loaded = false;

	onMount(() => {
		return startStatusPolling(
			() => fetchStatus(WEBUI_BASE_URL),
			(nextStatus) => {
				status = nextStatus;
				loaded = true;
			},
			{ isHidden: () => document.hidden }
		);
	});

	$: view = describeStatus(status);
	$: texts = {
		Offline: $i18n.t('Offline'),
		Online: $i18n.t('Online'),
		'Models down': $i18n.t('Models down'),
		Degraded: $i18n.t('Degraded'),
		'Server not reachable': $i18n.t('Server not reachable'),
		'No models connected': $i18n.t('No models connected'),
		'Model gateway connected': $i18n.t('Model gateway connected'),
		'Chat is unavailable': $i18n.t('Chat is unavailable'),
		'Some services are slow or down': $i18n.t('Some services are slow or down')
	};
	$: labelText = texts[view.label as keyof typeof texts];
	$: detailText = texts[view.detail as keyof typeof texts];
</script>

{#if loaded}
	<div class="aaru-server" role="status">
		<div class="aaru-server-row aaru-server-row-1">
			<span class="aaru-server-overline">{$i18n.t('Server')}</span>
			<span class="aaru-server-state tone-{view.tone}">
				<span class="aaru-server-dot" aria-hidden="true"></span>
				<span>{labelText}</span>
			</span>
		</div>
		<div class="aaru-server-row aaru-server-row-2">{detailText}</div>
	</div>
{/if}

<style>
	.aaru-server {
		background: var(--aaru-ink-850);
		border: 1px solid var(--aaru-line-1);
		border-radius: var(--aaru-radius-md);
		padding: 8px 10px;
		margin: 0 2px 6px;
	}
	.aaru-server-row-1 {
		font-family: var(--aaru-font-mono);
		font-size: 10px;
		letter-spacing: 0.04em;
		text-transform: uppercase;
		color: var(--aaru-fg-3);
		display: flex;
		justify-content: space-between;
		align-items: center;
	}
	.aaru-server-row-2 {
		font-family: var(--aaru-font-mono);
		font-size: 11px;
		color: var(--aaru-fg-2);
		margin-top: 4px;
	}
	.aaru-server-state {
		display: inline-flex;
		align-items: center;
		gap: 6px;
	}
	.aaru-server-dot {
		width: 6px;
		height: 6px;
		border-radius: 50%;
		background: currentColor;
		flex-shrink: 0;
	}
	.tone-ok {
		color: var(--aaru-cipher);
	}
	.tone-warn {
		color: var(--aaru-caution);
	}
	.tone-bad {
		color: var(--aaru-fault);
	}
</style>
