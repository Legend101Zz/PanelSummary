/**
 * What is switched on. Later steps turn these on; until then their parts stay out of the page.
 * accounts: sign-in, the avatar and handle in the rail foot. feed: the Feed in the rail and on the tab bar. share: sharing a volume.
 */
export const FEATURES = { accounts: false, feed: false, share: false } as const;
export type Features = { readonly [K in keyof typeof FEATURES]: boolean };
