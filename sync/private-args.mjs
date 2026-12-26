/**
 * Runs Obsidian Headless with arguments read from stdin (a JSON list). Passwords on a command line
 * can be read by every process of the same user; these cannot.
 *
 *   node private-args.mjs <program>
 */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const program = process.argv[2];
process.argv = [process.argv[0], program, ...JSON.parse(readFileSync(0, 'utf8'))];
await import(pathToFileURL(program));
