# secondBrain design system

Status: approved by the user on 2026-12-25, including History and notifications. `mockup.html` in this folder shows every screen.

## Idea

The app is one instrument with two settings. On a phone the lower half is a solid field of colour holding the switch and the big button. **Save** is a cobalt field with a round microphone button. **Ask** is a marigold field with a speech-bubble button.

The second idea is the voice page: your voice is written left to right and wraps into lines, like text. It is live while recording, it stands for the recording while it is transcribed, it becomes the player on the review screen, and it fills the sign-in screen. Someone who is not allowed in yet sees the same page as silence: dotted lines.

The mark is the Ask button with a voice inside it.

## Main choices

- **Mode is shown five ways:** field colour, button shape, icon, words and the switch itself. Blue and yellow stay distinct in the common kinds of colour blindness, and nothing depends on colour alone.
- **Your words stay on the yellow.** On a phone, Ask keeps the whole screen yellow from recording until the answer. Then the yellow shrinks to a header that holds the question.
- **The title says what matters.** Home is headed "Needs you", "Working on it" or "Uploading…". Only recordings that need something, or are in progress, sit on a white sheet. Finished ones are quiet lines below.
- **Save is the default on opening.** A question recorded in Save by mistake stops at the text review, where "Ask this instead" redirects it. Nothing reaches the vault without "Create notes".
- **Stop sits exactly where Record was**, so the thumb does not move. Taps in the first 600 ms are ignored, so a double tap cannot end a recording.
- **No waiting screen in Save.** After Stop the user is back home and can record again.
- **The app says "put the phone away" only once the upload is complete.** Until then it says to keep the app open.
- **The big button comes back when it is the next step:** microphone off, nothing found, or no answer.
- **Folders have no switch.** Each row says "Claude can read it" or "Blocked. Claude can’t read it.", and its button names what will happen: Block or Unblock.
- **Block and Allow never sit side by side on a phone.** They are at opposite ends, look different, and both ask for confirmation naming the person.
- **Desktop has three columns:** instrument, recordings, and the open recording. The one to review is already open. Ask puts the answer beside the notes it used. Settings puts each explanation beside its controls.

## History and notifications

- **History sits in the top bar**, beside Settings, on both the Save and Ask home screens. It is the same place in both modes and leaves the lower half to the big button. Very narrow screens show only its icon.
- **One list holds both kinds.** Each entry has the round blue microphone or the yellow speech bubble, and the word "Recording" or "Question" under the title. Entries are grouped into Today, Yesterday, earlier this month, then by month.
- **There is a search and no filter.** Six months of daily use can be hundreds of entries, too many to scroll through. Search covers questions, answers, transcripts and note titles, and ignores accents and capitals. Shape and colour already make the two kinds easy to tell apart.
- **Older entries load with a button**, eight at a time in the mockup. A failure there leaves the loaded entries in place.
- **A past answer keeps the yellow header** and says when it was answered, "Correct at that time", and that notes may have changed since. "Ask again" asks the same words now, as a new entry.
- **History holds finished recordings only.** Anything waiting for review stays under "Needs you".
- **Delete is at the top right of an entry**, away from the thumb. Deleting everything is in Settings, next to the period, and History links there.
- **Every deletion names what goes and says that Obsidian notes are not touched.** Shortening the period shows the number of entries in the button itself. If nothing would be deleted, there is no confirmation.
- **The notification offer appears once**, on the home screen, after the first recording has uploaded. "No thanks" removes it for good; Settings still has it. The phone's own permission question only follows "Turn on", because on iPhone a refusal can only be reversed in the phone's settings.
- **The notification says "Transcript ready. Tap to check the text."** It never includes a title, a length or any words from the recording. Tapping it opens the review screen of that recording.

## Tokens

