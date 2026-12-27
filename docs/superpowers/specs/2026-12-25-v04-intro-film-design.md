# v0.4: the first-visit film. Design

Approved by the owner on 25 December 2026 (the five scenes on 24 December). The plan of the build is `docs/superpowers/plans/2026-12-25-v04-intro-film.md`.

**What it is for.** Somebody opens PanelSummary for the first time. In about 20 seconds they see what it does, see a real example, and know how to make their own.

**What they see.** Five scenes: the PDF drops (3 s), the words fly out (4 s), the pen draws a real page (6 s), the pages turn (4 s), "YOUR TURN!" (stays). On a phone one scene fills the screen. On a computer one wide manga page fills up panel by panel. No sound.

**One change to the words.** The first draft of scene 5 said "Choose the pages and press Generate." On the site nobody has to choose pages, so step 2 is: **Press "Generate manga".**

## When it plays
- Once in each browser, for a visitor who is not signed in and who opens the front page or the feed.
- Never over a link that somebody was sent, never over another page, never after coming back from a sign-in.
- "Watch the intro" in Settings, under About, plays it again.
- The browser keeps one small note, "seen". It is not sent to our server.

## How it behaves
- It plays by itself. A tap, a click, Space or the right arrow jumps to the next scene. Skip and Escape end it.
- It stops while the tab is in the background.
- **Add a PDF** opens the sign-in and then the upload page. **Read the example first** opens the sample manga; when no sample is installed, the button is not there.
- The feed loads behind it, so there is no wait at the end.
- For people who have "reduce motion" switched on, nothing moves: they get the still scenes and go on by tapping.
- A screen reader reads the four sentences and the three steps.
- When something in it fails to load, it does not show, and the feed opens as usual.

## Ways to build it
- **The site draws it (picked).** Sharp on every screen, about 150 kB, fetched only by those who see it. Words stay real text.
- A video file. Two files of 2 to 5 MB, for phone and computer. An iPhone that saves battery does not start it by itself.
- A ready-made animation package. More weight for every visitor, and one more outside part to keep safe.

## What must not happen
- The feed gets slower for people who don't see the film (at most 3 kB more).
- Somebody can't get out of it, or sees it twice.
- It promises something that the site does not do.

## Work
One part, one pull request, after step 4 because both change the feed. Checked on a phone and a computer, light and dark, in Chrome and in Safari's engine, with slow internet, with the keyboard, and with "reduce motion". It goes live together with step 4.

**Decided with it:** visitors only, not people who are signed in. No sound. It comes after step 4.

## Calls of the builder
- "Once in each browser" starts to count when the first scene shows. A person who closes the tab in scene 2 has seen it.
- A browser that keeps nothing (some private windows) gets no film: it would play at every visit.
- "Add a PDF" leads to `/upload`, as the feed's own button does; a visitor is asked to sign in there. While members can't make manga, the button is not there.
- The film looks the same in the light and the dark theme: its pages are paper.
- While the film loads, a plain cover of its paper stands over the feed, for 4 seconds at most. So nothing pops up over a feed that somebody has started to read.
