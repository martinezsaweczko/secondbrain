import type { Period } from './history.ts';
import type { SpeechModel } from './speech.ts';

const entries = (n: number) => (n === 1 ? '1 entry' : `${n} entries`);

/** Every text people read, in one place, for the Spanish translation later. */
export const strings = {
	lang: 'en',
	/** Used for dates and times. */
	locale: 'en-GB',
	appName: 'secondBrain',

	nav: { back: 'Back', home: 'Home', settings: 'Settings', history: 'History' },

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
			account: 'That email already belongs to another Google account.',
			busy: 'Too many sign-ins at once. Wait a minute and try again.'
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
		emptyTitle: 'Nothing recorded yet',
		emptyText: 'Tap the button and talk in English, Spanish or both.',
		emptyNext: 'You check the text, then Claude turns it into notes in your vault.',
		emptyNextNoVault:
			'You’ll get the text to check and save. No vault is connected to your account, so it stays as text.'
	},

	dock: {
		label: 'Record',
		choose: 'What should your voice do?',
		save: 'Save',
		ask: 'Ask',
		record: 'Record a note',
		recordWhy: 'You check the text before it’s saved',
		question: 'Ask a question',
		another: 'Ask something else',
		questionWhy: 'Nothing is added to your vault',
		noVault: 'Connect a vault first',
		noVaultWhy: 'Ask looks for answers in it',
		retry: 'Try again',
		retryWhy: 'Then tap Allow',
		starting: 'Allow the microphone'
	},

	recording: {
		listening: 'Listening…',
		hearing: 'Hearing you',
		quiet: 'Quiet right now',
		paused: 'Paused',
		keepPhone: 'Keep this screen open. Locking the phone or switching apps stops the recording.',
		keepTab: 'Keep this tab open until you stop.',
		unsaved: 'This browser isn’t storing the audio. Don’t close this page until it has uploaded.',
		cancel: 'Cancel…',
		note: {
			label: 'Recording a note',
			stopNamed: 'Stop and keep the note',
			stop: 'Stop',
			stopNext: 'You check the text next',
			stopsAt: (time: string) => `Nearly the longest a note can be. It stops by itself at ${time}.`,
			full: 'Stopped: this note reached the longest it can be. The rest wasn’t recorded.'
		},
		question: {
			label: 'Recording a question',
			stopNamed: 'Stop and ask',
			stop: 'Stop and ask',
			stopNext: 'Nothing is added to your vault',
			stopsAt: (time: string) =>
				`Nearly the longest a recording can be. It stops by itself at ${time}.`,
			full: 'Stopped: this recording reached the longest it can be. The rest wasn’t recorded.'
		},
		confirmCancel: (time: string) => ({
			title: `Discard ${time}?`,
			text: 'Recording is paused. If you discard it, it can’t be recovered.',
			yes: 'Discard',
			no: 'Keep recording'
		}),
		nothing: 'Nothing was recorded.',
		stoppedAt: (time: string) => `Recording stopped at ${time}`,
		interrupted: (time: string) =>
			`You left the app or the phone locked, or the page was closed. Everything up to ${time} is safe on this device. Anything after that wasn’t recorded.`,
		keep: (time: string) => `Keep ${time}`,
		askWith: (time: string) => `Ask with ${time}`
	},

	microphone: {
		bar: 'Recording',
		denied: {
			title: 'The microphone is off',
			text: 'secondBrain isn’t allowed to use it, so nothing was recorded.',
			steps: [
				'Close secondBrain and open it again.',
				'Tap the record button, then Allow.',
				'If it doesn’t ask, turn the microphone on for this site in your browser’s settings. On an iPhone, look under Safari in the Settings app.'
			]
		},
		'no-microphone': {
			title: 'No microphone to record with',
			text: 'None was found, or another app is using it. Nothing was recorded.',
			steps: [
				'Close other apps that use the microphone.',
				'Check that a microphone is connected, then try again.'
			]
		},
		unsupported: {
			title: 'This browser can’t record',
			text: 'Recording needs a current browser and a secure (https) address. Nothing was recorded.',
			steps: ['Open secondBrain in Safari or Chrome at its https address.']
		}
	},

	list: {
		needsYou: 'Needs you',
		working: 'Working on it',
		uploading: 'Uploading…',
		savedToday: 'Saved today',
		kept: 'Text kept',
		textsOnly: 'Texts without notes',
		/** 0: every change Claude meant to make was left out. */
		notes: (n: number) => (n === 0 ? 'Nothing changed' : n === 1 ? '1 note' : `${n} notes`),
		notesQueued: 'Waiting to be written',
		writing: 'Writing notes…',
		undoing: 'Undoing…',
		notesFailed: 'Couldn’t write the notes',
		becameNotes: 'Your notes are ready.',
		recording: (time: string) => `Recording, ${time}`,
		question: (time: string) => `Question, ${time}`,
		ready: 'Ready to review',
		failed: 'Couldn’t transcribe',
		transcribing: 'Transcribing…',
		queued: 'Uploaded, waiting its turn',
		waiting: 'Waiting for the transcription service',
		review: 'Review',
		open: 'Open',
		retry: 'Retry',
		away: 'It’s uploaded. You can close this and come back.',
		keepOpen: 'Keep the app open until this finishes.',
		progress: 'Upload',
		uploadFailed: 'Not uploaded',
		safe: 'It’s safe on this device. It just hasn’t reached the server.',
		tryAgain: 'Try again',
		discard: 'Discard…',
		discardLocal: 'It’s only on this device. If you discard it, it can’t be recovered.',
		uploaded: 'Uploaded.',
		becameReady: 'A recording is ready to review.',
		problems: {
			network: 'The connection dropped.',
			signedOut: 'You’re signed out. Sign in again, then try again.',
			otherAccount: 'This account can’t upload it. Sign in with the account that recorded it.',
			noVault: 'Only someone with a connected vault can ask. This account has none.',
			tooLarge: 'The recording is too long for the server.',
			notAudio: 'The server couldn’t recognise it as audio.',
			server: 'The server couldn’t store it just now.',
			tooMany:
				'You have too many recordings waiting to be transcribed. Send this one when some are done.',
			device: 'This device couldn’t read the recording back.'
		}
	},

	speech: {
		names: { parakeet: 'Fast', whisper: 'Whisper' } satisfies Record<SpeechModel, string>,
		by: (model: SpeechModel) => `Text from ${strings.speech.names[model]}`
	},

	review: {
		title: 'Check the text',
		label: 'Transcript',
		consequence: (hasAudio: boolean) =>
			hasAudio ? 'Sends the text to Claude, deletes the audio.' : 'Sends the text to Claude.',
		consequenceNoVault: (hasAudio: boolean) =>
			`Keeps the text${hasAudio ? ' and deletes the audio' : ''}. No vault is connected to your account, so no notes are made.`,
		create: 'Create notes',
		save: 'Save text',
		discard: 'Discard…',
		noSpeech: 'No words were heard. Listen, then type them or discard the recording.',
		cut: 'This text was too long, so its end was cut off. Saving deletes the audio, and the rest with it.',
		wasLong: 'That was long for a question, so it’s kept as a recording to check.',
		again: (model: SpeechModel) => `Transcribe again with ${strings.speech.names[model]}`,
		againFailed: (reason: string) =>
			`Couldn’t transcribe it again. ${reason} This is the text from before.`,
		againSilent: 'The other model heard no words. This is the text from before.',
		showOther: (model: SpeechModel | null) =>
			model ? `Show the text from ${strings.speech.names[model]}` : 'Show the other text',
		stale:
			'A different text is stored for this recording by now. These are your own changes, not saved yet.',
		tooMany:
			'You have too many recordings waiting to be transcribed. Try again when some are done.',
		showStored: 'Drop them and show the stored text',
		empty: 'There’s no text to save.',
		tooLong: 'That text is too long to save.',
		meantToAsk: 'Meant as a question?',
		askInstead: 'Ask this instead',
		tooLongToAsk: 'That’s too long for a question. Shorten it, or make notes from it.',
		changed: 'This recording changed in the meantime. Go back and open it again.',
		play: 'Play recording',
		pause: 'Pause recording',
		confirm: {
			title: 'Discard this recording?',
			text: 'The audio and its text are deleted. This can’t be undone.',
			yes: 'Discard',
			no: 'Keep it'
		},
		saved: 'Text saved.',
		discarded: 'Recording discarded',
		offline: 'That didn’t reach the server. Your text is still here: try again.'
	},

	ask: {
		title: 'What do you want to find?',
		label: 'Type a question',
		placeholder: 'Type a question, or use the big button to speak…',
		send: 'Ask',
		help: 'Answers come only from your vault. Typing is quicker than speaking.',
		needsYou: 'Needs you',
		working: 'Working on it',
		wasLong: 'That was long for a question, so it’s kept as a recording to check. It’s under Save.',
		notHeard: 'Couldn’t turn it into text',
		finished: (n: number) =>
			n === 1
				? 'A question is finished. It’s in History.'
				: `${n} questions are finished. They’re in History.`,
		empty: 'Type a question first.',
		tooLong: 'That’s too long for a question. Try a shorter one.',
		tooMany: 'You have too many questions waiting for an answer. Try again when some are done.',
		offline: 'That didn’t reach the server. Your question is still here: try again.',
		sent: 'Your question was sent.',
		noVaultTitle: 'No vault connected',
		noVaultText:
			'Answers come from your own Obsidian vault. Until one is connected, there’s nothing to search. You can still record and keep the text.'
	},

	asking: {
		question: 'Question',
		youAsked: 'You asked',
		sendingTitle: 'Sending your question',
		notSent: 'Not sent yet',
		sending: 'Uploading…',
		keepOpen: 'Keep the app open until this finishes.',
		hearingTitle: 'Turning your question into text',
		transcribing: 'Transcribing…',
		transcribingFor: (seconds: number) => `${seconds} s so far. Usually 10 seconds or more.`,
		hearingQueued: 'Waiting to be transcribed',
		hearingRetry: 'The last try didn’t work. It will be tried again by itself.',
		hearingBusy: 'It hasn’t started yet. A long recording may be ahead of it.',
		hearingDown:
			'The transcription service isn’t answering. Your question is kept and goes on when it does.',
		transcribeNext: 'Turn it into text',
		searchNext: 'Search your notes',
		queued: 'Waiting to start…',
		retrying: 'The first try didn’t work. Trying once more…',
		reading: 'Reading your notes…',
		readingAgain: 'Reading your notes again…',
		soFar: (seconds: number) => `${seconds} s so far. Usually less than 20.`,
		soFarSlow: (seconds: number) => `${seconds} s so far`,
		slow: 'This one is taking longer than usual. It can take up to 4 minutes. You can close this: the answer will be in History.',
		writing: 'Still writing…',
		stay: 'You can close this. The answer will be in History.',
		vault:
			'The vault can’t be reached right now. Your question is kept, and it’s answered when it’s back.',
		daily:
			'Today’s limit for questions is reached. Yours is kept, and it’s answered by itself when there is room again, within 24 hours.',
		unanswered:
			'The part that reads your vault isn’t answering. Your question is kept: it goes on when it’s back.',
		edit: 'Edit question',
		cancel: 'Cancel'
	},

	answer: {
		title: 'Answer',
		ready: (notes: number) =>
			notes === 0
				? 'That’s the whole answer.'
				: `That’s the whole answer. It uses ${notes === 1 ? '1 note' : `${notes} notes`}.`,
		sources: 'Notes used',
		note: 'note',
		top: 'Top of the vault',
		openInObsidian: 'Open in Obsidian',
		another: 'Ask another',
		noneTitle: 'Nothing found in your vault',
		noneText: 'No note answers this, in English or Spanish.',
		noneNext: 'Try other words, or save a note about it.',
		changed: 'This question changed in the meantime. Reload the page.',
		offline: 'That didn’t reach the server. Try again.'
	},

	askFailed: {
		title: 'Couldn’t get an answer',
		dailyTitle: 'Today’s limit is reached',
		kept: 'Your question is kept.',
		reasons: {
			claude: 'Claude couldn’t be reached, or answered with an error.',
			timeout: 'It took too long.',
			limit: 'It needed more than one question may use. A narrower question can help.',
			setup:
				'Claude refused the request. The key, the credit or the model needs a look by the admin.',
			vault: 'The vault can’t be reached right now.',
			daily: 'There are no more answers for now. There’s room again within 24 hours.',
			stopped: 'It was interrupted before the answer was ready.',
			other: 'Something went wrong.'
		},
		retry: 'Try again',
		heardTitle: 'Couldn’t turn your question into text',
		silentTitle: 'No words were heard',
		silent: 'Ask it again a little louder, or type it.',
		type: 'Type it instead'
	},

	transcribing: {
		title: 'Turning speech into text',
		queuedTitle: 'Waiting to be transcribed',
		uploaded: 'Uploaded',
		now: 'Transcribing…',
		next: 'Transcribing',
		started: (seconds: number) =>
			`Started ${seconds} s ago. A one-minute note can take tens of seconds.`,
		yourTurn: 'Your turn: check the text',
		away: 'You can close this and come back. The text will be waiting here.',
		serviceDown:
			'The transcription service isn’t answering. Your recording is kept and will be transcribed when it does.',
		againTitle: 'Transcribing again',
		earlierKept: 'The text you had is kept, with your changes. You can compare the two afterwards.',
		backToEarlier: 'Stop and keep the text I had'
	},

	failed: {
		title: 'Couldn’t transcribe',
		kept: 'The recording is kept.',
		reasons: {
			rejected: 'The audio couldn’t be read.',
			timeout: 'It took too long.',
			missing: 'The audio file can’t be found on the server.',
			tooLong:
				'It’s longer than the transcription service accepts. Record it again in shorter parts.',
			other: 'The transcription service had a problem.'
		},
		retry: 'Try again'
	},

	saved: {
		title: 'Text kept',
		noVault:
			'The audio is deleted. No vault is connected to your account, so this stays as text and no notes are made.',
		canCreate: 'No notes were made from this text. Claude can write them now.',
		create: 'Create notes'
	},

	writing: {
		title: 'Writing your notes',
		queuedTitle: 'Waiting to be written',
		now: 'Choosing titles, tags and links…',
		started: (seconds: number) => `Started ${seconds} s ago`,
		queued: 'Waiting its turn',
		retrying: 'The last try didn’t work. It will be tried again by itself.',
		away: 'You can close this and come back. The notes will show up here.',
		vault:
			'The vault can’t be reached right now. Your text is kept, and the notes are written when it’s back.',
		daily:
			'Today’s limit for writing notes is reached. Your text is saved, and the notes will be written by themselves when there is room again, within 24 hours.',
		unanswered:
			'The part that works on your vault isn’t answering. Nothing is lost: it goes on when it’s back.',
		undoTitle: 'Removing the notes',
		undoNow: 'Checking that they haven’t changed, then removing them…',
		/** When some of them are changes to notes that were there. */
		undoEditsTitle: 'Undoing',
		undoEditsNow: 'Checking that nothing has changed since, then undoing…'
	},

	notes: {
		title: (created: number, changed = 0) => {
			const notes = (n: number) => (n === 1 ? '1 note' : `${n} notes`);
			if (!changed) return `${notes(created)} created`;
			if (!created) return `${notes(changed)} changed`;
			return `${notes(created)} created, ${changed} changed`;
		},
		/** Every change was left out. */
		leftTitle: 'Nothing was changed',
		changedLabel: 'Changed',
		skipped: 'This note changed while Claude was working, so it was left as it was.',
		skippedWhole: 'Claude’s version',
		editKept: 'You changed this note again afterwards, so it was kept as it is.',
		editRemoved: 'Put back as it was.',
		editMissing:
			'It’s no longer where it was. If you moved or renamed it, it’s still in your vault.',
		editUndoFailed: 'Couldn’t undo. The changes are still in your vault: try again.',
		undoneEditsTitle: (n: number) =>
			n === 1 ? 'Note put back' : n === 2 ? 'Both notes put back' : `All ${n} notes put back`,
		undoneMixTitle: 'Undone',
		dailyTitle: 'Saved in your daily note',
		keptTitle: (n: number) => (n === 1 ? '1 note kept' : `${n} notes kept`),
		whole: 'Whole note',
		linksTo: (names: string) => `Links to ${names}`,
		open: 'Open in Obsidian',
		openNamed: (title: string) => `Open ${title} in Obsidian`,
		sync: 'Not in Obsidian yet? Give it a moment to sync.',
		noSync:
			'These notes are in the server’s copy of your vault. This app isn’t set up to open them in Obsidian yet.',
		suggestions: 'Claude suggests',
		suggestionsHelp: 'Nothing here was done. It’s up to you.',
		heard: 'What you said',
		done: 'Done',
		undo: 'Undo',
		undoFailed: 'Couldn’t undo. The notes are still in your vault: try again.',
		changed: 'You changed this note after it was created, so it was kept.',
		changedDaily: 'This part of your daily note was changed since, so it was kept.',
		removed: 'Removed.',
		missing:
			'It’s no longer where it was created. If you moved or renamed it, it’s still in your vault.',
		undoneTitle: (n: number) =>
			n === 1 ? 'Note removed' : n === 2 ? 'Both notes removed' : `All ${n} notes removed`,
		undoneDaily: 'Removed from your daily note',
		undone: 'Your vault is as it was before. The text is still here if you want to try again.',
		undoneMissing: (n: number) =>
			`${n === 1 ? '1 note was' : `${n} notes were`} no longer in place. If you moved or renamed them, they’re still in your vault. The text is still here if you want to try again.`,
		edit: 'Edit the text'
	},

	writeFailed: {
		title: 'Couldn’t write the notes',
		nothing: 'Nothing was added to your vault. Your text is kept.',
		partly:
			'Some notes may already be in your vault. Your text is kept, and trying again won’t create them twice.',
		partlyEdits:
			'Some changes may already be in your vault. Your text is kept, and trying again won’t make them twice.',
		reasons: {
			claude: 'Claude couldn’t be reached, or answered with an error.',
			setup:
				'Claude refused the request. The key, the credit or the model needs a look by the admin.',
			timeout: 'It took too long.',
			limit: 'It needed more than one recording may use.',
			empty: 'Claude found nothing in the text to write down.',
			other: 'Something went wrong.'
		},
		retry: 'Try again',
		edit: 'Edit text'
	},

	history: {
		title: 'History',
		today: 'Today',
		yesterday: 'Yesterday',
		earlierIn: (month: string) => `Earlier in ${month}`,
		periods: { 1: '1 month', 3: '3 months', 6: '6 months', 12: '1 year', 0: 'Forever' },
		kept: (months: Period) =>
			months ? `Kept for ${strings.history.periods[months]}.` : 'Kept forever.',
		change: 'Change or delete all',
		label: 'Search your history',
		placeholder: 'Search history…',
		search: 'Search',
		clear: 'Clear search',
		found: (n: number, more: boolean) =>
			more ? `More than ${n} entries found.` : `${entries(n)} found.`,
		noMatches: 'No matches',
		noMatchesText: (find: string) => `Nothing in your history contains “${find}”.`,
		empty:
			'Nothing here yet. Your questions and answers, and the text of your recordings, will be listed here.',
		emptyKept: 'You can change that in Settings.',
		loading: 'Loading your history…',
		failedTitle: 'Couldn’t load your history',
		failed: 'Nothing was lost. Check your connection and try again.',
		retry: 'Try again',
		older: 'Show older',
		olderLoading: 'Loading older entries…',
		olderLoaded: 'Older entries loaded.',
		olderFailed: 'Couldn’t load older entries',
		newest: 'Back to the newest',
		everything: 'That’s everything.',
		expires: (months: Exclude<Period, 0>) =>
			`Older entries are deleted after ${strings.history.periods[months]}, except texts that never became notes.`,
		kinds: { question: 'Question', recording: 'Recording' },
		used: (n: number) => (n === 1 ? '1 note used' : `${n} notes used`),
		nothingFound: 'nothing found',
		noAnswer: 'no answer',
		notes: (n: number) => (n === 0 ? 'no notes' : n === 1 ? '1 note' : `${n} notes`),
		undone: 'notes undone',
		answered: 'Answered',
		asked: 'Asked',
		recorded: 'Recorded',
		long: (time: string) => `${time} long.`,
		thenCorrect: 'Correct at that time.',
		thenNothing: 'Nothing was found then.',
		thenFailed: 'There was no answer.',
		since: 'Your notes may have changed since.',
		/** Why there was none. In the past: what stood in the way then may be gone. */
		why: {
			claude: 'Claude couldn’t be reached, or answered with an error.',
			timeout: 'It took too long.',
			limit: 'It needed more than one question may use. A narrower question can help.',
			setup: 'Claude refused the request.',
			vault: 'The vault couldn’t be reached.',
			daily: 'The limit for questions was reached.',
			stopped: 'It was interrupted before the answer was ready.',
			other: 'Something went wrong.'
		},
		again: 'Ask again',
		said: 'What you said',
		audio: 'The audio was deleted when you approved this text.',
		created: 'Notes created',
		/** When some were there before and were changed. */
		createdOrChanged: 'Notes',
		notesUndone: 'Its notes were undone.',
		noNotes: 'No notes were made from it.',
		noteChanged: 'You changed it after it was created.',
		noteGone: 'No longer where it was created.',
		noteRemoved: 'Removed.',
		noteEdited: 'Changed.',
		noteEditedAgain: 'You changed it again, so it was kept.',
		notePutBack: 'Put back as it was.',
		noteEditGone: 'No longer where it was.',
		noteSkipped: 'It changed while Claude was working, so it was left as it was.',
		open: 'Open',
		manage: 'See what was written, or undo it',
		delete: 'Delete…',
		confirm: {
			question: {
				title: 'Delete this question?',
				text: 'The question and its answer are deleted from the app. This can’t be undone. Your notes in Obsidian are not touched.'
			},
			recording: {
				title: 'Delete this recording?',
				text: 'Its text is deleted from the app. This can’t be undone. Your notes in Obsidian are not touched.',
				withNotes:
					'Its text is deleted from the app, and with it the way to undo its notes. This can’t be undone. Your notes in Obsidian are not touched.'
			},
			yes: 'Delete',
			no: 'Keep it'
		},
		deleted: 'Deleted from your history',
		unfinished: 'This one isn’t finished, so it can’t be deleted here.',
		openIt: 'Open it',
		offline: 'That didn’t reach the server. Try again.'
	},

	nothingOpen: { title: 'Nothing open', text: 'Pick a recording, or make a new one.' },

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
		obsidian: 'Obsidian',
		obsidianHelp: 'Where your notes go. Only you, as admin, see this.',
		manageObsidian: 'Obsidian connection',
		speech: 'Speech to text',
		speechHelp:
			'Fast is several times quicker and made no more mistakes than Whisper in a small test. Your voice may differ, so try both. Either can miss words when you change language in the middle of a recording.',
		model: 'Speech model',
		modelNow: (model: SpeechModel) => `New recordings now use ${strings.speech.names[model]}`,
		folders: {
			title: 'Folders Claude may change',
			help: 'In these folders Claude can change notes that are already there, and create folders it needs. Undo puts a changed note back as it was, unless you changed it again. Everywhere else it only creates new notes, and adds to your daily note.',
			label: 'One folder per line',
			example: 'For example: holidays or projects/kitchen.',
			none: 'No folders yet.',
			save: 'Save',
			saved: 'Folders saved',
			again: 'To change this list, sign in with Google again. It then stays open for 10 minutes.',
			errors: {
				again: 'Your sign-in is more than 10 minutes old. Sign in with Google again.',
				path: 'Write each folder as it is inside your vault, like projects/kitchen: no slash at the start, no backslashes, and no names that start with a dot.',
				reserved: 'The templates, daily-notes and lost+found folders can’t be on the list.',
				many: 'You can list up to 20 folders.',
				long: 'A folder can be up to 200 characters long.'
			}
		},
		historyHelp:
			'Your questions and answers, the text of your recordings, and the list of them. Texts that never became notes are kept until you delete them. Notes in Obsidian are never touched.',
		keep: 'Keep history for',
		keepSave: 'Save',
		keptNow: (months: Period) =>
			`History is now kept ${months ? `for ${strings.history.periods[months]}` : 'forever'}`,
		deleted: (n: number) => `${entries(n)} deleted`,
		allDeleted: 'History deleted',
		deleteAll: 'Delete all history…',
		historyEmpty: 'Your history is empty.',
		historyStuck:
			'What is left in History can’t be deleted yet: its Undo didn’t finish. Open it there and try the Undo again.',
		confirmKeep: {
			title: (months: Period) => `Keep history for ${strings.history.periods[months]}?`,
			text: (n: number) =>
				`${entries(n)} older than that will be deleted now. This can’t be undone. Your notes in Obsidian are not touched.`,
			no: (months: Period) => `Keep ${months ? strings.history.periods[months] : 'it forever'}`
		},
		confirmAll: {
			title: 'Delete all history?',
			text: (n: number) =>
				`${entries(n)} will be deleted now: questions, answers and recording texts. This can’t be undone. Your notes in Obsidian are not touched.`,
			no: 'Keep my history'
		},
		confirmYes: (n: number) => `Delete ${entries(n)}`,
		invalid: 'That didn’t work. Choose again.',
		offline: 'That didn’t reach the server. Try again.',
		account: 'Account',
		signOut: 'Sign out',
		signOutEverywhere: 'Sign out everywhere',
		signOutEverywhereHelp: 'Signs you out on every phone and computer, including this one.'
	},

	signOut: {
		title: (n: number) =>
			n === 1 ? '1 recording isn’t uploaded' : `${n} recordings aren’t uploaded`,
		text: 'Only this device has them. If you keep them here, you can send them the next time you sign in on it.',
		textNotIn: 'Only this device has them. They can only be sent while your account is allowed in.',
		send: 'Send them now',
		sending: 'Sending…',
		keep: 'Keep them on this device',
		delete: (n: number) => (n === 1 ? 'Delete it and sign out' : `Delete ${n} and sign out`),
		stay: 'Stay signed in',
		notSent: (n: number) =>
			n === 1
				? '1 recording couldn’t be sent. You’re still signed in.'
				: `${n} recordings couldn’t be sent. You’re still signed in.`,
		notDeleted: 'This device couldn’t delete them. You’re still signed in.',
		unsavedTitle: 'Your corrections aren’t saved',
		unsavedText: (n: number) =>
			n === 1
				? 'You changed a transcript and didn’t save it. Signing out loses the changes.'
				: `You changed ${n} transcripts and didn’t save them. Signing out loses the changes.`,
		unsavedGo: 'Sign out without saving'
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

	obsidian: {
		title: 'Obsidian',
		intro: (vault: string | null) =>
			`Notes reach your devices through Obsidian Sync${vault ? `, in the vault “${vault}”` : ''}.`,
		off: 'Not connected',
		offHelp: 'Sign in with your Obsidian account to connect.',
		lost: 'Obsidian signed you out',
		lostHelp: 'New notes wait on the server until you connect again.',
		states: { starting: 'Connecting…', on: 'Connected', waiting: 'Sync has stopped' },
		firstTime: 'Getting your vault. This can take a few minutes the first time.',
		synced: 'Last change synced:',
		problems: {
			refused:
				'A safety check stopped it before anything was sent. The log of the sync container says why.',
			offline: 'Obsidian can’t be reached right now. It tries again by itself.',
			'no-vault': 'Obsidian says this vault no longer exists. New notes wait on the server.',
			login: 'Connect again below.',
			unknown: 'It tries again by itself. If this stays, look at the log of the sync container.'
		},
		installing: 'Getting ready',
		installingHelp: 'The server is installing Obsidian’s sync program. This takes a minute or two.',
		unreachable: 'The sync program doesn’t answer',
		unreachableHelp: 'It may be restarting. Reload this page in a minute.',
		again:
			'To change the connection, sign in with Google again. It then stays open for 10 minutes.',
		signInAgain: 'Sign in with Google again',
		email: 'Obsidian email',
		password: 'Obsidian password',
		code: 'Two-factor code',
		codeHelp: 'Only if your Obsidian account asks for one.',
		vaultPassword: 'Vault encryption password',
		vaultPasswordHelp: 'Only if you chose your own encryption password for this vault.',
		connect: 'Connect',
		connecting: 'Connecting…',
		privacy:
			'Your passwords go straight to the sync program and are not saved. It keeps only Obsidian’s login token and the key to your vault.',
		disconnect: 'Disconnect',
		confirm: {
			title: 'Disconnect Obsidian?',
			text: 'New notes stay on the server until you connect again. The server keeps its copy of your vault, and nothing is deleted from your devices.'
		},
		done: { connected: 'Obsidian is connected', disconnected: 'Obsidian is disconnected' },
		errors: {
			again: 'Your sign-in is more than 10 minutes old. Sign in with Google again.',
			invalid: 'Enter your Obsidian email and password.',
			installing: 'The server isn’t ready yet. Try again in a minute.',
			busy: 'Another change is still running. Try again in a moment.',
			network: 'Obsidian didn’t answer. Try again in a few minutes.',
			login: 'Obsidian didn’t accept that email and password.',
			code: 'Obsidian didn’t accept that two-factor code. Enter a new one.',
			'code-needed': 'Your account needs a two-factor code. Enter it and connect again.',
			'vault-password': 'That vault encryption password isn’t right.',
			'vault-password-needed': 'This vault has its own encryption password. Enter it too.',
			'no-vault': 'This Obsidian account doesn’t have that vault.',
			'many-vaults': 'This Obsidian account has more than one vault with that name.',
			'other-vault':
				'This is another vault with the same name. The server already holds notes of the first one, so it didn’t connect.',
			unknown: 'That didn’t work. Try again in a moment.',
			unreachable: 'The sync program didn’t answer. Reload the page to see if it worked.'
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
