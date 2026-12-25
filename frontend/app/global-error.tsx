"use client";

// Replaces the root layout when the layout itself fails. It needs its own <html> and <body>, it has no router, and it
// cannot count on the app's stylesheets or CSS modules: everything it needs is in the <style> below, in the head. The
// values are those of app/tokens.css (design B), light by default, dark by the system setting or by the stored choice.
// It is the same page as the crash page (components/shelf/ErrorScreen.tsx) without the app frame: plain links and a plain reload.
import { THEME_SCRIPT } from "@/lib/theme";
import { GITHUB_URL, shelfButton } from "@/lib/words";

/** The night values of tokens.css: written once, used for "the person chose Dark" and for "the system is dark". */
const DARK = [
  "--app-paper:#0E1424", "--app-card:#161F36", "--app-ink:#F2E9D6", "--app-ink2:#BDB6A6", "--app-line:#F2E9D6",
  "--app-shadow:#2C3858", "--app-action:#F26B1D", "--app-on-action:#0E1424", "--app-sky:#7CC8F2", "--app-focus:#8FD3FA",
  "--app-dot:rgba(242,233,214,.15)", "--app-speed:rgba(242,233,214,.11)", "color-scheme:dark",
].join(";");

const STAR =
  "polygon(50.0% 0.0%,58.2% 13.9%,71.7% 5.0%,73.1% 21.1%,89.1% 18.8%,83.3% 33.9%,98.7% 38.9%,87.0% 50.0%,98.7% 61.1%,83.3% 66.1%,89.1% 81.2%,73.1% 78.9%,71.7% 95.0%,58.2% 86.1%,50.0% 100.0%,41.8% 86.1%,28.3% 95.0%,26.9% 78.9%,10.9% 81.2%,16.7% 66.1%,1.3% 61.1%,13.0% 50.0%,1.3% 38.9%,16.7% 33.9%,10.9% 18.8%,26.9% 21.1%,28.3% 5.0%,41.8% 13.9%)";
const TORN =
  "polygon(0% 0.0%,7% 4.2%,0% 8.3%,7% 12.5%,0% 16.7%,7% 20.8%,0% 25.0%,7% 29.2%,0% 33.3%,7% 37.5%,0% 41.7%,7% 45.8%,0% 50.0%,7% 54.2%,0% 58.3%,7% 62.5%,0% 66.7%,7% 70.8%,0% 75.0%,7% 79.2%,0% 83.3%,7% 87.5%,0% 91.7%,7% 95.8%,0% 100.0%,92% 100.0%,100% 95.8%,92% 91.7%,100% 87.5%,92% 83.3%,100% 79.2%,92% 75.0%,100% 70.8%,92% 66.7%,100% 62.5%,92% 58.3%,100% 54.2%,92% 50.0%,100% 45.8%,92% 41.7%,100% 37.5%,92% 33.3%,100% 29.2%,92% 25.0%,100% 20.8%,92% 16.7%,100% 12.5%,92% 8.3%,100% 4.2%,92% 0.0%)";

