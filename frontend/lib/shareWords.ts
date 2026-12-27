/** The words of the share menu. They stand in a file of their own because the menu does: it is loaded when somebody opens it, and no page is larger for it. */
export const SHARE_MENU = {
  label: (title: string): string => `Share ${title}`,
  preview: "How the link looks in a chat",
  /** In the picture's place, when the server does not give it. */
  noPicture: "The chat may show no picture now.",
  what: "What to share",
  manga: "Whole manga",
  page: (n: number): string => `This page (page ${n})`,
  link: "Link",
  copy: "Copy link",
  copied: "Copied!",
  burst: "SNAP!",
  toldCopied: "Link copied.",
  /** The browser did not let us: the link stands marked in its field. */
  notCopied: "Your browser did not copy the link. It is selected here, so you can copy it yourself.",
  to: "Share to",
  moreName: "More: the share menu of this device",
  public: "Public: it also shows in the feed.",
  private: "This manga is private.",
  privateLine: "Only you, the site owner and people with this link can read it. It never shows in the feed.",
  make: "Make a secret link",
  making: "Making the link",
  none: "There is no link yet, so only you and the site owner can open it.",
  /** The same two for the site owner's own manga. */
  privateLineSiteOwner: "Only you and people with this link can read it. It never shows in the feed.",
  noneSiteOwner: "There is no link yet, so only you can open it.",
  toldMade: "The secret link is ready.",
  notMade: "Making the link did not work. Try again.",
  off: "Turn off this link",
  offLine: "Turning it off breaks every copy of this link you shared. You can make a new one after.",
  offAsk: "Turn off this link?",
  offYes: "Turn it off",
  offNo: "Keep the link",
  goingOff: "Turning it off",
  toldOff: "The link is off.",
  notOff: "The link is still on. Try again.",
  /** Turn off is not answered yet, and nobody is kept waiting for it any longer. */
  notYet: "We can't tell yet if the link is off.",
  /** What is true could not be read. */
  notKnown: "We could not tell if there is a secret link.",
  /** The same after a press on Make or Turn off. */
  unclear: "We could not tell if this worked.",
  again: "Try again",
  signedOut: "You are not signed in here any more.",
} as const;
