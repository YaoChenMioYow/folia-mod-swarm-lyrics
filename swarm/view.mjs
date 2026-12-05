// swarm/view.mjs — 从 swarm-cursors swarm.js 移植的渲染层（歌词版）。
// 结构：port（视口裁剪）> world（滚动世界，整曲歌词单列）+ over（屏幕层光标覆盖物）。
// 保留：cursors / overlay / rulers / intro + prepText+reveal 逐字显现。
// 删除：HUD（灵动岛按需求移除）、媒体节点、页面背景。
// 原作：Swarm by Joel Califa；移植底本 swarm-rebuild。

import { STYLE } from "./style.mjs";
import { cursorSVG, HOT, RULER, BLUE, RED, f1 } from "./util.mjs";

// 文本 item 逐字符拆分：units 记每个文本节点/内联盒，reveal(n) 控制前 n 个字符可见。
const ATOMIC = new Set(["img", "br", "svg", "video", "canvas", "iframe", "object", "embed"]);

function wsOf(node, root) {
  for (let n = node; n && n !== root; n = n.parentNode) {
    const ws = n.style && n.style.whiteSpace;
    if (ws) return ws;
  }
  return "";
}

function boxyStyle(style) {
  return style && (style.backgroundColor !== "rgba(0, 0, 0, 0)" || style.borderRadius !== "0px");
}

export function prepText(it) {
  const live = it.full.cloneNode(true);
  const units = [];
  let seq = "";
  const boxes = [];
  (function rec(n, box) {
    for (const c of [...n.childNodes]) {
      if (c.nodeType === 3) {
        let s = c.data;
        const ws = wsOf(n, live);
        if (!/^pre|break-spaces/.test(ws)) s = s.replace(/[\t\n\r ]+/g, " ");
        if (!s.length) {
          c.remove();
          continue;
        }
        units.push({ t: c, s, len: s.length, box });
        seq += s;
      } else if (c.nodeType === 1) {
        if (ATOMIC.has(c.localName) || c instanceof SVGElement || (!/\S/.test(c.textContent) && c.style && boxyStyle(c.style))) {
          units.push({ e: c, len: 1, box, on: true });
          seq += "□";
        } else {
          const b = c.style && boxyStyle(c.style) ? c : box;
          if (b === c) boxes.push(c);
          rec(c, b);
        }
      }
    }
  })(live, null);
  for (const u of units) {
    if (u.t) u.t.data = "";
    else {
      u.e.style.visibility = "hidden";
      u.on = false;
    }
  }
  for (const b of boxes) {
    b.style.visibility = "hidden";
    b.__on = false;
  }
  it.live = live;
  it.units = units;
  it.seq = seq;
  it.total = seq.length;
  it.shown = 0;
  it.rshown = 0;
}

export function reveal(it, n) {
  let left = n;
  let last = null;
  for (const u of it.units) {
    const k = left <= 0 ? 0 : left >= u.len ? u.len : left;
    left -= k;
    if (u.t) {
      const want = k === u.len ? u.s : u.s.slice(0, k);
      if (u.t.data !== want) u.t.data = want;
      if (k) last = u.t;
    } else {
      const on = k > 0;
      if (u.on !== on) {
        u.e.style.visibility = on ? "" : "hidden";
        u.on = on;
      }
      if (on) last = u.e;
    }
    if (k && u.box && u.box.__on === false) {
      for (let b = u.box; b && b !== it.live; b = b.parentNode)
        if (b.__on === false) {
          b.style.visibility = "";
          b.__on = true;
        }
    }
  }
  return last;
}

