// swarm/view.mjs — 从 swarm-cursors swarm.js 移植的渲染层（歌词版）。
// 结构：port（视口裁剪）> world（滚动世界，整曲歌词单列）+ over（屏幕层光标覆盖物）。
// 保留：cursors / overlay / rulers / intro + prepText+reveal 逐字显现。
// 删除：HUD（灵动岛按需求移除）、媒体节点、页面背景。
// 原作：Swarm by Joel Califa；移植底本 swarm-rebuild。

import { STYLE } from "./style.mjs";
import { cursorSVG, HOT, RULER, BLUE, RED, f1 } from "./util.mjs";

// 文本 item 逐字符拆分：units 记每个文本节点/内联盒，reveal(n) 控制前 n 个字符可见。
const ATOMIC = new Set(["img", "br", "svg", "video", "canvas", "iframe", "object", "embed"]);

// 圆弧路径（角度用弧度，0 在三点钟方向）
function arcPath(cx, cy, r, a0, a1) {
  const p0 = [cx + Math.cos(a0) * r, cy + Math.sin(a0) * r];
  const p1 = [cx + Math.cos(a1) * r, cy + Math.sin(a1) * r];
  const large = Math.abs(a1 - a0) > Math.PI ? 1 : 0;
  const sweep = a1 > a0 ? 1 : 0;
  return `M${p0[0].toFixed(1)} ${p0[1].toFixed(1)} A${r.toFixed(1)} ${r.toFixed(1)} 0 ${large} ${sweep} ${p1[0].toFixed(1)} ${p1[1].toFixed(1)}`;
}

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
  <div class="grid"></div>
  <div class="edge"></div>
  <div class="scan"></div>
  <div class="dust"></div>
  <div class="port">
    <div class="world"></div>
  </div>
  <div class="layer over"></div>
  <div class="intro"></div>
  <svg class="ov"></svg>
  <div class="badges"></div>
  <div class="cursors"></div>
  <div class="rulers"></div>
  <svg class="trails"></svg>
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
    this.grid = $(".grid");
    this.edge = $(".edge");
    this.scan = $(".scan");
    this.dustEl = $(".dust");
    this.trailsEl = $(".trails");
    this.cursorTrails = new Map(); // id → 近若干帧位置
    this._trailS = "";
    this.sparks = [];
    this.sparkSvg = null;
    this.cursorEls = new Map();
    // 相机初值：视口左上角对齐世界原点（z=1），避免 engine 构造时
    // fromViewport() 读到 undefined 变换、把光标算到视口外
    this._camTx = 0;
    this._camTy = 0;
    this._camZ = 1;
    this._camKey = null;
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
    } else if (it.kind === "line" || it.kind === "decor") {
      n.className = "it l";
      n.style.cssText = "position:absolute;left:0;top:0;overflow:visible;pointer-events:none;";
      n.innerHTML = '<svg width="1" height="1" overflow="visible" style="position:absolute;left:0;top:0;overflow:visible"></svg>';
    } else {
      n.className = "it t";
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
  // 视口语义（供 engine 的 viewTop/viewBot/taskY 等使用）：
  // 必须从相机反算——sy 是「视口顶部对应的世界 y」，sy = -camTy/z。
  get vp() {
    const z = this._camZ == null ? 1 : this._camZ;
    return {
      sx: -(this._camTx || 0) / z,
      sy: -(this._camTy || 0) / z,
      ox: 0,
      oy: 0,
      vw: this.W / z,
      vh: this.H / z,
    };
  }

  setScroll(sx, sy) {
    this._sx = sx;
    this._sy = sy;
  }

  get camera() {
    return {
      sy: this._sy || 0,
      zoom: this._camZ == null ? 1 : this._camZ,
      fx: null,
      fy: null,
      tx: this._camTx,
      ty: this._camTy,
      z: this._camZ == null ? 1 : this._camZ,
    };
  }

  /**
   * 镜头直接写入：世界 transform = translate3d(tx,ty) scale(z)。
   * 模型 p' = z*p + t（先缩放后平移），调用方负责算 tx/ty。
   * 覆盖层用 worldToView() 走同一变换，保证光标/框与字不错位。
   */
  applyCamera(tx, ty, z) {
    const key = `${tx.toFixed(2)}|${ty.toFixed(2)}|${z.toFixed(4)}`;
    if (key === this._camKey) return;
    this._camKey = key;
    this._camTx = tx;
    this._camTy = ty;
    this._camZ = z;
    this.world.style.transformOrigin = "0 0";
    this.world.style.transform = z === 1
      ? `translate3d(${tx.toFixed(2)}px,${ty.toFixed(2)}px,0)`
      : `translate3d(${tx.toFixed(2)}px,${ty.toFixed(2)}px,0) scale(${z.toFixed(4)})`;
  }

  /** 世界坐标 → 视口坐标（覆盖层/光标/参考线跟随镜头） */
  worldToView(x, y) {
    const z = this._camZ == null ? 1 : this._camZ;
    const tx = this._camTx == null ? 0 : this._camTx;
    const ty = this._camTy == null ? 0 : this._camTy;
    return { x: z * x + tx, y: z * y + ty };
  }

  /** 视口坐标 → 世界坐标 */
  viewToWorld(x, y) {
    const z = this._camZ == null ? 1 : this._camZ;
    const tx = this._camTx == null ? 0 : this._camTx;
    const ty = this._camTy == null ? 0 : this._camTy;
    return { x: (x - tx) / z, y: (y - ty) / z };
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
    const cam = this.camera;
    // 若已由 applyCamera 写入精确变换，则不再覆盖
    if (this._camKey) return;
    const key = `${cam.sy}|${cam.zoom}`;
    if (key === this._lastKey) return;
    this._lastKey = key;
    this.applyCamera(0, -cam.sy, cam.zoom);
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
    if (it.kind === "line" || it.kind === "decor") {
      n.style.transform = `translate(${it.x + it.dx}px,${it.y + it.dy}px)`;
      const svg = n.firstChild;
      // 多图元渲染（学 cinerama：辉光层与描边层分离，渐变/圆/文字/标注）
      // parts: [{kind:'path'|'circle'|'rect'|'line'|'text'|'arc', ...}]
      const parts = it.parts || null;
      if (parts) {
        const placed = it.placed == null ? parts.length : it.placed;
        const vis = parts.slice(0, placed);
        // 用 figKey 缓存：只有 parts 集合或 placed 变化才重建
        const figKey = `${placed}|${it.grow == null ? "" : it.grow.toFixed(3)}|${it.done ? 1 : 0}`;
        if (n._figKey !== figKey) {
          n._figKey = figKey;
          svg.innerHTML = this.renderParts(it, vis, placed);
        }
        return;
      }
      // 兼容旧的单折线数据
      const pts = (it.pts || []).slice(0, it.placed);
      const d = pts.map((p, i) => `${i ? "L" : "M"}${p.x} ${p.y}`).join(" ") + (it.shut ? " Z" : "");
      const path = (svg.firstChild && svg.firstChild.firstChild) || svg.firstChild;
      if (path && path.setAttribute) {
        path.setAttribute("d", d);
        path.setAttribute("stroke", it.stroke || this.fallbackColor());
        path.setAttribute("stroke-width", it.sw || 1.4);
        path.setAttribute("stroke-linecap", "square");
        path.setAttribute("fill", "none");
        if (it.dash) path.setAttribute("stroke-dasharray", it.dash);
      }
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
    if (n.firstChild !== it.full) {
      n.textContent = "";
      n.appendChild(it.full);
    }
    // 逐字构建（学官方「大字报」）：实色层自下而上扫过（蒙版填充），
    // 描边层同步互补退场，辉光层永不裁剪——扫描有过程感，辉光不断裂。
    const chars = it.chars || [];
    for (let i = 0; i < chars.length; i++) {
      const c = chars[i];
      if (c._b === c.build) continue;
      const prev = c._b == null ? 0 : c._b;
      c._b = c.build;
      const wrap = c.span;
      if (c.build >= 1) {
        wrap.style.opacity = "1";
        wrap.style.filter = "";
        // 入场包络：0.94 → 1 轻微「落定」（官方 0.92→1 同款）
        wrap.style.transform = "scale(1)";
        wrap.style.transition = "transform .16s cubic-bezier(.2,.8,.2,1)";
        if (c.ink) c.ink.style.clipPath = "";
        if (c.outline) c.outline.style.opacity = "0";
      } else if (c.build <= 0) {
        wrap.style.opacity = "0";
        wrap.style.filter = "";
        if (c.ink) c.ink.style.clipPath = "inset(100% 0 0 0)";
        if (c.outline) c.outline.style.opacity = "0";
      } else {
        wrap.style.opacity = "1";
        wrap.style.transform = "scale(0.94)";
        wrap.style.transition = "none";
        wrap.style.filter = `blur(${((1 - c.build) * 2.2).toFixed(2)}px)`;
        const done = c.build * 100;
        if (c.ink) {
          c.ink.style.clipPath = `inset(${(100 - done).toFixed(1)}% 0 0 0)`;
          // 描边只在未填色的上段出现，形成「正在被填」的扫描边
          c.ink.style.filter = "";
        }
        if (c.outline) {
          c.outline.style.opacity = "1";
          c.outline.style.clipPath = `inset(0 0 ${done.toFixed(1)}% 0)`;
        }
        // 扫描边亮线：填充推进处一道同色微光
        if (c.build > 0.02 && prev !== c.build) {
          wrap.style.textShadow = "none";
        }
      }
    }
    if (it.scale !== 1) {
      const ox = it.tb.x - it.x + (it.align === "center" ? it.tb.w / 2 : it.align === "right" ? it.tb.w : 0);
      n.style.transformOrigin = `${ox}px ${it.tb.y - it.y}px`;
    }
    // 景深层：按与当前句的纵向距离做「近实远虚」——模糊 + 缩放 + 降饱和。
    // 这是官方样式的景深感来源（不只靠 opacity 压暗）。
    const depth = it.depth == null ? 1 : it.depth;
    const op = it.fade * (it.focus == null ? 1 : it.focus);
    if (op !== it._fade) {
      it._fade = op;
      n.style.opacity = String(op);
    }
    // 滤镜 = 景深（模糊/亮度）+ 当前句呼吸辉光
    const breath = it.breath == null ? 0 : it.breath;
    const fkey = `${depth.toFixed(3)}|${breath.toFixed(3)}|${it.halo ? Math.round(it.halo * 20) : 0}`;
    if (fkey !== it._fkey) {
      it._fkey = fkey;
      const parts = [];
      if (depth < 0.999) {
        parts.push(`blur(${((1 - depth) * 2.2).toFixed(2)}px)`);
        parts.push(`brightness(${(0.72 + depth * 0.28).toFixed(3)})`);
      }
      // 呼吸辉光：当前句随呼吸/节拍脉动（cinerama 的 glow 思路，用 filter 不裁字）
      if (breath > 0.01) {
        const col = it.rowTint || this.fallbackColor();
        const r = (6 + breath * 26).toFixed(1);
        parts.push(`drop-shadow(0 0 ${r}px ${col})`);
        if (breath > 0.55) parts.push(`drop-shadow(0 0 ${(breath * 8).toFixed(1)}px ${col})`);
      }
      if (it.halo > 0.01) {
        const col = it.haloColor || this.fallbackColor();
        parts.push(`drop-shadow(0 0 ${(it.halo * 22).toFixed(1)}px ${col})`);
      }
      n.style.filter = parts.length ? parts.join(" ") : "";
    }
    // 行级色晕（lineEnd 脉冲）：柔和外发光
    if (it.halo !== it._halo) {
      it._halo = it.halo;
      if (it.halo > 0.01) {
        const c = it.haloColor || this.fallbackColor();
        const a = (it.halo * 0.55).toFixed(3);
        n.style.filter = `drop-shadow(0 0 ${(it.halo * 22).toFixed(1)}px ${c}${Math.round(it.halo * 140).toString(16).padStart(2, "0")})`;
        n.style.opacity = "1";
      } else {
        n.style.filter = "";
      }
    }
  }

  // 单个字单元的世界矩形（拉框建字用）。逐字 span 已内联在 DOM，直接量。
  charRect(it, ch) {
    try {
      const r = ch.span.getBoundingClientRect();
      if (!r || (!r.width && !r.height)) return null;
      // 视口矩形 → 世界矩形（逆镜头变换）
      const z = this._camZ == null ? 1 : this._camZ;
      const tx = this._camTx == null ? 0 : this._camTx;
      const ty = this._camTy == null ? 0 : this._camTy;
      return {
        x: (r.left - tx) / z,
        y: (r.top - ty) / z,
        w: r.width / z,
        h: r.height / z,
      };
    } catch {
      return null;
    }
  }

  // 多图元 SVG 生成器（装饰用）。学 cinerama：
  // - 辉光层（粗描边 + 低 alpha）在下、实描边层在上，两层永不互相裁剪
  // - 支持渐变描边 / 虚线 / 圆 / 矩形 / 圆弧 / 标注文字
  renderParts(it, parts, placed) {
    const gid = `g${it.key || Math.random().toString(36).slice(2, 8)}`;
    const glow = it.glow == null ? 0 : it.glow;
    const sw = it.sw || 1.4;
    const dash = it.dash ? ` stroke-dasharray="${it.dash}"` : "";
    let defs = "";
    let body = "";
    let halo = "";
    // 生长进度：最后一个 part 用 dashoffset 表现「正在画」
    const growing = it.grow != null && it.grow < 1;
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      const isLast = i === parts.length - 1;
      const col = p.color || it.stroke || this.fallbackColor();
      // 最后一段生长：按 grow 比例截断
      const drawAttr = isLast && growing ? ` pathLength="1" stroke-dasharray="1" stroke-dashoffset="${(1 - it.grow).toFixed(4)}"` : dash;
      const common = `stroke="${p.grad ? `url(#${gid}-g)` : col}" stroke-width="${p.sw || sw}" fill="${p.fill || "none"}" stroke-linecap="round" stroke-linejoin="round" opacity="${p.op == null ? 1 : p.op}"${drawAttr}`;
      if (p.grad && !defs) {
        defs = `<defs><linearGradient id="${gid}-g" x1="0" y1="0" x2="1" y2="1">` +
          `<stop offset="0" stop-color="${p.grad[0]}"/><stop offset="0.55" stop-color="${p.grad[1] || p.grad[0]}"/><stop offset="1" stop-color="${p.grad[2] || p.grad[0]}"/>` +
          `</linearGradient></defs>`;
      }
      let el = "";
      if (p.kind === "path") {
        const d = p.pts.map((q, k) => `${k ? (p.curve ? "Q" : "L") : "M"}${f1(q.x)} ${f1(q.y)}${p.curve && q.cx != null ? ` ${f1(q.cx)} ${f1(q.cy)}` : ""}`).join(" ") + (p.shut ? " Z" : "");
        el = `<path d="${d}" ${common}/>`;
      } else if (p.kind === "circle") {
        el = `<circle cx="${f1(p.cx)}" cy="${f1(p.cy)}" r="${f1(p.r)}" ${common}/>`;
      } else if (p.kind === "rect") {
        el = `<rect x="${f1(p.x)}" y="${f1(p.y)}" width="${f1(p.w)}" height="${f1(p.h)}" rx="${p.rx || 0}" ${common}/>`;
      } else if (p.kind === "line") {
        el = `<line x1="${f1(p.x1)}" y1="${f1(p.y1)}" x2="${f1(p.x2)}" y2="${f1(p.y2)}" ${common}/>`;
      } else if (p.kind === "arc") {
        el = `<path d="${arcPath(p.cx, p.cy, p.r, p.a0, p.a1)}" ${common}/>`;
      } else if (p.kind === "text") {
        el = `<text x="${f1(p.x)}" y="${f1(p.y)}" fill="${col}" font-size="${p.fs || 10}" ` +
          `font-family="${p.mono ? "ui-monospace,SFMono-Regular,Consolas,monospace" : "Inter,system-ui,sans-serif"}" ` +
          `font-weight="${p.fw || 600}" letter-spacing="${p.ls || 0.04}em" opacity="${p.op == null ? 0.9 : p.op}" ` +
          `${p.anchor ? `text-anchor="${p.anchor}"` : ""}>${p.text}</text>`;
      } else if (p.kind === "dots") {
        el = (p.pts || []).map((q) => `<circle cx="${f1(q.x)}" cy="${f1(q.y)}" r="${p.r || 1.3}" fill="${col}" opacity="${p.op == null ? 0.85 : p.op}"/>`).join("");
      }
      body += el;
      // 辉光层：同形状粗描边、低 alpha 叠在下面（永不裁剪）
      if (glow > 0 && p.kind !== "text" && p.kind !== "dots") {
        halo += el.replace(/stroke-width="[^"]*"/, `stroke-width="${((p.sw || sw) + glow * 5).toFixed(1)}"`)
          .replace(/opacity="[^"]*"/, `opacity="${(glow * 0.22).toFixed(3)}"`)
          .replace(/stroke-dasharray="[^"]*"/, "");
      }
    }
    return defs + halo + body;
  }

  // 兜底色：优先宿主的 accent 变量，其次 --fg，绝不写死某个色
  fallbackColor() {
    try {
      const acc = getComputedStyle(this.host).getPropertyValue("--accent").trim();
      if (acc) return acc;
      const fg = getComputedStyle(this.host).getPropertyValue("--fg").trim();
      if (fg) return fg;
    } catch { /* 忽略 */ }
    return "#f4f4f5";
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
      const sc = c.sticky ? { x: c.x, y: c.y } : this.worldToView(c.x, c.y);
      const X = sc.x;
      const Y = sc.y;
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

  // 光标拖尾：记录每只光标近几帧屏幕位置，绘制渐隐折线
  renderTrails(E) {
    const vp = E.vp;
    const now = performance.now() / 1000;
    for (const c of E.cursors) {
      const sc = c.sticky ? { x: c.x, y: c.y } : this.worldToView(c.x, c.y);
      const X = sc.x;
      const Y = sc.y;
      let t = this.cursorTrails.get(c.id);
      if (!t) {
        t = { pts: [], color: c.color };
        this.cursorTrails.set(c.id, t);
      }
      const last = t.pts[t.pts.length - 1];
      // 只在移动足够远时记点（避免抖动累积）；
      // 跳变超过 90px（新任务远距离瞬移/重生）就清空轨迹，避免拉出跨屏长射线
      if (last && Math.hypot(X - last.x, Y - last.y) > 42) t.pts.length = 0;
      if (!last || Math.hypot(X - last.x, Y - last.y) > 7) t.pts.push({ x: X, y: Y, t: now });
      while (t.pts.length > 9) t.pts.shift();
      // 清掉过老的点（停住时尾巴自然消失）
      while (t.pts.length && now - t.pts[0].t > 0.4) t.pts.shift();
    }
    for (const [id] of this.cursorTrails) if (!E.cursors.some((c) => c.id === id)) this.cursorTrails.delete(id);

    let s = "";
    for (const t of this.cursorTrails.values()) {
      if (t.pts.length < 2) continue;
      for (let i = 1; i < t.pts.length; i++) {
        const a = t.pts[i - 1];
        const b = t.pts[i];
        const age = now - b.t;
        const op = Math.max(0, 1 - age / 0.4) * (i / t.pts.length) * 0.55;
        if (op <= 0.01) continue;
        s += `<line x1="${f1(a.x)}" y1="${f1(a.y)}" x2="${f1(b.x)}" y2="${f1(b.y)}" stroke="${t.color}" stroke-width="${(1 + (i / t.pts.length) * 1.6).toFixed(2)}" stroke-linecap="round" opacity="${op.toFixed(3)}"/>`;
      }
    }
    if (s !== this._trailS) {
      this.trailsEl.innerHTML = s;
      this._trailS = s;
    }
  }

  // 建字火花：字被建成时溅几粒同色小点，在 render 里推进
  spawnSpark(x, y, color) {
    for (let i = 0; i < 4; i++) {
      const a = Math.random() * Math.PI * 2;
      const v = 20 + Math.random() * 60;
      this.sparks.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 18, life: 0.45 + Math.random() * 0.2, age: 0, color });
    }
    if (this.sparks.length > 90) this.sparks.splice(0, this.sparks.length - 90);
  }

  renderSparks(dt) {
    let s = "";
    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const p = this.sparks[i];
      p.age += dt;
      if (p.age >= p.life) {
        this.sparks.splice(i, 1);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += 120 * dt;
      const k = 1 - p.age / p.life;
      s += `<circle cx="${f1(p.x)}" cy="${f1(p.y)}" r="${(1.2 + k * 1.8).toFixed(2)}" fill="${p.color}" opacity="${(k * 0.85).toFixed(3)}"/>`;
    }
    if (s !== this._sparkS) {
      this._sparkS = s;
      this.sparkSvg ||= (() => {
        const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
        this.trailsEl.appendChild(g);
        return g;
      })();
      this.sparkSvg.innerHTML = s;
    }
  }

  // 环境浮尘：随机初始化一批缓慢上浮的微光点
  seedDust(count = 26) {
    if (this._dustOn) return;
    this._dustOn = true;
    const frag = document.createDocumentFragment();
    for (let i = 0; i < count; i++) {
      const dot = document.createElement("i");
      const x = Math.random() * 100;
      const y = 55 + Math.random() * 50;
      const dur = 9 + Math.random() * 14;
      dot.style.cssText = `left:${x.toFixed(2)}%;top:${y.toFixed(2)}%;animation-duration:${dur.toFixed(1)}s;animation-delay:-${(Math.random() * dur).toFixed(1)}s;--dx:${(Math.random() * 40 - 20).toFixed(0)}px;--dy:-${(80 + Math.random() * 160).toFixed(0)}px;opacity:0;`;
      frag.appendChild(dot);
    }
    this.dustEl.appendChild(frag);
  }

  // 当前句聚焦：非当前句压暗并按进度给出下划线
  focusLine(E, lineIndex, progress) {
    const items = (E.items || []).filter((x) => x.kind === "text");
    for (const it of items) {
      if (it.fade < 0.3) continue; // 已唱旧行交给 fade 逻辑
      const isCur = it.lineIndex === lineIndex;
      const target = isCur || lineIndex < 0 ? 1 : 0.62;
      if (it.focus == null) it.focus = 1;
      if (Math.abs(it.focus - target) > 0.004) {
        it.focus += (target - it.focus) * 0.09;
        it.v++;
      }
    }
    this.progress = progress;
  }

  renderOverlay(E) {
    const vp = E.vp;
    const W = this.W;
    const H = this.H;
    const X = (x, st) => f1(st ? x : this.worldToView(x, 0).x);
    const Y = (y, st) => f1(st ? y : this.worldToView(0, y).y);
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
    // 当前句进度下划线：随演唱时间从左填到右
    if (this.progress != null && E.currentLineCenter && this.progress > 0) {
      const items = (E.items || []).filter((x) => x.kind === "text" && x.focus > 0.9);
      for (const it of items) {
        if (!it.vis) continue;
        const b = { x: it.x + it.dx, y: it.y + it.dy };
        const w = it.tb.w * it.scale;
        const y = b.y + it.tb.h + 6;
        const cx = b.x + w / 2;
        const half = (w / 2) * this.progress;
        const col = it.rowTint || this.fallbackColor();
        const sp = this.worldToView(cx, y);
        const z = this._camZ == null ? 1 : this._camZ;
        const halfV = half * z;
        s += `<line x1="${f1(sp.x - halfV)}" x2="${f1(sp.x + halfV)}" y1="${f1(sp.y)}" y2="${f1(sp.y)}" stroke="${col}" stroke-width="2" stroke-linecap="round" opacity="0.75"/>`;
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
    // 标尺按镜头换算：先从视口两端反推可见世界范围
    const z = this._camZ == null ? 1 : this._camZ;
    const wL = this.viewToWorld(0, 0);
    const wR = this.viewToWorld(W, 0);
    const wT = this.viewToWorld(0, 0);
    const wB = this.viewToWorld(0, H);
    const x0 = Math.floor(wL.x / step) * step;
    for (let c = x0; c <= wR.x; c += step / 2) {
      const x = f1(z * c + (this._camTx || 0));
      if (x < -2 || x > W + 2) continue;
      const major = c % step === 0;
      u += `<line x1="${x}" x2="${x}" y1="${major ? 13 : 16}" y2="${RULER}" stroke="#5E5E5E"/>`;
      if (major) u += `<text x="${f1(x + 3)}" y="11" class="rtext">${Math.round(c)}</text>`;
    }
    const y0 = Math.floor(wT.y / step) * step;
    for (let c = y0; c <= wB.y; c += step / 2) {
      const y = f1(z * c + (this._camTy || 0));
      if (y < -2 || y > H + 2) continue;
      const major = c % step === 0;
      a += `<line y1="${y}" y2="${y}" x1="${major ? 13 : 16}" x2="${RULER}" stroke="#5E5E5E"/>`;
      if (major) a += `<text x="11" y="${f1(y - 3)}" class="rtext" transform="rotate(-90 11 ${f1(y - 3)})">${Math.round(c)}</text>`;
    }
    for (const g of E.guides) {
      if (!g.dragging) continue;
      if (g.axis === "x") {
        const x = f1(z * g.cur + (this._camTx || 0));
        u += `<line x1="${x}" x2="${x}" y1="0" y2="${RULER}" stroke="${RED}"/><text x="${f1(x + 4)}" y="11" class="rtext" fill="${RED}" style="fill:${RED}">${Math.round(g.cur)}</text>`;
      } else {
        const y = f1(z * g.cur + (this._camTy || 0));
        a += `<line y1="${y}" y2="${y}" x1="0" x2="${RULER}" stroke="${RED}"/>`;
      }
    }
    this.rulers.innerHTML =
      `<div class="ruler ruler-top" style="transform:translateY(${f1((t - 1) * 100)}%)"><svg width="${W}" height="${RULER}">${u}</svg></div>` +
      `<div class="ruler ruler-left" style="transform:translateX(${f1((t - 1) * 100)}%)"><svg width="${RULER}" height="${H}">${a}</svg></div>` +
      `<div class="ruler-corner" style="opacity:${f1(t)}"></div>`;
  }

  render(E, dt) {
    this.syncWorld();
    if (E.items) for (const it of E.items) this.renderItem(it);
    this.renderOverlay(E);
    this.renderCursors(E);
    this.renderRulers(E);
    this.renderTrails(E);
    this.renderSparks(dt || 0.016);
  }
}
