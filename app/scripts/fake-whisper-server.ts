/** Local testing only (never in the image): the fake Whisper on its own. Prints its address. */
import { heard, startFakeWhisper } from '../src/lib/server/recordings/fake-whisper.ts';

const fake = await startFakeWhisper();
fake.reply = heard('smoke test words');
console.log(fake.url);