export class View {
  constructor(host, W, H) {
    this.W = W;
    this.H = H;
    this.host = host;
    const root = host.attachShadow({ mode: "closed" });
    this.root = root;
    root.innerHTML = `<style>${STYLE}</style>
<div class="stage">
  <div class="port">
    <div class="world"></div>
  </div>
  <div class="layer over"></div>
  <div class="intro"></div>
  <svg class="ov"></svg>
  <div class="badges"></div>
  <div class="cursors"></div>
  <div class="rulers"></div>
  <div class="vignette"></div>
</div>`;
    const $ = (s) => root.querySelector(s);
    this.stage = $(".stage");
    this.port = $(".port");
    this.world = $(".world");
    this.over = $(".over");
    this.intro = $(".intro");
    this.ov = $(".ov");
    this.badges = $(".badges");
    this.cursorsEl = $(".cursors");
    this.rulers = $(".rulers");
    this.vignette = $(".vignette");
    this.cursorEls = new Map();
    this._ovS = "";
    this._ovB = "";
    this._rulersOn = false;
    this._lastSy = -1;
    this._lastSx = -1;
  }

  makeNode(it) {
    const n = document.createElement("div");
    n.style.display = "none";
    it.node = n;
    if (it.kind === "rect") {
      n.className = "it r";
      const f = document.createElement("div");
      f.className = "f";
      n.appendChild(f);
    } else if (it.kind === "line") {
      n.className = "it l";
      n.innerHTML = '<svg width="1" height="1"><path fill="none"/></svg>';
    } else {
      n.className = "it t";
      prepText(it);
    }
    if (it.op < 0.999) n.style.opacity = it.op;
    return n;
  }

  // 挂载世界层（整曲歌词）——rect 在 under 语义上放 world 内即可（无遮挡冲突）
  mount(items) {
    const frag = document.createDocumentFragment();
    for (const it of items) frag.appendChild(this.makeNode(it));
    this.world.appendChild(frag);
  }

  clearWorld() {
    this.world.innerHTML = "";
  }

  // 单屏歌词舞台 + 滚动世界：vp 的 sx/sy 由 client 随播放进度写入
  get vp() {
    return { sx: this._sx || 0, sy: this._sy || 0, ox: 0, oy: 0, vw: this.W, vh: this.H };
  }

  setScroll(sx, sy) {
    this._sx = sx;
    this._sy = sy;
  }

  measure(W, H) {
    this.W = W;
    this.H = H;
  }

  // 世界尺寸（滚动范围）
  setWorldSize(docW, docH) {
    this.world.style.width = docW + "px";
    this.world.style.height = docH + "px";
  }

  makeIntro(coverSrc, label) {
    const mono = () => {
      this.intro.innerHTML = "";
      const d = document.createElement("div");
      d.className = "mono";
      d.textContent = (label || "?")[0].toUpperCase();
      this.intro.appendChild(d);
    };
    this.intro.innerHTML = "";
    if (coverSrc) {
      const img = document.createElement("img");
      img.onerror = mono;
      img.src = coverSrc;
      this.intro.appendChild(img);
    } else mono();
  }

  syncWorld() {
    const vp = this.vp;
    if (vp.sy === this._lastSy && vp.sx === this._lastSx) return;
    this._lastSy = vp.sy;
    this._lastSx = vp.sx;
    this.world.style.transform = `translate(${-vp.sx}px,${-vp.sy}px)`;
  }

