import { createContext } from 'svelte';

/** What the history does once an entry of it is deleted. */
const [use, provide] = createContext<(id: string) => Promise<void>>();
export const deleting = { use, provide };
