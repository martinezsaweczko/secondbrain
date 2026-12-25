import { dev } from '$app/env';
import * as env from '$app/env/private';
import { readSettings, type Env, type Settings } from './settings.ts';

let settings: Settings | undefined;

/** The checked settings, read on first use (never during the build). */
export function config(): Settings {
	settings ??= readSettings(env as Env, dev);
	return settings;
}