  renderItem(it) {
    if (it.rv === it.v) return;
    it.rv = it.v;
    const n = it.node;
    if (!it.vis) {
      if (n.style.display !== "none") n.style.display = "none";
      return;
    }
    if (n.style.display === "none") n.style.display = "";
    const w = it.draw ? it.draw.w : it.w;
    const h = it.draw ? it.draw.h : it.h;
    if (it.kind === "line") {
      n.style.transform = `translate(${it.x + it.dx}px,${it.y + it.dy}px)`;
      const pts = it.pts.slice(0, it.placed);
      const d = pts.map((p, i) => `${i ? "L" : "M"}${p.x} ${p.y}`).join(" ") + (it.shut ? " Z" : "");
      const path = n.firstChild.firstChild;
      path.setAttribute("d", d);
      path.setAttribute("stroke", it.stroke);
      path.setAttribute("stroke-width", it.sw);
      path.setAttribute("stroke-linecap", "square");
      if (it.dash) path.setAttribute("stroke-dasharray", it.dash);
      return;
    }
    let tf = `translate(${it.x + it.dx}px,${it.y + it.dy}px)`;
    n.style.transform = tf;
    n.style.width = w + "px";
    n.style.height = h + "px";
    if (it.kind === "rect") {
      if (n._css !== it.css) {
        n.firstChild.setAttribute("style", it.css);
        n._css = it.css;
      }
      n.classList.toggle("st", !!it.styled);
      n.style.borderRadius = it.styled ? it.radius : "0px";
      if (it.label && !n._lbl) {
        const s = document.createElement("span");
        s.textContent = it.label;
        s.style.cssText = "position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font:600 15px Inter,'PingFang SC','Microsoft YaHei',system-ui,sans-serif;color:#f4f4f5;opacity:0;transition:opacity .35s ease .1s;";
        n.appendChild(s);
        n._lbl = s;
      }
      if (n._lbl) n._lbl.style.opacity = it.styled ? "0.92" : "0";
      return;
    }
    if (it.scale !== 1) tf += ` scale(${it.scale})`;
    n.style.transform = tf;
    let content = it.live;
    if (n.firstChild !== content) {
      n.textContent = "";
      n.appendChild(content);
    }
    if (it.rshown !== it.shown) {
      it._last = reveal(it, it.shown);
      it.rshown = it.shown;
    }
    // 「构建」动效：clip 自下而上扫过 + 模糊转清晰（非打字）
    const rev = it.reveal == null ? 1 : it.reveal;
    if (rev !== it._rev) {
      it._rev = rev;
      if (rev >= 1) {
        n.style.clipPath = "";
        n.style.filter = "";
        n.style.willChange = "";
      } else {
        const pct = Math.max(0, (1 - rev) * 100);
        n.style.clipPath = `inset(${pct.toFixed(2)}% 0 0 0)`;
        n.style.filter = `blur(${((1 - rev) * 6).toFixed(2)}px)`;
        n.style.willChange = "clip-path,filter";
      }
    }
    const wantCaret = it.editing && !it.selAll && it.total;
    if (wantCaret) {
      if (!it._caret) {
        it._caret = document.createElement("span");
        it._caret.className = "caret";
      }
      const last = it._last;
      if (last && last.parentNode) last.parentNode.insertBefore(it._caret, last.nextSibling);
      else content.insertBefore(it._caret, content.firstChild);
    } else if (it._caret && it._caret.parentNode) it._caret.remove();
    if (it.scale !== 1) {
      const ox = it.tb.x - it.x + (it.align === "center" ? it.tb.w / 2 : 0);
      n.style.transformOrigin = `${ox}px ${it.tb.y - it.y}px`;
    }
    if (it.fade !== it._fade) {
      it._fade = it.fade;
      n.style.opacity = String(it.fade);
    }
  }

  // 最新显现字符的世界坐标（打字光标跟字用）。shown=0 或不可测时返回 null。
  caretWorldPos(it) {
    const content = it.live;
    if (!it.shown || !content) return null;
    const last = it._last;
    if (!last || !last.parentNode) return null;
    try {
      const range = document.createRange();
      if (last.nodeType === 3) {
        // 文本节点：第 shown 个字符在该节点内的偏移
        let left = it.shown;
        let tn = null;
        for (const u of it.units) {
          if (u.t) {
            if (left <= u.len) {
              tn = u.t;
              break;
            }
            left -= u.len;
          } else if (left > 0) {
            left -= u.len; // 内联元素占 1
          }
        }
        if (!tn) {
          range.selectNodeContents(last);
        } else {
          range.setStart(tn, Math.max(0, left - 1));
          range.setEnd(tn, left);
        }
      } else {
        range.selectNodeContents(last);
      }
      const r = range.getBoundingClientRect();
      if (!r || (!r.width && !r.height)) return null;
      const vp = this.vp;
      const sx = r.left - vp.ox + vp.sx;
      const sy = r.top - vp.oy + vp.sy;
      return { x: sx + r.width / 2, y: sy + r.height / 2 };
    } catch {
      return null;
    }
  }

