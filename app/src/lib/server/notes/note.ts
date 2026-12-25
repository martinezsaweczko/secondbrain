/** Reads what the app shows of a note out of its Markdown. Plain text in, plain text out. */

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
const RELATED = /^##\s+(?:🔗\s*)?(?:Related|Relacionad[oa]s?)\s*$/imu;

const LINK = /\[\[([^[\]|#^\\]+)(?:[#^][^[\]|\\]*)?(?:\\?\|([^[\]]+))?\]\]/g;

const unquote = (text: string) => text.trim().replace(/^(["'])(.*)\1$/, '$2');
const short = (text: string, max: number) => [...text].slice(0, max).join('');

/** `tags` of the frontmatter, written either as a list or in brackets. */
function tagsOf(frontmatter: string): string[] {
	const lines = frontmatter.split(/\r?\n/);
	const at = lines.findIndex((line) => /^tags\s*:/.test(line));
	if (at === -1) return [];
	const inline = lines[at].replace(/^tags\s*:/, '').trim();
	const found = inline ? inline.replace(/^\[|\]$/g, '').split(',') : [];
	if (!inline) {
		for (const line of lines.slice(at + 1)) {
			const item = /^\s*-\s+(.+)$/.exec(line);
			if (!item) break;
			found.push(item[1]);
		}
	}
	return [...new Set(found.map((t) => unquote(t).replace(/^#/, '')).filter(Boolean))];
}

/** Markdown as someone would read it aloud: good enough for a preview, not a renderer. */
const plain = (markdown: string) =>
	markdown
		.replace(LINK, (_, target: string, label?: string) => label ?? target.split('/').at(-1)!)
		.replace(/^#{1,6}\s+/gm, '')
		.replace(/^(\s*)[-*]\s+\[ \]\s+/gm, '$1☐ ')
		.replace(/^(\s*)[-*]\s+\[x\]\s+/gim, '$1☑ ')
		.replace(/^(\s*)[-*]\s+/gm, '$1• ')
		.replace(/(\*\*|==)(\S(?:.*?\S)?)\1/g, '$2')
		.replace(/\n{3,}/g, '\n\n')
		.trim();

export function parseNote(content: string, file: string) {
	const frontmatter = FRONTMATTER.exec(content);
	const rest = content.slice(frontmatter?.[0].length ?? 0);
	const heading = /^#\s+(.+)$/m.exec(rest);
	const title = short((heading?.[1] ?? file.replace(/\.md$/, '')).trim(), 200);
	const links = new Map<string, string>();
	for (const [, target, label] of rest.matchAll(LINK)) {
		const name = target.split('/').at(-1)!.trim();
		// Obsidian finds a note whatever the case of the link
		const note = name.toLowerCase();
		if (name && !links.has(note)) links.set(note, (label ?? name).trim());
	}
	const body = heading ? rest.replace(heading[0], '') : rest;
	const related = RELATED.exec(body);
	return {
		title,
		tags: tagsOf(frontmatter?.[1] ?? ''),
		links: [...links.values()],
		/** Without properties, title and the list of links, which are shown on their own. */
		text: plain(related ? body.slice(0, related.index) : body)
	};
}
