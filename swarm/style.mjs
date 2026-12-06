// swarm/style.mjs — 从 swarm-cursors swarm.js 移植的样式表（裁剪版）。
// 去掉 .bg/.world/.port/.m/.bd/.r 媒体与盒子样式（歌词场景只有文本 item）；
// .t 文本样式改为主题色变量 --fg / --sub，由 client.mjs 注入。

export const STYLE = `
:host{all:initial}
*{box-sizing:border-box}
.stage{position:absolute;inset:0;overflow:hidden;pointer-events:none}
.port{position:absolute;inset:0;overflow:hidden;pointer-events:none;z-index:2}
.world{position:absolute;left:0;top:0;transform-origin:0 0;will-change:transform}
.layer{position:absolute;inset:0;overflow:hidden;pointer-events:none;z-index:2}
.it{position:absolute;left:0;top:0;transform-origin:0 0}
.it.l svg{position:absolute;left:0;top:0;overflow:visible}
.it.t{color:var(--fg,#f4f4f5);white-space:pre-wrap;word-break:break-word}
.r{background-color:var(--ph,#D9D9D9);transition:background-color .22s ease,border-radius .22s ease}
.r.st{background-color:transparent}
.r>.f{position:absolute;inset:0;opacity:0;transition:opacity .22s ease,background-color .35s ease,border-radius .35s ease,box-shadow .35s ease}
.r.st>.f{opacity:1}
.caret{display:inline-block;width:1.5px;height:1.1em;margin-left:1px;margin-right:-2.5px;vertical-align:text-bottom;background:currentColor;animation:blink 1s steps(1) infinite}
@keyframes blink{50%{opacity:0}}
.sa{background-color:rgba(13,153,255,.28)!important}
.ov{position:absolute;left:0;top:0;width:100%;height:100%;overflow:visible;pointer-events:none}
.badges,.cursors{position:absolute;inset:0;pointer-events:none;overflow:hidden}
.badge{position:absolute;transform:translate(-50%);padding:1px 4px;border-radius:2px;color:#fff;font:600 11px/16px Inter,system-ui,-apple-system,"Segoe UI",sans-serif;white-space:nowrap;font-variant-numeric:tabular-nums}
.cursor{position:absolute;left:0;top:0;will-change:transform}
.cursor svg{position:absolute;overflow:visible;filter:drop-shadow(0 1px 1.5px rgba(0,0,0,.28))}
.rulers{position:absolute;inset:0;pointer-events:none}
.vignette{position:absolute;inset:0;pointer-events:none;z-index:1}
/* 屏面 chrome（学 cinerama）：扫描线 + 四边环辉光 */
.scan{position:absolute;inset:0;pointer-events:none;z-index:1;opacity:.28;background:repeating-linear-gradient(to bottom,rgba(255,255,255,.055) 0px,rgba(255,255,255,.055) 1px,transparent 1px,transparent 3px)}
.stage.daylight .scan{background:repeating-linear-gradient(to bottom,rgba(0,0,0,.05) 0px,rgba(0,0,0,.05) 1px,transparent 1px,transparent 3px);opacity:.34}
/* 四边环辉光：三层同心（亮芯 / 中层 / 外层），偏移恒 0 */
.edge{position:absolute;inset:0;pointer-events:none;z-index:1;box-shadow:inset 0 0 calc(var(--band,10vh)*0.22) var(--edge-core,rgba(13,153,255,.55)),inset 0 0 calc(var(--band,10vh)*0.5) var(--edge-mid,rgba(13,153,255,.22)),inset 0 0 calc(var(--band,10vh)*0.5) var(--edge-wide,rgba(13,153,255,.12));opacity:.9}
.stage.daylight .edge{opacity:.62}

/* Figma 式点阵画布：极淡的点网格 + 径向遮罩，只在中心可见 */
.grid{position:absolute;inset:0;pointer-events:none;z-index:0;background-image:radial-gradient(rgba(255,255,255,.10) 1px,transparent 1px);background-size:26px 26px;-webkit-mask-image:radial-gradient(ellipse 72% 62% at 50% 46%,#000 22%,transparent 100%);mask-image:radial-gradient(ellipse 72% 62% at 50% 46%,#000 22%,transparent 100%);opacity:.55;transition:opacity .6s ease}
.grid.dim{opacity:.22}.stage.daylight .grid{background-image:radial-gradient(rgba(0,0,0,.09) 1px,transparent 1px);opacity:.5}
.stage.daylight .dust i{background:rgba(0,0,0,.35)}
.stage.daylight .rtext{fill:#5a5a5e}
.stage.daylight .hud{background:rgba(255,255,255,.72);color:#1a1a1e;box-shadow:0 8px 24px rgba(0,0,0,.12),inset 0 0 0 1px rgba(0,0,0,.06)}

/* 光标拖尾 / 火花层 */
.trails{position:absolute;inset:0;pointer-events:none;z-index:2;overflow:visible}
/* 环境浮尘 */
.dust{position:absolute;inset:0;pointer-events:none;z-index:1;overflow:hidden}
.dust i{position:absolute;display:block;width:2px;height:2px;border-radius:50%;background:rgba(255,255,255,.5);animation:drift linear infinite}
@keyframes drift{0%{transform:translate(0,0);opacity:0}12%{opacity:.55}88%{opacity:.35}100%{transform:translate(var(--dx,14px),var(--dy,-120px));opacity:0}}

.ruler{position:absolute;background:rgba(28,28,30,.85);pointer-events:none}
.ruler svg{display:block}
.ruler-top{top:0;left:0;right:0;height:20px;border-bottom:1px solid rgba(90,90,94,.6)}
.ruler-left{top:0;left:0;bottom:0;width:20px;border-right:1px solid rgba(90,90,94,.6)}
.ruler-corner{position:absolute;top:0;left:0;width:20px;height:20px;background:rgba(28,28,30,.85)}
.rtext{font:500 9px Inter,system-ui,-apple-system,sans-serif;fill:#8c8c8c}
.rsel{fill:#0d99ff}
.intro{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%) scale(.92);opacity:0;transition:opacity .35s ease,transform .45s cubic-bezier(.2,.8,.2,1);pointer-events:none}
.intro.on{opacity:1;transform:translate(-50%,-50%)}
.intro.gone{opacity:0;transform:translate(-50%,-50%) scale(.9)}
.intro img{display:block;width:72px;height:72px;object-fit:cover;opacity:.6;border-radius:16px}
.intro .mono{width:72px;height:72px;border-radius:16px;background:rgba(215,218,222,.24);color:#fff;font:700 30px/72px Inter,system-ui,sans-serif;text-align:center}
.hud{position:absolute;left:50%;bottom:14px;transform:translate(-50%,18px);opacity:0;display:flex;align-items:center;gap:8px;padding:6px 10px;background:rgba(30,30,30,.72);-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px);color:#fff;border-radius:12px;box-shadow:0 10px 30px rgba(0,0,0,.28),inset 0 0 0 1px rgba(255,255,255,.07);font:500 11px/1 Inter,system-ui,-apple-system,"Segoe UI",sans-serif;pointer-events:none;transition:opacity .45s ease,transform .45s cubic-bezier(.2,.8,.2,1);white-space:nowrap;user-select:none}
.hud.on{opacity:1;transform:translate(-50%,0)}
.hud .dots{display:flex;padding-left:5px}
.hud .dots i{display:block;width:16px;height:16px;margin-left:-5px;border-radius:50%;border:2px solid #1e1e1e;font:700 8px/12px Inter,system-ui,sans-serif;font-style:normal;text-align:center;color:#fff;transition:background .3s}
.hud .txt .status{display:block}
.hud .txt b{font-weight:700}
.hud .bar{position:relative;width:120px;height:3px;border-radius:2px;background:rgba(255,255,255,.16);overflow:hidden}
.hud .bar i{display:block;height:100%;width:0;background:#0d99ff;transition:width .3s ease}
`;
