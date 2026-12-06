// swarm/lyricsTasks.mjs — 歌词 → 集群蓝图（本模组新写，编排思路承接 swarm-cursors）。
//
// 整首歌词排成单列放在滚动世界（world 层）里：每行一个 text item + task，
// y 累加无上界（世界高 = docH）；任务解锁 = 行进入视口下沿（滚动 frontier，client
// 驱动 world 滚动跟随当前句）。逐字显现由词级时间戳（line.words）映射到字符区间
// （charTimes），打字节奏跟唱。
//
// text item 结构与 view.prepText 约定一致：
//   { kind:'text', full:<div>, tb:{x,y,w,h}, fs, lh, align, x,y,w,h, op, fade, layer:'world' }

import { rand, clamp } from "./util.mjs";
import { DECOR_STYLES, styleOf, pickDecor, makeDecor, hash01, hr, hi } from "./decor.mjs";

const LEAD = 0.6; // 提前解锁量（行顶进视口下沿前多久开始拉框）
const MAX_ROW_W = 0.66; // 行最大宽度占比
const ROW_GAP = 1.15; // 行距系数（×行高）：视口内同时约 3~4 行
const SPACING_VARIANCE = 22; // 行距随机抖动

// 简单转义（歌词可能含 < > &）
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const hexA = (hex, a) => {
  const v = /^#[0-9a-fA-F]{6}$/.test(String(hex)) ? String(hex).slice(1) : "0D99FF";
  const r = parseInt(v.slice(0, 2), 16), g = parseInt(v.slice(2, 4), 16), b = parseInt(v.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${a})`;
};

/** 主题色板：wordColors 优先，其次 primary/accent/secondary 轮转，保证每行有渐变感。 */
export function buildPalette(opts = {}) {
  const list = [];
  const push = (c) => {
    if (typeof c === "string" && /^#[0-9a-fA-F]{3,8}$/.test(c) && !list.includes(c)) list.push(c);
  };
  const wc = opts.wordColors;
  if (Array.isArray(wc)) for (const c of wc) push(c);
  push(opts.fg);
  push(opts.accent);
  push(opts.secondary);
  // 色板不足时从主题色**派生**（明暗/饱和度变体），而不是塞固定蓝色——
  // 否则任何主题都会混进 Figma 蓝，看着「偏蓝」
  if (list.length && list.length < 3) {
    const base = list[0];
    const rgb = hexToRgbArr(base);
    if (rgb) {
      list.push(rgbToHex(mixRgb(rgb, [255, 255, 255], 0.42)));
      list.push(rgbToHex(mixRgb(rgb, [0, 0, 0], 0.22)));
    }
  }
  if (list.length < 2) {
    push(opts.fg || "#f4f4f5");
    push(opts.accent || opts.fg || "#f4f4f5");
  }
  return list;
}

// 颜色工具（palette 派生用）
const hexToRgbArr = (hex) => {
  const v = String(hex || "").replace("#", "");
  if (v.length === 3) return [parseInt(v[0] + v[0], 16), parseInt(v[1] + v[1], 16), parseInt(v[2] + v[2], 16)];
  if (v.length >= 6) return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)];
  return null;
};
const mixRgb = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const rgbToHex = (rgb) =>
  "#" + rgb.map((n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0")).join("");

/** 按长度在色板里取第 t（0~1）个颜色（线性插值于相邻色之间）。 */
export function pickColor(palette, t) {
  if (!palette || !palette.length) return "#f4f4f5";
  if (palette.length === 1) return palette[0];
  const pos = Math.max(0, Math.min(1, t)) * (palette.length - 1);
  const i = Math.floor(pos);
  const f = pos - i;
  const a = hexRgb(palette[i]);
  const b = hexRgb(palette[Math.min(palette.length - 1, i + 1)]);
  if (!a || !b) return palette[i];
  const mix = (x, y) => Math.round(x + (y - x) * f);
  return rgbHex(mix(a[0], b[0]), mix(a[1], b[1]), mix(a[2], b[2]));
}

const hexRgb = (hex) => {
  const v = String(hex || "").replace("#", "");
  if (v.length === 3) return [parseInt(v[0] + v[0], 16), parseInt(v[1] + v[1], 16), parseInt(v[2] + v[2], 16)];
  if (v.length >= 6) return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)];
  return null;
};
const rgbHex = (r, g, b) => `#${[r, g, b].map((n) => Math.max(0, Math.min(255, n)).toString(16).padStart(2, "0")).join("")}`;

/** 把 ctx.lines 的行转成普通化结构（含词级时间戳）。 */
export function normLines(lines) {
  return (lines || [])
    .map((l, i) => {
      const start = Number.isFinite(l.startTime) ? l.startTime : 0;
      const end = Number.isFinite(l.endTime) ? l.endTime : start + 3;
      const text = String(l.fullText || l.text || "").trim();
      // 词级时间戳：[{start,end,text}]（秒），用于逐字跟唱
      const words = (l.words || [])
        .map((w) => ({
          start: Number.isFinite(w.startTime) ? w.startTime : start,
          end: Number.isFinite(w.endTime) ? w.endTime : Number.isFinite(w.startTime) ? w.startTime + 0.3 : end,
          text: String(w.text || ""),
        }))
        .filter((w) => w.text.length > 0);
      return { index: i, start, end, text, words };
    })
    .filter((l) => l.text.length > 0);
}

/**
 * 把词级时间戳映射到归一化文本的字符区间。
 * 归一化文本 = 词按序拼接，词间单空格（词本身末尾带空格则不重复加）。
 * 返回 charTimes: [{start,end}] 与归一化文本。
 */
export function buildCharTimes(l) {
  let text = "";
  const charTimes = [];
  for (const w of l.words) {
    const wText = w.text;
    const gap = text.length > 0 && !/\s$/.test(text) && !/^\s/.test(wText) ? " " : "";
    if (gap) {
      // 空格归属前一个词的末尾时间
      const prev = charTimes[charTimes.length - 1];
      text += gap;
      charTimes.push({ start: prev ? prev.end : w.start, end: w.start });
    }
    const n = wText.length;
    const span = Math.max(0.05, w.end - w.start);
    for (let i = 0; i < n; i++) {
      text += wText[i];
      charTimes.push({ start: w.start + (span * i) / n, end: w.start + (span * (i + 1)) / n });
    }
  }
  if (!text) {
    text = l.text;
    const span = Math.max(0.4, l.end - l.start);
    for (let i = 0; i < text.length; i++)
      charTimes.push({ start: l.start + (span * i) / text.length, end: l.start + (span * (i + 1)) / text.length });
  }
  return { text, charTimes };
}

/**
 * 构建整曲蓝图（滚动世界单列）。
 * @param lines normLines 输出
 * @param W,H 容器尺寸
 * @param opts {accent, fg, firstLineTime}
 * @returns {items, tasks, guides, docW, docH, lineTop:Map(lineIndex→y)}
 */
/**
 * 排版档位（学 cinerama cineramaLayout.mjs 的六档落点表）。
 * 每行按 seed 抽一档、相邻不重复，让整首歌词的落点/对齐/字号都有节奏地变化，
 * 而不是所有行都居中同一位置（那看着像复制粘贴）。
 *   align: 行内文字对齐；anchor: 行块在画布上的水平锚点（0=左 0.5=中 1=右）
 *   pad:   行块允许占用的横向比例；fsMul: 字号倍率；tracking: 字距加成（em）
 */
const LAYOUTS = [
  { kind: "center",        anchor: 0.5,  align: "center", pad: 0.72, fsMul: 1.0,  tracking: 0.0 },
  { kind: "upper-left",    anchor: 0.30, align: "left",   pad: 0.56, fsMul: 0.86, tracking: 0.02 },
  { kind: "lower-right",   anchor: 0.72, align: "right",  pad: 0.56, fsMul: 0.92, tracking: 0.03 },
  { kind: "left-band",     anchor: 0.24, align: "left",   pad: 0.46, fsMul: 0.78, tracking: 0.01 },
  { kind: "right-band",    anchor: 0.78, align: "right",  pad: 0.46, fsMul: 0.78, tracking: 0.01 },
  { kind: "wide",          anchor: 0.5,  align: "center", pad: 0.86, fsMul: 1.12, tracking: 0.06 },
  { kind: "hero-left",     anchor: 0.34, align: "left",   pad: 0.62, fsMul: 1.28, tracking: 0.05 },
  { kind: "narrow-column", anchor: 0.62, align: "left",   pad: 0.34, fsMul: 0.82, tracking: 0.04 },
];

/** 按 seed 抽排版档，且不与上一行同档（相邻不重复，cinerama 同款规则）*/
function pickLayout(seed, lineIndex, prevKind) {
  const pool = prevKind ? LAYOUTS.filter((l) => l.kind !== prevKind) : LAYOUTS;
  const k = hi(seed, lineIndex, 910, 0, pool.length - 1);
  return pool[k] || LAYOUTS[0];
}

export function buildBlueprint(lines, W, H, opts = {}) {
  const items = [];
  const tasks = [];
  const guides = [];
  const lineTop = new Map();
  const fontStack = opts.fontStack || `Inter,"PingFang SC","Microsoft YaHei",system-ui,sans-serif`;
  const fontWeight = opts.fontWeight || 600;
  const daylight = Boolean(opts.daylight);
  // 亮色主题：辉光读不出来（浅底上彩色发光≈没画），改压暗影（cinerama 同款结论）
  const glowAlpha = daylight ? 0.16 : 0.55;
  const glowRim = daylight ? 0.22 : 0.8;
  const textShadow = opts.textShadow || (daylight ? "0 1px 12px rgba(0,0,0,.22)" : "0 2px 24px rgba(0,0,0,.45)");
  const fsScale = opts.fontScale || 1; // ctx.getDisplay().lyricsFontScale
  const baseFs = clamp(Math.round(H * 0.062 * fsScale), 26, 64);
  const titleFs = clamp(Math.round(H * 0.088 * fsScale), 38, 84);
  const maxW = Math.round(W * MAX_ROW_W);
  const first = lines[0];

  let y = Math.round(H * 0.34); // 首行从视口下 1/3 处开始（进入视野即被构建）
  let prevLayout = null;
  for (const l of lines) {
    const isHead = l === first && l.text.length <= 16;
    // 排版档：每行不同落点/对齐/宽度/字号节奏（首行与标题行恒为居中大标题）
    const lay = isHead ? LAYOUTS[0] : pickLayout(opts.seed || 1, l.index, prevLayout && prevLayout.kind);
    prevLayout = lay;
    const rowMaxW = Math.round(W * lay.pad);
    const fs = (isHead ? titleFs : baseFs * (0.9 + Math.min(0.22, l.text.length / 60) * 0.3)) * lay.fsMul;
    const lh = Math.round(fs * 1.38);
    // 行块左边界：按 anchor 定位，再夹进画布
    const anchorX = Math.round(W * lay.anchor);
    const offX = rand(-0.012, 0.012) * W;
    const rowLeft = Math.round(clamp(anchorX - rowMaxW * lay.anchor + offX, W * 0.03, W * 0.97 - rowMaxW));
    const cx = rowLeft + rowMaxW / 2;
    const wrap = Math.max(1, Math.ceil(l.text.length * fs * 1.04 / rowMaxW));
    const h = wrap * lh;

    // 词级时间戳 → 字符区间（每字一个时间窗）
    const { text: norm, charTimes } = buildCharTimes(l);

    // 每个可见字一个 <span>：既能独立测量矩形，也能独立构建（clip 逐字）
    const full = document.createElement("div");
    const tracking = fs * (0.035 + lay.tracking);
    full.style.cssText = `font-family:${fontStack};font-weight:${isHead ? Math.min(800, fontWeight + 200) : fontWeight};font-size:${fs}px;line-height:${lh}px;letter-spacing:${tracking.toFixed(2)}px;color:${opts.fg};text-shadow:${textShadow};text-align:${lay.align};`;
    // 逐字着色：沿行在主题色板上渐变，行间再做整体色相偏移（每行都不同）
    const palette = opts.palette || buildPalette(opts);
    const rowShift = (l.index * 0.27) % 1;
    const chars = []; // { ch, span, start, end, build, color }
    for (let ci = 0; ci < norm.length; ci++) {
      const ch = norm[ci];
      const t = charTimes[ci] || { start: l.start, end: l.start + 1 };
      const ct = norm.length > 1 ? ci / (norm.length - 1) : 0;
      const col = isHead ? opts.accent : pickColor(palette, (ct * 1.0 + rowShift) % 1);
      // 三层结构（学官方「大字报」）：辉光层（透明字身+同色影，永不裁剪）
      // / 描边层（先显示的部分保留描边，构建推进时退场）/ 实色层（被蒙版扫过）
      const wrap = document.createElement("span");
      // 字号池 ±5% 相邻不重复（学 cinerama「避免死字」）：相邻字大小略有差异
      const jitter = 1 + (((ci * 7 + l.index * 3) % 5) - 2) * 0.019;
      wrap.style.cssText = `display:inline-block;position:relative;opacity:0;transform:scale(0.94);transition:none;will-change:transform,opacity;font-size:${(fs * jitter).toFixed(2)}px;line-height:${lh}px;`;
      const glow = document.createElement("span");
      glow.textContent = ch;
      glow.style.cssText = `display:inline-block;color:transparent;text-shadow:0 0 ${Math.round(fs * 0.55)}px ${hexA(col, glowAlpha)},0 0 ${Math.round(fs * 0.18)}px ${hexA(col, glowRim)},0 2px 16px rgba(0,0,0,${daylight ? 0.18 : 0.5});`;
      const outline = document.createElement("span");
      outline.textContent = ch;
      outline.style.cssText = `position:absolute;left:0;top:0;color:transparent;-webkit-text-stroke:${(fs * 0.014).toFixed(2)}px ${col};text-shadow:none;`;
      const ink = document.createElement("span");
      ink.textContent = ch;
      ink.style.cssText = `position:absolute;left:0;top:0;color:${col};text-shadow:none;`;
      wrap.appendChild(glow);
      wrap.appendChild(outline);
      wrap.appendChild(ink);
      full.appendChild(wrap);
      chars.push({ ch, span: wrap, glow, outline, ink, start: t.start, end: t.end, build: 0, color: col });
    }

    const it = {
      kind: "text",
      full,
      layer: "world",
      key: l.index,
      lineIndex: l.index,
      x: rowLeft,
      y: Math.round(y),
      w: rowMaxW,
      h,
      dx: 0,
      dy: 0,
      scale: 1,
      align: lay.align,
      layoutKind: lay.kind,
      rowMaxW,
      estTextW: Math.min(rowMaxW, l.text.length * fs * 1.04),
      fs,
      lh,
      tb: { x: rowLeft, y: Math.round(y), w: rowMaxW, h },
      vis: false,
      done: false,
      styled: false,
      op: 1,
      fade: 1,
      charTimes,
      chars, // 逐字单元（拉框建字用）
      palette,
      rowTint: isHead ? opts.accent : pickColor(palette, rowShift),
      v: 0,
      rv: -1,
    };
    items.push(it);
    lineTop.set(l.index, Math.round(y));

    // 每字一个任务：cursor 给这个字打框 → 字单独构建
    let prev = null;
    chars.forEach((c, ci) => {
      if (!c.ch.trim()) {
        c.build = 1; // 空格不需要构建
        c.span.style.opacity = "1";
        return;
      }
      const task = {
        id: `ch-${l.index}-${ci}`,
        y: Math.round(y),
        layer: "world",
        unlockTime: 0,
        dur: 0.5,
        deps: [],
        state: "wait",
        doneAt: null,
        spec: { type: "char", it, ch: c, singAt: c.start, line: l },
      };
      tasks.push(task);
      c.task = task;
      prev = task;
    });

    // 行级完成判定任务（不干活，只在全部字完成后标记行 done）
    const lineTask = {
      id: `line-${l.index}`,
      y: Math.round(y),
      layer: "world",
      unlockTime: 0,
      dur: 0.1,
      deps: chars.filter((c) => c.task).map((c) => c.task),
      state: "wait",
      doneAt: null,
      spec: { type: "lineend", it, grow: isHead || fs >= baseFs * 1.25, singAt: l.start },
    };
    tasks.push(lineTask);
    it.task = lineTask;

    y += h + Math.round(lh * ROW_GAP + rand(0, SPACING_VARIANCE));
  }

  // 参考线：≥3 行「实际文字内容」的 x 接近（±26px）时拉一条竖线。
  // 注意：多排版档位后行块左边界各不相同，必须按内容真实位置算，
  // 不能再用行块中心（tb.x + w/2），否则参考线永远对不上。
  const contentCenter = (it) => {
    const textW = Math.min(it.rowMaxW || it.tb.w, it.estTextW || it.tb.w);
    if (it.align === "right") return it.tb.x + it.tb.w - textW / 2;
    if (it.align === "left") return it.tb.x + textW / 2;
    return it.tb.x + it.tb.w / 2;
  };
  if (lines.length >= 3) {
    const xs = items.map((it) => contentCenter(it));
    for (let i = 0; i + 2 < xs.length; i++) {
      const a = xs[i];
      const b = xs[i + 2];
      if (b - a < 26) {
        const pos = Math.round((a + b) / 2);
        const g = {
          axis: "x",
          pos,
          cur: pos,
          vis: false,
          op: 0,
          flash: 0,
          dragging: false,
          shownAt: null,
          deps: [],
        };
        const gtask = {
          id: `guide-${pos}`,
          y: items[i].y,
          layer: "world",
          unlockTime: 0,
          dur: 1,
          deps: [],
          state: "wait",
          doneAt: null,
          spec: { type: "guide", g },
        };
        guides.push(g);
        tasks.push(gtask);
        g.task = gtask;
        for (const it of items)
          if (Math.abs(contentCenter(it) - pos) < 40 && it.task) {
            it.task.spec.snap = g;
            g.deps.push(it.task);
          }
        break;
      }
    }
  }

  // 句间隙装饰花纹（pen 画线）：并进 items/tasks
  for (const d of buildDecorations(lines, items, lineTop, W, H, opts)) {
    items.push(d.item);
    tasks.push(d.task);
  }
  // 空闲装饰池（最低优先级）：光标没字可建时去搭
  for (const d of buildIdleDecor(lines, items, lineTop, W, H, { ...opts, docH: y + H * 0.5 })) {
    items.push(d.item);
    tasks.push(d.task);
  }

  tasks.sort((a, b) => a.y - b.y);
  const docH = y + Math.round(H * 0.5); // 尾部留白（最后一行能滚到视口中部）
  return { items, tasks, guides, docW: W, docH, lineTop };
}

/**
 * 句间隙装饰（v2.0 堆料）：行间隔 >2.2s 的空隙画一个装饰形态。
 * 形态由 decor.mjs 的 25 种池按构图风格抽取（几何线框/设计标注/设计工具/文字/氛围）。
 */
export function buildDecorations(lines, items, lineTop, W, H, opts = {}) {
  const out = [];
  const pal = opts.palette && opts.palette.length ? opts.palette : [opts.accent || "#0D99FF"];
  const styleName = opts.decorStyle && opts.decorStyle !== "random" ? opts.decorStyle : pickStyle(opts.seed);
  const st = styleOf(styleName);
  const labels = opts.decorLabels !== false;
  for (let i = 0; i + 1 < lines.length; i++) {
    const gap = lines[i + 1].start - lines[i].end;
    if (gap < 2.2) continue;
    const top = lineTop.get(lines[i].index);
    const cy = top + H * 0.1;
    const cx = W / 2 + hr(opts.seed, i, 601, -W * 0.3, W * 0.3);
    const s = clamp(H * 0.028, 13, 30);
    const kind = pickDecor(styleName, opts.seed, i, 1);
    const d = makeDecor(kind, {
      s, seed: opts.seed, i,
      col: pickColor(pal, hash01(opts.seed, i, 602)),
      col2: pickColor(pal, hash01(opts.seed, i, 603)),
      mono: st.mono, labels, style: styleName,
    });
    if (!d) continue;
    const it = decorItem(d, {
      key: `deco-${lines[i].index}`, x: cx - d.w / 2, y: cy - d.h / 2,
      stroke: pickColor(pal, hash01(opts.seed, i, 604)), sw: st.sw, glow: st.glow, dash: st.dash,
    });
    const task = {
      id: `deco-${lines[i].index}`,
      y: Math.round(cy), layer: "world", unlockTime: 0, dur: 1.0, deps: [],
      state: "wait", doneAt: null,
      spec: { type: "decor", it, notBefore: lines[i].end + gap * 0.3 },
    };
    it.task = task;
    out.push({ item: it, task });
  }
  return out;
}

/**
 * 空闲装饰池（v2.0 堆料）：沿整曲世界在左右两栏铺装饰形态，
 * 形态/配色/尺寸都按 seed + 槽位确定性抽取（seek 不洗牌）。
 */
export function buildIdleDecor(lines, items, lineTop, W, H, opts = {}) {
  const out = [];
  const pal = opts.palette && opts.palette.length ? opts.palette : [opts.accent || "#0D99FF"];
  const styleName = opts.decorStyle && opts.decorStyle !== "random" ? opts.decorStyle : pickStyle(opts.seed);
  const st = styleOf(styleName);
  const labels = opts.decorLabels !== false;
  const docH = opts.docH || Math.max(...lineTop.values(), H) + H;
  // 2D 避让：多排版档位后行块只占画布一部分，装饰可以落在窄行两侧的空白，
  // 只要不压到行块矩形（带 padding）即可。
  const blocks = items
    .filter((x) => x.kind === "text")
    .map((x) => ({ l: x.x - 18, r: x.x + x.w + 18, t: x.y - 20, b: x.y + x.h + 20 }));
  const freeAt = (x, y) => !blocks.some((bk) => x > bk.l && x < bk.r && y > bk.t && y < bk.b);
  const density = opts.decorDensity == null ? 1 : opts.decorDensity;
  if (density <= 0) return out; // 装饰关闭
  const want = clamp(Math.round(((W * docH) / 78000) * density), 10, Math.round(52 * density) || 52);

  let guard = 0;
  let slot = 0;
  while (out.length < want && guard++ < want * 20) {
    const h0 = hash01(opts.seed, slot, 700);
    const side = h0 < 0.5 ? 0 : 1;
    const x = side === 0 ? hr(opts.seed, slot, 701, W * 0.02, W * 0.19) : hr(opts.seed, slot, 702, W * 0.81, W * 0.98);
    const y = hr(opts.seed, slot, 703, 50, docH - 60);
    if (!freeAt(x, y)) { slot++; continue; }
    const s = clamp(H * hr(opts.seed, slot, 704, 0.016, 0.036), 10, 34);
    const kind = pickDecor(styleName, opts.seed, slot, 2);
    const d = makeDecor(kind, {
      s, seed: opts.seed, i: slot,
      col: pickColor(pal, hash01(opts.seed, slot, 705)),
      col2: pickColor(pal, hash01(opts.seed, slot, 706)),
      mono: st.mono, labels, style: styleName,
    });
    if (!d) { slot++; continue; }
    const it = decorItem(d, {
      key: `idle-${out.length}`, x, y,
      stroke: pickColor(pal, hash01(opts.seed, slot, 707)),
      sw: st.sw * 0.86, glow: st.glow * 0.7, dash: st.dash, fade: 0.5,
    });
    const task = {
      id: `idle-${out.length}`,
      y: Math.round(y), layer: "world", unlockTime: 0, dur: 0.8, deps: [],
      state: "wait", doneAt: null,
      spec: { type: "decor", it, idle: true },
    };
    it.task = task;
    out.push({ item: it, task });
    slot++;
  }
  return out;
}

/** 把形态数据包成 world 层 item */
export function decorItem(d, o) {
  return {
    kind: "decor",
    layer: "world",
    key: o.key,
    x: Math.round(o.x),
    y: Math.round(o.y),
    w: d.w,
    h: d.h,
    parts: d.parts,          // 多图元（view.renderParts 渲染）
    pts: [],                 // 兼容：引擎用 parts 算锚点
    placed: 0,
    grow: 0,                 // 0→1 生长（最后一段 dashoffset）
    stroke: o.stroke,
    sw: o.sw || 1.4,
    glow: o.glow || 0,
    dash: o.dash || null,
    dx: 0, dy: 0,
    vis: false,
    done: false,
    fade: o.fade == null ? 0.72 : o.fade,
    v: 0,
    rv: -1,
  };
}

/**
 * 单个空闲装饰的再生工厂（光标画完一个就再造一个，永远有活干）。
 * @param slot 递增槽位（决定确定性随机）
 * @param pos {x, y} 世界坐标（一般取刚完成那个的附近）
 */
export function makeIdleDecorAt(slot, pos, W, H, opts = {}) {
  const pal = opts.palette && opts.palette.length ? opts.palette : [opts.accent || "#0D99FF"];
  const styleName = opts.decorStyle && opts.decorStyle !== "random" ? opts.decorStyle : pickStyle(opts.seed);
  const st = styleOf(styleName);
  const labels = opts.decorLabels !== false;
  const s = clamp(H * hr(opts.seed, slot, 704, 0.014, 0.034), 9, 32);
  const kind = pickDecor(styleName, opts.seed, slot, 3);
  const d = makeDecor(kind, {
    s, seed: opts.seed, i: slot,
    col: pickColor(pal, hash01(opts.seed, slot, 705)),
    col2: pickColor(pal, hash01(opts.seed, slot, 706)),
    mono: st.mono, labels, style: styleName,
  });
  if (!d) return null;
  const it = decorItem(d, {
    key: `idle-r${slot}`,
    x: pos.x - d.w / 2,
    y: pos.y - d.h / 2,
    stroke: pickColor(pal, hash01(opts.seed, slot, 707)),
    sw: st.sw * 0.86,
    glow: st.glow * 0.7,
    dash: st.dash,
    fade: 0.5,
  });
  const task = {
    id: `idle-r${slot}`,
    y: Math.round(pos.y),
    layer: "world",
    unlockTime: 0,
    dur: 0.8,
    deps: [],
    state: "wait",
    doneAt: null,
    spec: { type: "decor", it, idle: true, recycled: true },
  };
  it.task = task;
  return { item: it, task };
}

/** 整曲风格（未指定时按 seed 抽一个）*/
function pickStyle(seed) {
  const names = Object.keys(DECOR_STYLES);
  return names[hi(seed, 3, 800, 0, names.length - 1)];
}

/** 第一行附带的标题卡（歌名框）：一个 rect item。 */
export function buildTitleCard(song, W, H, opts = {}) {
  if (!song || !song.title) return null;
  const title = String(song.title);
  const w = clamp(Math.round(W * 0.34), 240, 460);
  const h = clamp(Math.round(H * 0.1), 64, 130);
  const x = Math.round(W * 0.5 - w / 2 + rand(-0.08, 0.08) * W);
  const y = Math.round(H * 0.12 + rand(-10, 10));
  const it = {
    kind: "rect",
    layer: "world",
    x,
    y,
    w,
    h,
    dx: 0,
    dy: 0,
    radius: 14,
    css: `background-color:${hexA(opts.accent, 0.16)};border:1.5px solid ${opts.accent};`,
    label: title + (song.artist ? " · " + song.artist : ""),
    vis: false,
    styled: false,
    done: false,
    draw: null,
    v: 0,
    rv: -1,
    fade: 1,
  };
  const task = {
    id: "title-card",
    y,
    layer: "world",
    unlockTime: 0,
    dur: 1.4,
    deps: [],
    state: "wait",
    doneAt: null,
    spec: { type: "rect", it },
  };
  return { item: it, task };
}
