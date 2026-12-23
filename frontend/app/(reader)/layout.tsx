import { preload } from "react-dom";
import { SignInNotice } from "@/components/account/SignInNotice";
import { SomeoneElseNotice } from "@/components/account/SomeoneElseNotice";

// The reader follows the theme (Light, Dark or the system setting) like the rest of the app, in the design B look:
// the page ground with screen-tone dots, the bars as cards. The manga page itself keeps its own paper in both themes.
// The PDF viewer (source/) is the one screen that always uses the night values (.app-reading-room).
// The reader does not use the app frame (no .app-root, no rail); this layout keeps the skip link and two notices: what the server says when a sign-in did not finish, and that somebody else is signed in now.
export default function ReaderLayout({ children }: { children: React.ReactNode }) {
  // The page count in the top bar is Zen Kaku Gothic New 900, which the root layout does not preload.
  // Dela Gothic One (the title, FIN, Sources) and the 400 and 700 faces are already preloaded there.
  preload("/fonts/ui/ZenKakuGothicNew-900-latin.woff2", { as: "font", type: "font/woff2", crossOrigin: "anonymous" });
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <SignInNotice placement="reader" />
      <SomeoneElseNotice placement="reader" />
      {children}
    </>
  );
}
