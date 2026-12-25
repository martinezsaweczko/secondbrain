<script lang="ts">
	// The voice page: level written left to right, line by line. `quiet` is silence: dotted lines.
	let { quiet = false }: { quiet?: boolean } = $props();

	function speech(i: number) {
		const wave = Math.sin(i * 0.021) + Math.sin(i * 0.083 + 1) * 0.7;
		if (wave < -0.55) return 0.03;
		return Math.min(
			1,
			0.16 +
				Math.abs(Math.sin(i * 0.61) * Math.cos(i * 0.37 + 2)) * 0.75 +
				Math.abs(Math.sin(i * 1.9)) * 0.15
		);
	}

	function voicePage(canvas: HTMLCanvasElement) {
		const paint = () => {
			const { width, height } = canvas.getBoundingClientRect();
			const context = canvas.getContext('2d');
			if (!context || !width || !height) return;
			const ratio = devicePixelRatio || 1;
			canvas.width = Math.round(width * ratio);
			canvas.height = Math.round(height * ratio);
			context.setTransform(ratio, 0, 0, ratio, 0, 0);
			context.fillStyle = getComputedStyle(canvas).color;
			const step = 5;
			const lineHeight = 38;
			const perLine = Math.floor(width / step);
			const count = Math.round((Math.floor(height / lineHeight) - 0.4) * perLine);
			for (let i = 0; i < count; i++) {
				const bar = Math.max(3, (quiet ? 0.03 : speech(i)) * (lineHeight - 8));
				const y = Math.floor(i / perLine) * lineHeight + lineHeight / 2;
				context.beginPath();
				context.roundRect((i % perLine) * step, y - bar / 2, 3, bar, 1.5);
				context.fill();
			}
		};
		const resized = new ResizeObserver(paint);
		resized.observe(canvas);
		const theme = matchMedia('(prefers-color-scheme: dark)');
		theme.addEventListener('change', paint);
		return () => {
			resized.disconnect();
			theme.removeEventListener('change', paint);
		};
	}
</script>

<div class="art" aria-hidden="true"><canvas {@attach voicePage}></canvas></div>