  renderCursors(E) {
    const vp = E.vp;
    const seen = new Set();
    for (const c of E.cursors) {
      let el = this.cursorEls.get(c.id);
      if (!el) {
        el = document.createElement("div");
        el.className = "cursor";
        el.innerHTML = '<svg width="28" height="28" viewBox="0 0 28 28"></svg>';
        this.cursorsEl.appendChild(el);
        this.cursorEls.set(c.id, el);
        el._shape = "";
      }
      seen.add(c.id);
      const X = c.sticky ? c.x : c.x - vp.sx + vp.ox;
      const Y = c.sticky ? c.y : c.y - vp.sy + vp.oy;
      el.style.transform = `translate(${f1(X)}px,${f1(Y)}px)`;
      const svg = el.firstChild;
      if (el._shape !== c.shape) {
        svg.innerHTML = cursorSVG(c.shape, c.color);
        el._shape = c.shape;
        const [hx, hy] = HOT[c.shape];
        el._hx = hx;
        el._hy = hy;
        svg.style.transformOrigin = `${hx}px ${hy}px`;
      }
      const s = 1 - c.press * 0.12;
      svg.style.transform = `translate(${-el._hx}px,${-el._hy}px) rotate(${f1(c.angle)}deg) scale(${s})`;
    }
    for (const [id, el] of this.cursorEls)
      if (!seen.has(id)) {
        el.remove();
        this.cursorEls.delete(id);
      }
  }

  renderOverlay(E) {
    const vp = E.vp;
    const W = this.W;
    const H = this.H;
    const X = (x, st) => f1(st ? x : x - vp.sx + vp.ox);
    const Y = (y, st) => f1(st ? y : y - vp.sy + vp.oy);
    let s = "";
    let b = "";
    for (const g of E.guides) {
      if (!g.vis || g.op <= 0) continue;
      const sw = 1 + g.flash;
      const flt = g.flash > 0 ? ` style="filter:drop-shadow(0 0 ${f1(2 + g.flash * 3)}px ${RED})"` : "";
      if (g.axis === "x") {
        const x = X(g.cur);
        s += `<line x1="${x}" x2="${x}" y1="0" y2="${H}" stroke="${RED}" stroke-width="${sw}" opacity="${f1(g.op)}"${flt}/>`;
      } else {
        const y = Y(g.cur);
        s += `<line x1="0" x2="${W}" y1="${y}" y2="${y}" stroke="${RED}" stroke-width="${sw}" opacity="${f1(g.op)}"${flt}/>`;
      }
    }
    const rt = E.rulers.t;
    for (const c of E.cursors) {
      if (!c.ov) continue;
      const st = c.sticky;
      for (const v of c.ov()) {
        if (v.t === "box") {
          const x = X(v.b.x, st);
          const y = Y(v.b.y, st);
          const w = f1(v.b.w);
          const h = f1(v.b.h);
          const col = v.color === "red" ? RED : BLUE;
          s += `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="none" stroke="${col}" stroke-width="1"/>`;
          if (v.underline && v.underline.w > 0) {
            const u = v.underline;
            s += `<line x1="${X(u.x, st)}" x2="${X(u.x + u.w, st)}" y1="${Y(u.y, st)}" y2="${Y(u.y, st)}" stroke="${BLUE}" stroke-width="1.5"/>`;
          }
          if (v.rulerLines && rt > 0.05)
            s += `<g stroke="${BLUE}" stroke-width="1" stroke-dasharray="2 2" opacity="${f1(rt)}"><line x1="${RULER}" x2="${x}" y1="${f1(y + h / 2)}" y2="${f1(y + h / 2)}"/><line x1="${f1(x + w / 2)}" x2="${f1(x + w / 2)}" y1="${RULER}" y2="${y}"/></g>`;
          if (v.handles)
            for (const [hx, hy] of [[x, y], [x + w, y], [x, y + h], [x + w, y + h]])
              s += `<rect x="${f1(hx - 3.5)}" y="${f1(hy - 3.5)}" width="7" height="7" fill="#fff" stroke="${col}" stroke-width="1"/>`;
          if (v.badge && w > 0) b += `<div class="badge" style="left:${f1(x + w / 2)}px;top:${f1(y + h + 8)}px;background:${col}">${v.badge}</div>`;
        }
      }
    }
    if (s !== this._ovS) {
      this.ov.innerHTML = s;
      this._ovS = s;
    }
    if (b !== this._ovB) {
      this.badges.innerHTML = b;
      this._ovB = b;
    }
  }

