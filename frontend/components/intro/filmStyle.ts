// Made from film.module.css. Change that one, and run: node scripts/intro/make-style.mjs
export const FILM_STYLE = `
.introfilm-film{--app-paper:#F4EFE3;color-scheme:light;position:fixed;inset:0;z-index:100;background:var(--app-paper);--app-card:#FBF8F1;--app-tint-sun:#F4E5C2;--app-ink:#17140F;--app-ink2:#4A4438;--app-line:#17140F;--app-shadow:#17140F;--app-action:#F26B1D;--app-on-action:#17140F;--app-sky:#5BB8EA;--app-sky-soft:#CBE7F7;--app-focus:#1560B8;--app-dot:rgba(23,20,15,0.20);--app-sun:#F2C849;height:100dvh;overflow:hidden;color:var(--app-ink);font-family:var(--app-font-ui);font-weight:700;line-height:1.4;cursor:pointer;user-select:none;-webkit-user-select:none;touch-action:manipulation;-webkit-tap-highlight-color:transparent}
.introfilm-film:focus{outline:none}
.introfilm-film[data-scene="5"]{cursor:default}
.introfilm-top{position:absolute;z-index:2;top:env(safe-area-inset-top,0px);left:max(20px,env(safe-area-inset-left,0px));right:max(16px,env(safe-area-inset-right,0px));display:flex;align-items:center;justify-content:space-between;gap:12px;padding-top:18px}
.introfilm-marks{flex:0 1 calc(100% - 96px);display:flex;gap:6px}
.introfilm-marks i{position:relative;flex:1;height:6px;border:2px solid var(--app-ink);border-radius:4px;background:var(--app-card)}
.introfilm-marks b{position:absolute;inset:-1px;background:var(--app-ink);transform:scaleX(0);transform-origin:left}
.introfilm-marks [data-play="now"] b{transform:scaleX(0.55)}
.introfilm-marks [data-play="done"]{background:var(--app-ink)}
.introfilm-marks [data-play="done"] b{transform:none}
.introfilm-name{display:none}
.introfilm-top .introfilm-skip,.introfilm-top .introfilm-forward{flex:none;padding:0 16px}
.introfilm-top .introfilm-forward{margin-left:auto}
.introfilm-board{position:absolute;inset:0}
.introfilm-scene{position:absolute;inset:0}
.introfilm-scene[data-play="none"]{display:none}
.introfilm-edge{display:none}
.introfilm-panel{--from:polygon(0% 0%,0% 0%,-40% 100%,0% 100%);position:absolute;inset:0;clip-path:polygon(0% 0%,100% 0%,100% 100%,0% 100%);isolation:isolate;overflow:hidden;container-type:size}
.introfilm-back{position:absolute;inset:0}
.introfilm-burst{position:absolute;left:50%;top:var(--burst-top);width:var(--burst-size);height:var(--burst-size);transform:translate(-50%,-50%) rotate(0deg) scale(1);background:repeating-conic-gradient(from 0deg,var(--burst) 0deg 1.4deg,transparent 1.4deg 6deg);-webkit-mask-image:radial-gradient(closest-side,transparent var(--burst-from),#000 var(--burst-full));mask-image:radial-gradient(closest-side,transparent var(--burst-from),#000 var(--burst-full))}
.introfilm-view{--s:min(100cqw / 390,100cqh / 844);position:absolute;inset:calc(72px + env(safe-area-inset-top,0px)) 0 0;display:flex;flex-direction:column;padding:calc(20 * var(--s)) max(20px,env(safe-area-inset-right,0px)) env(safe-area-inset-bottom,0px) max(20px,env(safe-area-inset-left,0px))}
.introfilm-line{flex:none;position:relative;align-self:center;width:min(100%,max(350px,350 * var(--s)));z-index:1;padding:8px 14px;border:3px solid var(--app-ink);background:var(--app-card);box-shadow:4px 4px 0 var(--app-ink);font-size:clamp(18px,25 * var(--s),32px);font-weight:900;line-height:1.2;text-wrap:balance}
.introfilm-picture{flex:1;min-height:0;position:relative;margin:6px -20px 0;container-type:size;-webkit-text-size-adjust:none;text-size-adjust:none}
.introfilm-frame{--w:390;--h:694;--u:min(100cqw / var(--w),100cqh / var(--h));position:absolute;inset:0;margin:auto;width:calc(var(--w) * var(--u));height:calc(var(--h) * var(--u))}
.introfilm-frame>*{position:absolute;left:calc((var(--x) - var(--from-x,0)) * var(--u));top:calc((var(--y) - var(--from-y,0)) * var(--u))}
.introfilm-frame>svg{width:calc(var(--wide) * var(--u))}
.introfilm-frame svg{fill:none;stroke:var(--app-ink);stroke-linejoin:round;overflow:visible}
.introfilm-frame>.introfilm-sfx{left:var(--left,auto);right:var(--right,auto);font:400 calc(var(--size) * var(--u)) / 1 var(--app-font-display);white-space:nowrap;text-shadow:calc(4 * var(--u)) calc(4 * var(--u)) 0 var(--app-sky);--at:rotate(var(--tilt,-8deg)) skewX(-8deg);transform:var(--at) scale(1)}
.introfilm-page{width:calc(var(--wide) * var(--u));aspect-ratio:2 / 3;border:calc(3 * var(--u)) solid var(--app-ink);background:var(--app-page-paper);box-shadow:calc(7 * var(--u)) calc(7 * var(--u)) 0 var(--app-ink)}
.introfilm-page img{position:absolute;inset:0;width:100%;height:100%}
.introfilm-drop{--burst:rgba(23,20,15,0.16);--burst-size:150cqmax;--burst-from:34%;--burst-full:70%;--burst-top:54%}
.introfilm-drop .introfilm-back{background-color:var(--app-sky-soft)}
.introfilm-pdf{--from-top:-185%;--x:78;--y:120;--wide:234;--high:354;--room:35;--size:25;width:calc(var(--wide) * var(--u));height:calc(var(--high) * var(--u));padding:calc(var(--room) * var(--u));border:calc(4 * var(--u)) solid var(--app-ink);background:var(--app-card);box-shadow:calc(9 * var(--u)) calc(9 * var(--u)) 0 var(--app-ink);font:400 calc(var(--size) * var(--u)) / 1.1 var(--app-font-display);transform:translateY(0%) rotate(7deg)}
.introfilm-pdf b{display:block;margin-bottom:0.5em;font-weight:400}
.introfilm-pdf i{display:block;height:0.22em;margin:0.42em 0;background:var(--app-ink);opacity:0.35}
.introfilm-pdf i:nth-of-type(10){width:60%}
.introfilm-tag{position:absolute;right:-1.5em;top:-0.7em;padding:0.4em 0.55em;border:calc(3 * var(--u)) solid var(--app-ink);background:var(--app-sun);font-size:0.85em;line-height:1}
.introfilm-impact{--x:31;--y:467;--wide:335;stroke-width:4;stroke-linecap:round}
.introfilm-drop .introfilm-sfx{--left:calc(27 * var(--u));--y:487;--size:66;--tilt:-9deg}
.introfilm-fly{--burst:rgba(23,20,15,0.16);--burst-size:196cqmax;--burst-from:29.5%;--burst-full:61%;--burst-top:96%}
.introfilm-fly .introfilm-back{background-color:var(--app-card)}
.introfilm-word{--x:var(--high-x);--y:var(--high-y);--tilt:var(--high-tilt);--size:calc(18.5 * var(--high-times));font-size:calc(var(--size) * var(--u));white-space:nowrap;transform:translate(0px,0px) rotate(var(--tilt)) scale(1)}
.introfilm-fly{--mouth-x:195;--mouth-y:500}
.introfilm-open{--x:23;--y:469;--wide:343;stroke-width:5}
.introfilm-frame .introfilm-open{fill:var(--app-card)}
.introfilm-open .introfilm-text{fill:none;stroke-width:4;stroke-opacity:0.4}
.introfilm-fly .introfilm-sfx{--right:calc(27 * var(--u));--y:407;--size:42}
.introfilm-draw .introfilm-back{background-color:var(--app-tint-sun)}
.introfilm-draw .introfilm-frame{--h:664}
.introfilm-draw .introfilm-page{--x:39;--y:14;--wide:312}
.introfilm-first{clip-path:inset(0 0 55.6%)}
.introfilm-pencil{opacity:0.16}
.introfilm-second{clip-path:polygon(3.5% 45%,54.2% 45%,54.2% 66%,3.5% 79%,3.5% 66%,3.5% 66%)}
.introfilm-frames{position:absolute;inset:0;width:100%;stroke-width:6}
.introfilm-frames line{stroke-linecap:square;transform-box:fill-box}
.introfilm-next{stroke-dasharray:16 14;opacity:0.5}
.introfilm-pen{position:absolute;left:36%;top:29%;width:30%;stroke-width:5;transform:translate(0%,0%) rotate(24deg);transform-origin:50% 97%}
.introfilm-frame .introfilm-pen{fill:var(--app-card)}
.introfilm-pen .introfilm-barrel{fill:var(--app-sun)}
.introfilm-pen .introfilm-ring{fill:var(--app-ink)}
.introfilm-draw .introfilm-sfx{--right:calc(20 * var(--u));--y:537;--size:38}
.introfilm-turn{--burst:rgba(244,239,227,0.28);--burst-size:170cqmax;--burst-from:34%;--burst-full:70%;--burst-top:55%}
.introfilm-turn .introfilm-back{background-color:var(--app-ink)}
.introfilm-turn .introfilm-page{--wide:242;transform:translate(0px,0px) rotate(var(--tilt))}
.introfilm-turn .introfilm-page:nth-child(1){--x:129;--y:95;--tilt:12deg}
.introfilm-turn .introfilm-page:nth-child(2){--x:74;--y:69;--tilt:3deg}
.introfilm-turn .introfilm-page:nth-child(3){--x:23;--y:86;--tilt:-7deg}
.introfilm-turn{--front-x:23;--front-y:86}
.introfilm-turn .introfilm-sfx b{display:inline-block;font-weight:400}
.introfilm-turn .introfilm-sfx{--right:calc(27 * var(--u));--y:542;--size:46;--tilt:-7deg;color:var(--app-card)}
.introfilm-yours{--burst:rgba(91,184,234,0.5);--burst-size:160cqmax;--burst-from:32%;--burst-full:66%;--burst-top:22%}
.introfilm-yours .introfilm-back{background-color:var(--app-paper)}
.introfilm-steps,.introfilm-actions{align-self:center;width:min(100%,max(342px,342 * var(--s)))}
.introfilm-yours .introfilm-view{overflow:hidden auto;overscroll-behavior:contain;padding:calc(55 * var(--s)) max(24px,env(safe-area-inset-right,0px)) calc(34 * var(--s) + env(safe-area-inset-bottom,0px)) max(24px,env(safe-area-inset-left,0px))}
.introfilm-title{flex:none;width:min-content;margin:0 auto calc(73 * var(--s));font:400 calc(56 * var(--s)) / 1 var(--app-font-display);text-align:center;text-shadow:4px 4px 0 var(--app-sky);--at:rotate(-4deg);transform:var(--at) scale(1);-webkit-text-size-adjust:none;text-size-adjust:none}
.introfilm-steps{display:grid;gap:calc(16 * var(--s));font-size:clamp(16px,19 * var(--s),26px);line-height:1.3}
.introfilm-steps li{display:flex;align-items:center;gap:12px}
.introfilm-steps b{flex:none;display:grid;place-items:center;--box:max(28px,42 * var(--s));width:var(--box);height:var(--box);border:3px solid var(--app-ink);background:var(--app-sun);font:400 calc(0.48 * var(--box)) / 1 var(--app-font-display);-webkit-text-size-adjust:none;text-size-adjust:none}
.introfilm-actions{display:grid;gap:12px;margin-top:auto;padding-top:20px}
.introfilm-actions .introfilm-action{min-height:52px;font-size:18px;white-space:normal}
@media (max-width:820.98px),(max-height:559.98px){
.introfilm-film[data-scene="4"]{--app-focus:#8FD3FA}
.introfilm-film[data-scene="4"] .introfilm-marks i{border-color:var(--app-card);background:transparent}
.introfilm-film[data-scene="4"] .introfilm-marks b,.introfilm-film[data-scene="4"] .introfilm-marks [data-play="done"]{background:var(--app-card)}
}
@media (min-width:821px) and (min-height:560px),(min-aspect-ratio:1/1){
.introfilm-pdf{--from-top:-150%;--x:206;--y:72;--wide:170;--high:257;--room:46;--size:21}
.introfilm-pdf i:nth-of-type(6){width:60%}
.introfilm-pdf i:nth-of-type(n+7){display:none}
.introfilm-impact{--x:144;--y:305;--wide:309}
.introfilm-drop .introfilm-frame{--w:515;--h:378}
.introfilm-drop .introfilm-sfx{--left:calc(26 * var(--u));--y:267;--size:62}
.introfilm-fly .introfilm-frame{--w:887;--h:378}
.introfilm-word{--x:var(--broad-x);--y:var(--broad-y);--tilt:var(--broad-tilt);--size:calc(21 * var(--broad-times))}
.introfilm-fly{--mouth-x:443;--mouth-y:262}
.introfilm-open{--x:248;--y:217;--wide:390}
.introfilm-fly .introfilm-sfx{--right:calc(53 * var(--u));--y:271;--size:46}
.introfilm-draw .introfilm-frame{--w:507;--h:391}
.introfilm-draw .introfilm-page{--x:177;--y:35;--wide:289}
.introfilm-draw .introfilm-sfx{--left:calc(18 * var(--u));--right:auto;--y:290;--size:29}
.introfilm-turn .introfilm-frame{--w:446;--h:391}
.introfilm-turn .introfilm-page{--wide:205}
.introfilm-turn .introfilm-page:nth-child(1){--x:201;--y:149;--tilt:13deg}
.introfilm-turn .introfilm-page:nth-child(2){--x:125;--y:137}
.introfilm-turn .introfilm-page:nth-child(3){--x:49;--y:145}
.introfilm-turn{--front-x:49;--front-y:145}
.introfilm-turn .introfilm-sfx{--right:calc(31 * var(--u));--y:74;--size:30}
}
@media (min-aspect-ratio:1/1) and (max-width:820.98px),(min-aspect-ratio:1/1) and (max-height:559.98px){
.introfilm-view{--s:min(100cqw / 844,100cqh / 390);flex-direction:row;align-items:center;gap:20px;padding-top:0;padding-bottom:max(10px,env(safe-area-inset-bottom,0px))}
.introfilm-line{flex:0 1 auto;width:auto;max-width:34%;font-size:clamp(18px,24 * var(--s),32px)}
.introfilm-picture{align-self:stretch;margin:0}
.introfilm-fly .introfilm-line,.introfilm-draw .introfilm-line{max-width:30%}
.introfilm-drop .introfilm-frame{--from-y:44;--h:334}
.introfilm-fly .introfilm-frame{--from-x:66;--w:786}
.introfilm-draw .introfilm-frame{--from-y:22;--h:460}
.introfilm-turn .introfilm-frame{--from-y:60;--h:424}
.introfilm-yours .introfilm-view{display:grid;grid-template:auto auto / 1.1fr 1fr;align-content:start;align-content:safe center;align-items:start;gap:calc(26 * var(--s)) 32px;padding-top:10px;padding-bottom:max(16px,env(safe-area-inset-bottom,0px))}
.introfilm-title{justify-self:start;width:auto;margin:0;font-size:calc(40 * var(--s));white-space:nowrap}
.introfilm-steps,.introfilm-actions{width:auto}
.introfilm-steps{gap:calc(10 * var(--s))}
.introfilm-actions{grid-area:1 / 2 / 3 / 3;align-self:center;margin:0;padding:0}
}
@media (min-aspect-ratio:1/1) and (max-height:259.98px){
.introfilm-line,.introfilm-fly .introfilm-line,.introfilm-draw .introfilm-line{max-width:42%;padding:4px 10px;font-size:16px;line-height:1.2}
}
@media (min-width:821px) and (min-height:560px){
.introfilm-film{--head:max(9%,76px)}
.introfilm-top{top:0;left:2.2%;right:2.2%;height:calc(var(--head) - 5px);padding:0}
.introfilm-marks{flex:0 1 min(420px,34%)}
.introfilm-name{display:block;position:absolute;left:0;right:0;font:400 24px/1 var(--app-font-display);text-align:center;pointer-events:none;-webkit-text-size-adjust:none;text-size-adjust:none}
.introfilm-board{inset:var(--head) 0 3.5%}
.introfilm-scene,.introfilm-scene[data-play="none"]{display:block;inset:auto;left:var(--panel-left);top:var(--panel-top);width:var(--panel-width);height:var(--panel-height)}
.introfilm-panel{--from:var(--panel-from);clip-path:var(--panel-cut)}
.introfilm-edge{display:block;position:absolute;inset:0;width:100%;height:100%;overflow:visible;pointer-events:none}
.introfilm-edge polygon{fill:none;stroke:var(--app-ink);stroke-width:6}
.introfilm-scene[data-play="none"] .introfilm-edge{opacity:0.3}
.introfilm-scene[data-play="none"] .introfilm-edge polygon{stroke-width:3;stroke-dasharray:9 9}
.introfilm-view{inset:0;display:block;padding:0}
.introfilm-drop .introfilm-view{--s:min(100cqw / 515,100cqh / 378)}
.introfilm-fly .introfilm-view{--s:min(100cqw / 887,100cqh / 378)}
.introfilm-draw .introfilm-view{--s:min(100cqw / 507,100cqh / 391)}
.introfilm-turn .introfilm-view{--s:min(100cqw / 446,100cqh / 391)}
.introfilm-line{position:absolute;left:calc(22 * var(--s));top:calc(22 * var(--s));width:max-content;max-width:calc(100% - 44 * var(--s));padding:calc(8 * var(--s)) calc(14 * var(--s));font-size:max(16px,21 * var(--s))}
.introfilm-fly .introfilm-line{left:calc(70 * var(--s))}
.introfilm-draw .introfilm-line{top:calc(20 * var(--s));max-width:7.2em}
.introfilm-turn .introfilm-line{left:calc(20 * var(--s));top:calc(20 * var(--s))}
.introfilm-picture{position:absolute;inset:0;margin:0}
.introfilm-yours .introfilm-view{--s:min(100cqw / 461,100cqh / 391);display:flex;padding:calc(23 * var(--s)) calc(30 * var(--s)) calc(22 * var(--s)) max(30 * var(--s),5.6cqw + 5px)}
.introfilm-title{width:auto;margin:0 auto calc(22 * var(--s));font-size:calc(40 * var(--s));white-space:nowrap}
.introfilm-steps,.introfilm-actions{width:auto;align-self:stretch}
.introfilm-steps{gap:calc(7 * var(--s));font-size:max(16px,17 * var(--s))}
.introfilm-steps b{--box:max(22px,38 * var(--s))}
.introfilm-actions{gap:calc(9 * var(--s));padding-top:4px}
.introfilm-actions .introfilm-action{min-height:max(44px,48 * var(--s));font-size:max(16px,17 * var(--s))}
}
@media (min-width:821px) and (max-width:999.98px) and (min-height:560px),(min-width:821px) and (min-height:560px) and (max-height:659.98px){
.introfilm-fly .introfilm-line{left:calc(5cqw + 8px);top:8px}
.introfilm-word:nth-child(8){--y:86}
.introfilm-draw .introfilm-line{max-width:10.9em}
.introfilm-steps{gap:3px}
}
.introfilm-marks [data-play="now"] b{animation:introfilm-fill var(--time) linear backwards}
.introfilm-scene[data-play="now"] .introfilm-panel{animation:introfilm-wipe 320ms cubic-bezier(.6,0,.2,1) backwards}
.introfilm-scene[data-play="now"] .introfilm-edge{animation:introfilm-ink 200ms backwards}
.introfilm-scene[data-play="now"] .introfilm-line{animation:introfilm-say 240ms 260ms ease-out backwards}
.introfilm-scene[data-play="now"] .introfilm-burst{animation:introfilm-rays var(--time) linear backwards}
@keyframes introfilm-fill{from{transform:scaleX(0)}}
@keyframes introfilm-wipe{from{clip-path:var(--from)}}
@keyframes introfilm-ink{from{opacity:0.3}}
@keyframes introfilm-say{from{opacity:0;transform:translateY(-40%)}}
@keyframes introfilm-rays{from{opacity:0;transform:translate(-50%,-50%) rotate(-10deg) scale(0.6);animation-timing-function:ease-out}10%{opacity:1;transform:translate(-50%,-50%) rotate(-9deg) scale(1)}}
@keyframes introfilm-spring{from{transform:var(--at) scale(0);animation-timing-function:ease-out}45%{transform:var(--at) scale(1.15)}72%{transform:var(--at) scale(0.95)}}
.introfilm-drop[data-play="now"]{animation:introfilm-shake 160ms 850ms linear}
.introfilm-drop[data-play="now"] .introfilm-burst{animation-delay:850ms;animation-duration:calc(var(--time) - 850ms)}
.introfilm-drop[data-play="now"] .introfilm-pdf{animation:introfilm-fall 780ms 250ms backwards}
.introfilm-drop[data-play="now"] .introfilm-impact{animation:introfilm-burst-out 200ms 850ms ease-out backwards}
.introfilm-drop[data-play="now"] .introfilm-sfx{animation:introfilm-spring 420ms 870ms backwards}
@keyframes introfilm-fall{from{transform:translateY(var(--from-top)) rotate(-10deg);animation-timing-function:cubic-bezier(.45,0,.9,.65)}77%{transform:translateY(0%) rotate(7deg);animation-timing-function:ease-out}88%{transform:translateY(-3%) rotate(5.4deg);animation-timing-function:ease-in}}
@keyframes introfilm-shake{20%{transform:translate(-8px,7px) scale(1.02)}50%{transform:translate(7px,-5px) scale(1.02)}78%{transform:translate(-4px,3px) scale(1.01)}}
@keyframes introfilm-burst-out{from{opacity:0;transform:scale(0.5)}}
.introfilm-fly[data-play="now"] .introfilm-open{animation:introfilm-rise 360ms 140ms cubic-bezier(.2,1.4,.4,1) backwards}
.introfilm-fly[data-play="now"] .introfilm-word{animation:introfilm-leave 560ms calc(480ms + var(--nth) * 220ms) cubic-bezier(.16,.9,.3,1.12) backwards}
.introfilm-fly[data-play="now"] .introfilm-sfx{animation:introfilm-spring 420ms 600ms backwards}
@keyframes introfilm-rise{from{transform:translateY(115%)}}
@keyframes introfilm-leave{from{opacity:0;transform:translate(calc((var(--mouth-x) - var(--x)) * var(--u) - 50%),calc((var(--mouth-y) - var(--y)) * var(--u) - 50%)) rotate(0deg) scale(0.2)}12%{opacity:1}}
.introfilm-draw[data-play="now"] .introfilm-page{animation:introfilm-put 340ms 60ms ease-out backwards}
.introfilm-draw[data-play="now"] .introfilm-frames line{animation:introfilm-across 220ms 600ms linear backwards;transform-origin:0% 50%}
.introfilm-draw[data-play="now"] .introfilm-frames line:nth-of-type(2){animation:introfilm-down 300ms 820ms linear backwards;transform-origin:50% 0%}
.introfilm-draw[data-play="now"] .introfilm-frames line:nth-of-type(3){animation-delay:1120ms;transform-origin:100% 50%}
.introfilm-draw[data-play="now"] .introfilm-frames line:nth-of-type(4){animation:introfilm-down 300ms 1340ms linear backwards;transform-origin:50% 100%}
.introfilm-draw[data-play="now"] .introfilm-pen{animation:introfilm-pen 5000ms 300ms linear backwards}
.introfilm-draw[data-play="now"] .introfilm-second{animation:introfilm-art 5000ms 300ms linear backwards}
.introfilm-draw[data-play="now"] .introfilm-sfx{animation:introfilm-spring 420ms 640ms backwards,introfilm-again 360ms 2900ms}
@keyframes introfilm-put{from{transform:translateY(9%)}}
@keyframes introfilm-across{from{transform:scaleX(0)}}
@keyframes introfilm-down{from{transform:scaleY(0)}}
@keyframes introfilm-again{40%{transform:var(--at) scale(1.12)}70%{transform:var(--at) scale(0.95)}}
@keyframes introfilm-pen{from{transform:translate(163.33%,-136.15%) rotate(40deg);opacity:0}6%{transform:translate(-156.67%,-59.31%) rotate(18deg);opacity:1}10.4%{transform:translate(10%,-59.31%) rotate(28deg)}16.4%{transform:translate(10%,60.69%) rotate(30deg)}20.8%{transform:translate(-156.67%,60.69%) rotate(20deg)}26.8%{transform:translate(-156.67%,-59.31%) rotate(18deg)}28%{transform:translate(-158.33%,-53.08%) rotate(18deg)}36%{transform:translate(10.67%,-53.08%) rotate(28deg)}36.01%{transform:translate(10.67%,-46.15%) rotate(28deg)}44%{transform:translate(-158.33%,-46.15%) rotate(18deg)}44.01%{transform:translate(-158.33%,-39.23%) rotate(18deg)}52%{transform:translate(10.67%,-39.23%) rotate(28deg)}52.01%{transform:translate(10.67%,-32.31%) rotate(28deg)}60%{transform:translate(-158.33%,-32.31%) rotate(18deg)}60.01%{transform:translate(-158.33%,-25.38%) rotate(18deg)}68%{transform:translate(10.67%,-25.38%) rotate(28deg)}68.01%{transform:translate(10.67%,-18.46%) rotate(28deg)}76%{transform:translate(-158.33%,-18.46%) rotate(18deg)}76.01%{transform:translate(-158.33%,-11.54%) rotate(18deg)}84%{transform:translate(10.67%,-11.54%) rotate(28deg)}84.01%{transform:translate(10.67%,-11.54%) rotate(28deg)}92%{transform:translate(-158.33%,18.46%) rotate(16deg)}}
@keyframes introfilm-art{from,28%{clip-path:polygon(3.5% 45%,54.2% 45%,54.2% 45%,3.5% 45%,3.5% 48%,3.5% 48%)}36%{clip-path:polygon(3.5% 45%,54.2% 45%,54.2% 45%,54.2% 45%,54.2% 48%,3.5% 48%)}36.01%{clip-path:polygon(3.5% 45%,54.2% 45%,54.2% 51%,54.2% 51%,54.2% 48%,3.5% 48%)}44%{clip-path:polygon(3.5% 45%,54.2% 45%,54.2% 51%,3.5% 51%,3.5% 48%,3.5% 48%)}44.01%{clip-path:polygon(3.5% 45%,54.2% 45%,54.2% 51%,3.5% 51%,3.5% 54%,3.5% 54%)}52%{clip-path:polygon(3.5% 45%,54.2% 45%,54.2% 51%,54.2% 51%,54.2% 54%,3.5% 54%)}52.01%{clip-path:polygon(3.5% 45%,54.2% 45%,54.2% 57%,54.2% 57%,54.2% 54%,3.5% 54%)}60%{clip-path:polygon(3.5% 45%,54.2% 45%,54.2% 57%,3.5% 57%,3.5% 54%,3.5% 54%)}60.01%{clip-path:polygon(3.5% 45%,54.2% 45%,54.2% 57%,3.5% 57%,3.5% 60%,3.5% 60%)}68%{clip-path:polygon(3.5% 45%,54.2% 45%,54.2% 57%,54.2% 57%,54.2% 60%,3.5% 60%)}68.01%{clip-path:polygon(3.5% 45%,54.2% 45%,54.2% 63%,54.2% 63%,54.2% 60%,3.5% 60%)}76%{clip-path:polygon(3.5% 45%,54.2% 45%,54.2% 63%,3.5% 63%,3.5% 60%,3.5% 60%)}76.01%{clip-path:polygon(3.5% 45%,54.2% 45%,54.2% 63%,3.5% 63%,3.5% 66%,3.5% 66%)}84%{clip-path:polygon(3.5% 45%,54.2% 45%,54.2% 63%,54.2% 63%,54.2% 66%,3.5% 66%)}84.01%{clip-path:polygon(3.5% 45%,54.2% 45%,54.2% 66%,54.2% 66%,54.2% 66%,3.5% 66%)}92%{clip-path:polygon(3.5% 45%,54.2% 45%,54.2% 66%,3.5% 79%,3.5% 66%,3.5% 66%)}}
.introfilm-turn[data-play="now"] .introfilm-frame{animation:introfilm-pile 420ms 100ms cubic-bezier(.2,.9,.3,1) backwards}
.introfilm-turn[data-play="now"] .introfilm-page{animation:introfilm-fan 460ms 800ms cubic-bezier(.3,1.35,.5,1) backwards}
.introfilm-turn[data-play="now"] .introfilm-page:nth-child(1){animation-delay:1700ms}
.introfilm-turn[data-play="now"] .introfilm-page:nth-child(3){animation:none}
.introfilm-turn[data-play="now"] .introfilm-sfx b{--at:translate(0px);animation:introfilm-spring 380ms 840ms backwards}
.introfilm-turn[data-play="now"] .introfilm-sfx b+b{animation-delay:1740ms}
@keyframes introfilm-pile{from{transform:translateY(120%) rotate(9deg)}}
@keyframes introfilm-fan{from{transform:translate(calc((var(--front-x) - var(--x)) * var(--u)),calc((var(--front-y) - var(--y)) * var(--u))) rotate(-7deg)}}
.introfilm-yours[data-play="now"] .introfilm-title{animation:introfilm-spring 400ms 80ms backwards}
.introfilm-yours[data-play="now"] .introfilm-steps li{animation:introfilm-step 200ms 180ms ease-out backwards}
.introfilm-yours[data-play="now"] .introfilm-steps li:nth-child(2){animation-delay:240ms}
.introfilm-yours[data-play="now"] .introfilm-steps li:nth-child(3){animation-delay:300ms}
.introfilm-yours[data-play="now"] .introfilm-action{animation:introfilm-rise-in 200ms 300ms ease-out backwards}
.introfilm-yours[data-play="now"] .introfilm-action+.introfilm-action{animation-delay:350ms}
@keyframes introfilm-step{from{opacity:0;transform:translateX(-24px)}}
@keyframes introfilm-rise-in{from{opacity:0;transform:translateY(24px)}}
.introfilm-film[data-paused] *{animation-play-state:paused !important}
.introfilm-film [data-play="done"],.introfilm-film [data-play="done"] *{animation:none !important}
@media (prefers-reduced-motion:no-preference){
.introfilm-marks [data-play="now"] b{transform:none}
}
@media (prefers-reduced-motion:reduce){
.introfilm-film *{animation:none !important}
}
`;

