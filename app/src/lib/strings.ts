/** Every text people read, in one place, for the Spanish translation later. */
export const strings = {
	lang: 'en',
	/** Used for dates and times. */
	locale: 'en-GB',
	appName: 'secondBrain',

	nav: { back: 'Back', home: 'Home', settings: 'Settings' },

	signIn: {
		title: 'Sign in',
		headline: 'Say it.',
		headlineEnd: 'Find it later.',
		google: 'Sign in with Google',
		newHere: 'New here? Sign in and the admin will be asked to let you in.',
		unavailable: 'Sign-in isn’t set up on this server yet.',
		errors: {
			google: 'Couldn’t sign in with Google. Try again.',
			cancelled: 'You cancelled the Google sign-in.',
			unverified: 'Your Google account’s email isn’t verified.',
			account: 'That email already belongs to another Google account.'
		}
	},

	pending: {
		title: 'Waiting for approval',
		signedInAs: 'You’re signed in as',
		text: 'The admin has to allow you before you can record or ask. You can close the app and check later.',
		check: 'Check again'
	},

	blocked: {
		title: 'Your access is blocked',
		signedInAs: 'You’re signed in as',
		text: 'You can’t record or ask with this account. If you think that’s a mistake, contact the person who runs this app.'
	},

	home: {
		title: 'Recording isn’t ready yet',
		text: 'You’re signed in. Saving notes and asking questions are still being built.'
	},

	dock: {
		label: 'Record',
		question: 'What should your voice do?',
		save: 'Save',
		ask: 'Ask',
		record: 'Record a note',
		notReady: 'Not ready yet',
		notReadyWhy: 'Nothing can be recorded for now.'
	},

	settings: {
		title: 'Settings',
		people: 'People',
		peopleHelp: 'Only you, as admin, see this.',
		waiting: (n: number) =>
			n === 0
				? 'Nobody is waiting.'
				: n === 1
					? '1 person is waiting to be let in.'
					: `${n} people are waiting to be let in.`,
		managePeople: 'Manage people',
		account: 'Account',
		signOut: 'Sign out',
		signOutEverywhere: 'Sign out everywhere',
		signOutEverywhereHelp: 'Signs you out on every phone and computer, including this one.'
	},

	people: {
		title: 'People',
		intro:
			'Allowing someone never gives them access to your vault. They need to connect their own.',
		waiting: 'Waiting',
		allowed: 'Allowed',
		blocked: 'Blocked',
		nobodyWaiting: 'Nobody is waiting.',
		you: 'You',
		admin: 'Admin',
		asked: 'Asked',
		allowedOn: 'Allowed',
		blockedOn: 'Blocked',
		today: 'today',
		allow: 'Allow…',
		block: 'Block…',
		allowNamed: (name: string) => `Allow ${name}`,
		blockNamed: (name: string) => `Block ${name}`,
		confirmAllow: {
			title: (name: string) => `Allow ${name}?`,
			text: 'They can record and ask with their own vault. They never see yours.',
			yes: 'Allow'
		},
		confirmBlock: {
			title: (name: string) => `Block ${name}?`,
			text: 'They won’t be able to record or ask. You can allow them again later.',
			yes: 'Block'
		},
		cancel: 'Cancel',
		done: {
			allowed: (name: string) => `${name} is now allowed`,
			blocked: (name: string) => `${name} is now blocked`
		},
		errors: {
			invalid: 'That didn’t work. Reload the page and try again.',
			'not-admin': 'Only an admin can do this.',
			'not-found': 'That account no longer exists.',
			self: 'You can’t block yourself.',
			'last-admin': 'There has to be at least one admin.',
			'invalid-state': 'That account changed in the meantime. Reload the page.'
		}
	},

	errorPage: {
		title: 'Something went wrong',
		notFound: 'There’s nothing here',
		text: 'Try again in a moment.',
		home: 'Go to the start'
	},

	/** The pages the server answers with when it refuses or cannot serve a request. */
	errors: {
		crossSite: {
			title: 'Request refused',
			text: 'It didn’t come from this app’s own address.',
			link: 'Go to the start',
			href: '/'
		},
		signIn: {
			title: 'You’re signed out',
			text: 'Sign in again to continue.',
			link: 'Sign in',
			href: '/login'
		},
		notApproved: {
			title: 'Not allowed',
			text: 'Your account can’t do this yet.',
			link: 'Go to the start',
			href: '/'
		},
		adminOnly: {
			title: 'Not allowed',
			text: 'This part is only for the admin.',
			link: 'Go to the start',
			href: '/'
		},
		unavailable: {
			title: 'secondBrain isn’t available',
			text: 'It can’t reach its database, so nobody can be let in right now. Try again in a moment.',
			link: 'Try again',
			href: '/'
		}
	}
};