  renderRulers(E) {
    const t = E.rulers.t;
    if (t <= 0.001) {
      if (this._rulersOn) {
        this.rulers.innerHTML = "";
        this._rulersOn = false;
      }
      return;
    }
    this._rulersOn = true;
    const vp = E.vp;
    const W = this.W;
    const H = this.H;
    const step = 100;
    let u = "";
    let a = "";
    const x0 = Math.floor((vp.sx - vp.ox) / step) * step;
    for (let c = x0; c - vp.sx + vp.ox < W; c += step / 2) {
      const x = f1(c - vp.sx + vp.ox);
      const major = c % step === 0;
      u += `<line x1="${x}" x2="${x}" y1="${major ? 13 : 16}" y2="${RULER}" stroke="#5E5E5E"/>`;
      if (major) u += `<text x="${f1(x + 3)}" y="11" class="rtext">${c}</text>`;
    }
    const y0 = Math.floor((vp.sy - vp.oy) / step) * step;
    for (let c = y0; c - vp.sy + vp.oy < H; c += step / 2) {
      const y = f1(c - vp.sy + vp.oy);
      const major = c % step === 0;
      a += `<line y1="${y}" y2="${y}" x1="${major ? 13 : 16}" x2="${RULER}" stroke="#5E5E5E"/>`;
      if (major) a += `<text x="11" y="${f1(y - 3)}" class="rtext" transform="rotate(-90 11 ${f1(y - 3)})">${c}</text>`;
    }
    for (const g of E.guides) {
      if (!g.dragging) continue;
      if (g.axis === "x") {
        const x = f1(g.cur - vp.sx + vp.ox);
        u += `<line x1="${x}" x2="${x}" y1="0" y2="${RULER}" stroke="${RED}"/><text x="${f1(x + 4)}" y="11" class="rtext" fill="${RED}" style="fill:${RED}">${Math.round(g.cur)}</text>`;
      } else {
        const y = f1(g.cur - vp.sy + vp.oy);
        a += `<line y1="${y}" y2="${y}" x1="0" x2="${RULER}" stroke="${RED}"/>`;
      }
    }
    this.rulers.innerHTML =
      `<div class="ruler ruler-top" style="transform:translateY(${f1((t - 1) * 100)}%)"><svg width="${W}" height="${RULER}">${u}</svg></div>` +
      `<div class="ruler ruler-left" style="transform:translateX(${f1((t - 1) * 100)}%)"><svg width="${RULER}" height="${H}">${a}</svg></div>` +
      `<div class="ruler-corner" style="opacity:${f1(t)}"></div>`;
  }

  render(E) {
    this.syncWorld();
    if (E.items) for (const it of E.items) this.renderItem(it);
    this.renderOverlay(E);
    this.renderCursors(E);
    this.renderRulers(E);
  }
}