```css
@import 'tailwindcss';
@custom-variant dark (&:where([data-theme='dark'], [data-theme='dark'] *));

:root {
  color-scheme: light;
  --t-ground: #f1f4f7;  --t-sheet: #ffffff;  --t-shelf: #e3e9ef;
  --t-ink: #111927;  --t-ink-soft: #4d5968;  --t-line: #d3dae2;  --t-control: #73808d;
  --t-save: #0b4dbf;  --t-on-save: #ffffff;
  --t-save-field: #0b4dbf;  --t-on-save-field: #ffffff;  --t-save-key: #ffffff;  --t-on-save-key: #0b4dbf;
  --t-ask: #f5b81c;  --t-on-ask: #221800;
  --t-ask-field: #f5b81c;  --t-on-ask-field: #221800;  --t-ask-key: #221800;  --t-on-ask-key: #ffd35c;
  --t-error: #b3201a;  --t-error-tint: #fbe7e5;
}
:root[data-theme='dark'] {
  color-scheme: dark;
  --t-ground: #0e1318;  --t-sheet: #182028;  --t-shelf: #25303b;
  --t-ink: #e9eef3;  --t-ink-soft: #a3afbc;  --t-line: #2b3641;  --t-control: #76869a;
  --t-save: #8db6ff;  --t-on-save: #06183f;
  --t-save-field: #0d2657;  --t-on-save-field: #e6eeff;  --t-save-key: #8db6ff;  --t-on-save-key: #06183f;
  --t-ask: #f5c443;  --t-on-ask: #221800;
  --t-ask-field: #3a2b06;  --t-on-ask-field: #fff0c7;  --t-ask-key: #f5c443;  --t-on-ask-key: #221800;
  --t-error: #ff9a91;  --t-error-tint: #3a1c1a;
}

@theme inline {
  --color-ground: var(--t-ground);
  --color-sheet: var(--t-sheet);
  --color-shelf: var(--t-shelf);
  --color-ink: var(--t-ink);
  --color-ink-soft: var(--t-ink-soft);
  --color-line: var(--t-line);
  --color-control: var(--t-control);
  --color-save: var(--t-save);
  --color-on-save: var(--t-on-save);
  --color-save-field: var(--t-save-field);
  --color-on-save-field: var(--t-on-save-field);
  --color-save-key: var(--t-save-key);
  --color-on-save-key: var(--t-on-save-key);
  --color-ask: var(--t-ask);
  --color-on-ask: var(--t-on-ask);
  --color-ask-field: var(--t-ask-field);
  --color-on-ask-field: var(--t-on-ask-field);
  --color-ask-key: var(--t-ask-key);
  --color-on-ask-key: var(--t-on-ask-key);
  --color-error: var(--t-error);
  --color-error-tint: var(--t-error-tint);
}

@theme {
  --font-display: 'Familjen Grotesk', system-ui, -apple-system, 'Segoe UI', Roboto, 'Noto Sans', sans-serif;
  --font-body: system-ui, -apple-system, 'Segoe UI', Roboto, 'Noto Sans', sans-serif;

  --text-small: 0.9375rem;   --text-small--line-height: 1.4;
  --text-body: 1.0625rem;    --text-body--line-height: 1.45;
  --text-heading: 1.25rem;   --text-heading--line-height: 1.25;
  --text-title: 1.75rem;     --text-title--line-height: 1.1;
  --text-title-wide: 2rem;     --text-title-wide--line-height: 1.1;
  --text-question: 1.625rem; --text-question--line-height: 1.15;
  --text-timer: 5.25rem;     --text-timer--line-height: 1;

  --spacing: 0.25rem;
  --radius-control: 14px;
  --radius-card: 18px;
  --radius-dock: 28px;
  --ease-out-soft: cubic-bezier(0.2, 0.7, 0.2, 1);
}
```

Set `data-theme` before first paint, from the system preference. Match `theme-color` to `--t-ground`, or to the field on sign-in and while recording.

**Type.** Display is Familjen Grotesk Bold, for titles, the timer, the switch and button labels. Its single-storey a gives "Save" and "Ask" a recognisable shape. Body is the system font, for everything people read or type. The mockup embeds a subset with English and Spanish characters (about 7 KB); in the app, self-host the same subset, preload it, and use `font-display: swap` so the button never waits for it. The font uses the SIL Open Font License. Timers and durations use tabular figures. Fields are at least 17px, so iOS does not zoom.

**Spacing.** Steps of 4px. Side margins 20px on phones, 40px on desktop. Reading column at most 660px. On desktop the field is 28% of the width, from 280 to 400px.