const styles = {
  film: "introfilm-film",
  top: "introfilm-top",
  marks: "introfilm-marks",
  name: "introfilm-name",
  skip: "introfilm-skip",
  forward: "introfilm-forward",
  board: "introfilm-board",
  scene: "introfilm-scene",
  edge: "introfilm-edge",
  panel: "introfilm-panel",
  back: "introfilm-back",
  burst: "introfilm-burst",
  view: "introfilm-view",
  line: "introfilm-line",
  picture: "introfilm-picture",
  frame: "introfilm-frame",
  sfx: "introfilm-sfx",
  page: "introfilm-page",
  drop: "introfilm-drop",
  pdf: "introfilm-pdf",
  tag: "introfilm-tag",
  impact: "introfilm-impact",
  fly: "introfilm-fly",
  word: "introfilm-word",
  open: "introfilm-open",
  text: "introfilm-text",
  draw: "introfilm-draw",
  first: "introfilm-first",
  pencil: "introfilm-pencil",
  second: "introfilm-second",
  frames: "introfilm-frames",
  next: "introfilm-next",
  pen: "introfilm-pen",
  barrel: "introfilm-barrel",
  ring: "introfilm-ring",
  turn: "introfilm-turn",
  yours: "introfilm-yours",
  steps: "introfilm-steps",
  actions: "introfilm-actions",
  title: "introfilm-title",
  action: "introfilm-action",
};
export default styles;
