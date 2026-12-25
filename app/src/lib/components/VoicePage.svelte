<script lang="ts">
	// A recording's own voice, drawn as lines of a page: one bar per tenth of a second.
	let {
		levels,
		rowHeight = 30,
		line = false,
		follow = false,
		played = null
	}: {
		/** One digit, 0 to 9, per tenth of a second. */
		levels: string;
		rowHeight?: number;
		/** The whole recording squeezed into one line (the player). */
		line?: boolean;
		/** Fill the space there is and keep the newest lines in view (while recording). */
		follow?: boolean;
		/** How much has been played, 0 to 1. */
		played?: number | null;
	} = $props();

	let width = $state(0);
	let height = $state(0);
	let dark = $state(false);

	const STEP = 5;

	function size(canvas: HTMLCanvasElement) {
		const resized = new ResizeObserver(() => {
			({ width, height } = canvas.getBoundingClientRect());
		});
		resized.observe(canvas);
		const theme = matchMedia('(prefers-color-scheme: dark)');
		const retheme = () => (dark = theme.matches);
		retheme();
		theme.addEventListener('change', retheme);
		return () => {
			resized.disconnect();
			theme.removeEventListener('change', retheme);
		};
	}

	const perLine = $derived(Math.floor(width / STEP));
	const bars = $derived.by(() => {
		if (!line) return levels;
		if (!perLine) return '';
		return Array.from(
			{ length: perLine },
			(_, i) => levels[Math.floor((i / perLine) * levels.length)] ?? '0'
		).join('');
	});
	// a page as tall as its lines, unless it follows the space it is given
	const natural = $derived(
		follow
			? undefined
			: line
				? '40px'
				: `${perLine ? Math.ceil(levels.length / perLine) * rowHeight : 0}px`
	);

	function draw(canvas: HTMLCanvasElement) {
		// set from here: a style attribute in the served page would be refused by the policy
		canvas.style.height = natural ?? '';
		const context = canvas.getContext('2d');
		if (!context || !width || !height || !perLine) return;
		void dark;
		const ratio = devicePixelRatio || 1;
		canvas.width = Math.round(width * ratio);
		canvas.height = Math.round(height * ratio);
		context.setTransform(ratio, 0, 0, ratio, 0, 0);
		const css = getComputedStyle(canvas);
		const row = line ? 40 : rowHeight;
		const rows = Math.max(1, Math.floor(height / row));
		const skip = follow ? Math.max(0, Math.ceil(bars.length / perLine) - rows) : 0;
		context.fillStyle = css.color;
		for (let i = skip * perLine; i < bars.length; i++) {
			if (played !== null) {
				context.fillStyle = css.getPropertyValue(
					i <= played * bars.length ? '--t-save' : '--t-control'
				);
			}
			// silence is a dot
			const bar = Math.max(3, (Number(bars[i]) / 9) * (row - 8));
			const y = (Math.floor(i / perLine) - skip) * row + row / 2;
			context.beginPath();
			context.roundRect((i % perLine) * STEP, y - bar / 2, 3, bar, 1.5);
			context.fill();
		}
	}
</script>

<canvas
	class="vp"
	aria-hidden="true"
	{@attach size}
	{@attach (canvas: HTMLCanvasElement) => draw(canvas)}
></canvas>
