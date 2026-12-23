/**
 * What is switched on. Later steps turn these on; until then their parts stay out of the page.
 * accounts: sign-in, the avatar and handle in the rail foot. feed: the Feed in the rail and on the tab bar, and Save in the words of the sign-in,
 * but not the way in: `/` leads a visitor to the feed (app/route.ts), and the shelf has its saved row, whatever this says. share: sharing a volume.
 * ownKey: drawing with your own model key (the link to Settings beside "Draw with", and the words that offer a key).
 */
export const FEATURES = { accounts: true, feed: true, share: false, ownKey: false } as const;
export type Features = { readonly [K in keyof typeof FEATURES]: boolean };
