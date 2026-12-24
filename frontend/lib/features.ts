/**
 * What is switched on. Later steps turn these on; until then their parts stay out of the page.
 * accounts: sign-in, the avatar and handle in the rail foot. feed: the Feed in the rail and on the tab bar, and Save in the words of the sign-in,
 * but not the way in: `/` leads a visitor to the feed (app/route.ts), and the shelf has its saved row, whatever this says. share: the Share buttons and
 * their menu; the addresses /m/ and /s/ answer whatever this says.
 * ownKey: drawing with your own model key. Built, but shown only to a person whom the server lets use one: ask `mayUseOwnKey` (lib/me.tsx), not this.
 */
export const FEATURES = { accounts: true, feed: true, share: true, ownKey: true } as const;
export type Features = { readonly [K in keyof typeof FEATURES]: boolean };