const CSS = `
@font-face{font-family:"Dela Gothic One";src:url("/fonts/ui/DelaGothicOne-400-latin.woff2") format("woff2");font-weight:400;font-display:swap}
@font-face{font-family:"Zen Kaku Gothic New";src:url("/fonts/ui/ZenKakuGothicNew-400-latin.woff2") format("woff2");font-weight:400;font-display:swap}
@font-face{font-family:"Zen Kaku Gothic New";src:url("/fonts/ui/ZenKakuGothicNew-700-latin.woff2") format("woff2");font-weight:700;font-display:swap}
:root{color-scheme:light;--app-paper:#F4EFE3;--app-card:#FBF8F1;--app-ink:#17140F;--app-ink2:#4A4438;--app-line:#17140F;--app-shadow:#17140F;--app-action:#F26B1D;--app-on-action:#17140F;--app-sky:#5BB8EA;--app-focus:#1560B8;--app-dot:rgba(23,20,15,.20);--app-speed:rgba(23,20,15,.13);--app-fixed-ink:#17140F;--app-font-ui:"Zen Kaku Gothic New",system-ui,sans-serif;--app-font-display:"Dela Gothic One",system-ui,sans-serif}
:root[data-theme="dark"]{${DARK}}
@media (prefers-color-scheme: dark){:root:not([data-theme="light"]){${DARK}}}
*{box-sizing:border-box}
body{margin:0;background:var(--app-paper);color:var(--app-ink);font-family:var(--app-font-ui);line-height:1.5}
.ge-main{display:flex;align-items:center;min-height:100vh;min-height:100dvh;padding:40px 96px;overflow:hidden}
.ge-box{position:relative;isolation:isolate;display:flex;flex-direction:column;align-items:flex-start;gap:20px;max-width:620px}
.ge-lines{position:absolute;left:30%;top:30%;width:1500px;height:1500px;transform:translate(-50%,-50%);z-index:-1;background:repeating-conic-gradient(from 0deg,var(--app-speed) 0deg 1.4deg,transparent 1.4deg 6deg);-webkit-mask-image:radial-gradient(closest-side,transparent 40%,#000 78%,#000 86%,transparent 100%);mask-image:radial-gradient(closest-side,transparent 40%,#000 78%,#000 86%,transparent 100%)}
.ge-torn{position:absolute;z-index:-1;right:-260px;top:-60px;width:200px;height:300px;border:3px solid var(--app-line);clip-path:${TORN};background-color:var(--app-card);background-image:repeating-linear-gradient(-45deg,var(--app-dot) 0 2px,transparent 2px 8px);transform:rotate(9deg)}
.ge-star{position:relative;flex:none;width:300px;height:190px;transform:rotate(-7deg)}
.ge-star i{position:absolute;display:block;clip-path:${STAR}}
.ge-star .e{inset:0;background:var(--app-line)}
.ge-star .f{inset:6px;background:var(--app-sky)}
.ge-star b{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-family:var(--app-font-display);font-weight:400;font-size:54px;line-height:1;color:var(--app-fixed-ink)}
.ge-h1{position:relative;margin:0;font-family:var(--app-font-display);font-weight:400;font-size:48px;line-height:1.1;letter-spacing:.005em}
.ge-p{position:relative;margin:0;font-size:20px;line-height:1.45}
.ge-actions{position:relative;display:flex;flex-wrap:wrap;gap:14px;align-self:stretch}
.ge-btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:56px;padding:0 28px;border:3px solid var(--app-line);border-radius:6px;background:var(--app-card);color:var(--app-ink);box-shadow:4px 4px 0 var(--app-shadow);font-family:var(--app-font-ui);font-size:18px;font-weight:700;line-height:1.2;text-align:center;text-decoration:none;white-space:nowrap;cursor:pointer}
.ge-btn svg{flex:none;width:22px;height:22px}
.ge-btn:active{box-shadow:none;transform:translate(4px,4px)}
.ge-btn:focus-visible,.ge-note a:focus-visible{outline:3px solid var(--app-focus);outline-offset:3px}
.ge-primary{background:var(--app-action);color:var(--app-on-action)}
.ge-note{position:relative;margin:0;font-size:16px;line-height:1.5;color:var(--app-ink2);overflow-wrap:anywhere}
.ge-note a{color:inherit;font-weight:700;text-decoration:underline;text-decoration-thickness:2px;text-underline-offset:3px}
@media (max-width:820px){
.ge-main{padding:16px 20px}
.ge-box{gap:16px;max-width:360px}
.ge-lines{width:560px;height:560px;left:40%}
.ge-torn{right:-70px;top:-40px;width:110px;height:170px}
.ge-star{width:230px;height:150px}
.ge-star b{font-size:42px}
.ge-h1{font-size:30px}
.ge-p{font-size:17px}
.ge-actions{gap:12px}
.ge-actions>*{width:100%}
}
`;

const ICON = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2.4, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true, focusable: false } as const;

export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  if (typeof console !== "undefined") console.error(error);
  return (
    // suppressHydrationWarning: the theme script adds data-theme to <html> before React runs.
    <html lang="en" suppressHydrationWarning>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>Error | PanelSummary</title>
        <style dangerouslySetInnerHTML={{ __html: CSS }} />
        {/* the root layout's own script, with its own key: it sets data-theme before the first paint */}
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>
        <main id="main" className="ge-main">
          <div className="ge-box">
            <span aria-hidden="true" className="ge-lines" />
            <span aria-hidden="true" className="ge-torn" />
            <span aria-hidden="true" className="ge-star">
              <i className="e" />
              <i className="f" />
              <b>KRAK!</b>
            </span>
            <h1 className="ge-h1">Something broke on this page.</h1>
            <p className="ge-p">Your books and pages are safe. Reload to try again.</p>
            <div className="ge-actions">
              <button type="button" className="ge-btn ge-primary" onClick={() => window.location.reload()}>
                <svg {...ICON}>
                  <path d="M20 11a8 8 0 1 0-2.3 5.7" />
                  <path d="M20 4v7h-7" />
                </svg>
                <span>Reload</span>
              </button>
              <a href="/shelf" className="ge-btn">
                <svg {...ICON}>
                  <path d="M5 4v15M10 4v15M14.5 5l4 14M3 20h18" />
                </svg>
                {/* the root layout failed, so nobody has answered who this is: the neutral word */}
                <span>{shelfButton(false)}</span>
              </a>
            </div>
            <p className="ge-note">
              If it keeps happening, it’s on our side.{error.digest ? ` Error ID ${error.digest}.` : ""}{" "}
              <a href={`${GITHUB_URL}/issues/new`} rel="noopener noreferrer">
                Report it on GitHub
              </a>
            </p>
          </div>
        </main>
      </body>
    </html>
  );
}
