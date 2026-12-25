/**
 * Runs the migrations once, at startup and again on a later request if MySQL was not there yet.
 * Until it has succeeded the hook serves only the error page and the health check.
 */
export function createReadiness(migrate: () => Promise<void>) {
	let done = false;
	let running: Promise<void> | null = null;
	return {
		ensure(): Promise<void> {
			if (done) return Promise.resolve();
			running ??= migrate()
				.then(() => {
					done = true;
				})
				.finally(() => {
					running = null;
				});
			return running;
		}
	};
}