## Exceptions to the design-taste rules

`design-taste-frontend` was written mostly for desktop dashboards. These departures are deliberate:

- **Strong colour covers a quarter of a desktop screen and more on a phone**, against a guideline of about 3%. The field is a safety signal: it stops a question being saved as a note.
- **The timer is 84px** and the sign-in title up to 64px, against a limit of 48px and 32px. The timer is read at arm's length.
- **Control borders are darker than the guideline** (3:1), for accessibility.
- **Buttons are 44 to 50px tall**, not 27 to 40px, because this is a touch app.

## Component rules

| Part | Rule |
|---|---|
| Dock | Home on phones, plus the three screens where recording again is the next step. Every signed-in screen on desktop. Respects the bottom safe area. |
| Switch | Two real radio buttons in a fieldset, 46px tall. The chosen side is filled. |
| Big button | 132px on phones, 104px on short phones, 188px on desktop. Circle for Save, one tight corner for Ask. Without a vault: outline, lock icon and "Connect a vault first". |
| Recorder | Fills the phone. Shows mode, timer, "Hearing you" or "Quiet right now", voice page, screen-lock warning, Cancel and Stop. The rest of the page is inert. |
| Voice page | Bars 3px wide on a 5px step, ten a second. Silence is a dot. 38px lines while recording, 30px lines on a recording's page, one line in the player. |
| Buttons | 50px tall, 44px in lists. One filled button per group: the mode's colour for recordings and questions, ink elsewhere. Destructive ones have red words. A label ending in "…" asks for confirmation. |
| Recordings | White sheet for "Needs you" and "Working on it". "Saved today" is one line each: title, then a check and the number of notes. |
| History entry | 30px kind mark, title of up to two lines, kind and number of notes, then the time (today and yesterday) or the date. |
| Notification setting | Like a folder: an icon and words for the state, and a button that names the action. Blocked and not-available states show the steps instead. |
| Job state | Always an icon plus words. Only states that need the user get a coloured button. |
| Review | Player, text, then the action bar. The bar says that the text goes to Claude and the audio is deleted. |
| Created note | Title, what was written, folder, tags and links, then Open in Obsidian. |
| Waiting | Named stages and elapsed time. A percentage only for uploads, where bytes sent are known. |
| Error | Tinted block with icon: what happened, what is safe, then a retry. |
| Confirmation | For discarding, deleting, shortening the history period, and allowing or blocking a person. Focus starts on the safe choice. Asking to cancel pauses the recording. |

Marigold is never used for text or thin lines on a light ground; its contrast there is too low.

## Motion

- Presses 120ms, field colour 180ms. Screens do not animate in.
- Three lines being written means "still working". It never suggests how much is left.
- With `prefers-reduced-motion`, transitions and looping marks stop, the level updates twice a second and answers appear whole.

## Accessibility

- Text contrast is at least 4.5:1, control borders and icons at least 3:1, in both themes. Touch targets are at least 44px.
- Focus ring is 3px, in ink, or in the field's text colour inside the dock.
- On each new screen, focus moves to its heading. State changes are announced politely.
- Each view has exactly one `h1`. On desktop, the column that is not in focus uses lower heading levels.
- Set `lang` on transcripts and answers when the language is known.

## For the builder

- Test on a real iPhone what happens to a recording on lock, app switch and incoming call. Request a screen wake lock while recording, and save audio in chunks so an interrupted recording can be kept.
- Ask for persistent storage; audio waiting to upload lives in the browser's storage.
- Upload percentages need `XMLHttpRequest`, since `fetch` does not reliably report upload progress.
- Store about ten loudness values a second with each recording: the voice page and the player need them. Delete them with the audio.
- The entry count in the shorter-period confirmation comes from the server when the dialog opens. Use the same cutoff for the deletion itself.
- Offer notifications only when the browser supports them and permission has not been asked yet. On iPhone that means the app was opened from the home screen.
- Check the iPhone steps for Add to Home Screen and Notifications against the iOS version in use.
- Write dates and times with `Intl.DateTimeFormat`.
- Check the microphone recovery steps against the iOS version in use.
