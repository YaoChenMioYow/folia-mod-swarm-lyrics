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
  if (list.length < 3) {
    push("#f4f4f5");
    push("#0D99FF");
  }
  return list;
}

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
  for (const l of lines) {
    const isHead = l === first && l.text.length <= 16;
    const fs = isHead ? titleFs : baseFs * (0.9 + Math.min(0.22, l.text.length / 60) * 0.3);
    const lh = Math.round(fs * 1.38);
    const offX = rand(-0.02, 0.02) * W;
    const cx = Math.round(W / 2 + offX - (isHead ? 0 : rand(-10, 10)));
    const wrap = Math.max(1, Math.ceil(l.text.length * fs * 1.04 / maxW));
    const h = wrap * lh;

    // 词级时间戳 → 字符区间（每字一个时间窗）
    const { text: norm, charTimes } = buildCharTimes(l);

    // 每个可见字一个 <span>：既能独立测量矩形，也能独立构建（clip 逐字）
    const full = document.createElement("div");
    full.style.cssText = `font-family:${fontStack};font-weight:${isHead ? Math.min(800, fontWeight + 200) : fontWeight};font-size:${fs}px;line-height:${lh}px;letter-spacing:${(fs * 0.035).toFixed(2)}px;color:${opts.fg};text-shadow:${textShadow};`;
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
      x: cx - maxW / 2,
      y: Math.round(y),
      w: maxW,
      h,
      dx: 0,
      dy: 0,
      scale: 1,
      align: "center",
      fs,
      lh,
      tb: { x: cx - maxW / 2, y: Math.round(y), w: maxW, h },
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

  // 参考线：≥3 行中心 x 接近（±26px）时拉一条竖线（段内）
  if (lines.length >= 3) {
    const xs = items.map((it) => it.tb.x + it.tb.w / 2);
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
          if (Math.abs(it.tb.x + it.tb.w / 2 - pos) < 40 && it.task) {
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
 * 句间隙装饰花纹（pen 工具画线）：间隔 >2.5s 的行间空隙画一个小花纹。
 * 形态随机：波浪线 / 圆圈 / 星形折线 / 下划双线。
 */
export function buildDecorations(lines, items, lineTop, W, H, opts = {}) {
  const out = [];
  for (let i = 0; i + 1 < lines.length; i++) {
    const gap = lines[i + 1].start - lines[i].end;
    if (gap < 2.5) continue;
    const top = lineTop.get(lines[i].index);
    const cy = top + H * 0.09; // 行间空隙中部
    const cx = W / 2 + rand(-W * 0.18, W * 0.18);
    const pal = opts.palette && opts.palette.length ? opts.palette : [opts.accent || "#0D99FF"];
    const kind = Math.floor(rand(0, 4));
    let pts = [];
    let shut = false;
    let dash;
    const s = clamp(H * 0.03, 16, 34); // 花纹尺度
    if (kind === 0) {
      // 波浪线
      const n = 8;
      for (let k = 0; k <= n; k++) pts.push({ x: cx - s * 1.6 + (s * 3.2 * k) / n, y: cy + Math.sin((k / n) * Math.PI * 2.5) * s * 0.5 });
    } else if (kind === 1) {
      // 圆圈（12 边近似）
      for (let k = 0; k <= 12; k++) {
        const a = (k / 12) * Math.PI * 2;
        pts.push({ x: cx + Math.cos(a) * s, y: cy + Math.sin(a) * s });
      }
      shut = true;
    } else if (kind === 2) {
      // 星形折线（5 角星连线）
      for (let k = 0; k <= 5; k++) {
        const a = -Math.PI / 2 + ((k * 4) / 5) * Math.PI * 2;
        pts.push({ x: cx + Math.cos(a) * s, y: cy + Math.sin(a) * s });
      }
      dash = "4 3";
    } else {
      // 下划双线
      pts = [
        { x: cx - s * 1.5, y: cy },
        { x: cx + s * 1.5, y: cy },
        { x: cx + s * 1.5, y: cy + s * 0.22 },
        { x: cx - s * 1.2, y: cy + s * 0.22 },
      ];
    }
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    const it = {
      kind: "line",
      layer: "world",
      key: `deco-${i}`,
      x,
      y,
      w: Math.max(...xs) - x,
      h: Math.max(...ys) - y,
      dx: 0,
      dy: 0,
      pts,
      placed: 0,
      shut,
      stroke: pickColor(pal, rand(0, 1)),
      sw: 1.6,
      dash,
      vis: false,
      edit: false,
      done: false,
      v: 0,
      rv: -1,
      fade: 1,
    };
    const task = {
      id: `deco-${lines[i].index}`,
      y: Math.round(cy),
      layer: "world",
      unlockTime: 0,
      dur: 1.2,
      deps: [],
      state: "wait",
      doneAt: null,
      // 在间隙开始后才开始画
      spec: { type: "line", it, notBefore: lines[i].end + gap * 0.35 },
    };
    out.push({ item: it, task });
    it.task = task;
  }
  return out;
}

/**
 * 空闲装饰池：在歌词行之间的空白处与画面边缘铺一批小花纹（pen 画线）。
 * 这些任务优先级最低（spec.idle=true），光标没字可建时就去搭它们；
 * 一旦出现字任务，光标会立刻让位。数量按画面面积估计。
 */
export function buildIdleDecor(lines, items, lineTop, W, H, opts = {}) {
  const out = [];
  const pal = opts.palette && opts.palette.length ? opts.palette : [opts.accent || "#0D99FF"];
  const docH = opts.docH || Math.max(...lineTop.values(), H) + H;
  // 歌词占据的纵向带（避免压字）
  const bands = items
    .filter((x) => x.kind === "text")
    .map((x) => ({ top: x.y - 20, bottom: x.y + x.h + 20 }));
  const free = (y) => !bands.some((b) => y > b.top && y < b.bottom);
  const want = clamp(Math.round((W * docH) / 160000), 8, 30);
  let guard = 0;
  while (out.length < want && guard++ < want * 16) {
    const side = Math.random() < 0.5 ? 0 : 1;
    const x = side === 0 ? rand(W * 0.03, W * 0.17) : rand(W * 0.83, W * 0.97);
    const y = rand(60, docH - 80);
    if (!free(y)) continue;
    const kind = Math.floor(rand(0, 5));
    const s = clamp(H * 0.022, 10, 24);
    let pts = [];
    let shut = false;
    let dash;
    if (kind === 0) {
      pts = [
        { x: x, y: y - s * 0.7 },
        { x: x + s * 0.8, y: y + s * 0.5 },
        { x: x - s * 0.8, y: y + s * 0.5 },
      ];
      shut = true;
    } else if (kind === 1) {
      const n = 6;
      for (let k = 0; k <= n; k++) pts.push({ x: x - s + (s * 2 * k) / n, y: y + Math.sin((k / n) * Math.PI * 2) * s * 0.35 });
    } else if (kind === 2) {
      pts = [
        { x: x - s * 0.7, y: y - s * 0.7 },
        { x: x + s * 0.7, y: y - s * 0.7 },
        { x: x + s * 0.7, y: y + s * 0.7 },
        { x: x - s * 0.7, y: y + s * 0.7 },
      ];
      shut = true;
    } else if (kind === 3) {
      pts = [
        { x: x - s * 0.6, y },
        { x: x + s * 0.6, y },
      ];
      dash = "2 2";
    } else {
      for (let k = 0; k < 4; k++) {
        const px = x - s * 0.8 + k * s * 0.5;
        pts.push({ x: px, y: y - s * 0.6 }, { x: px + s * 0.35, y: y + s * 0.6 });
      }
    }
    const xs = pts.map((q) => q.x);
    const ys = pts.map((q) => q.y);
    const bx = Math.min(...xs);
    const by = Math.min(...ys);
    const it = {
      kind: "line",
      layer: "world",
      key: `idle-${out.length}`,
      x: bx,
      y: by,
      w: Math.max(...xs) - bx,
      h: Math.max(...ys) - by,
      dx: 0,
      dy: 0,
      pts,
      placed: 0,
      shut,
      stroke: pickColor(pal, rand(0, 1)),
      sw: 1.2,
      dash,
      vis: false,
      edit: false,
      done: false,
      v: 0,
      rv: -1,
      fade: 0.5,
    };
    const task = {
      id: `idle-${out.length}`,
      y: Math.round(y),
      layer: "world",
      unlockTime: 0,
      dur: 0.8,
      deps: [],
      state: "wait",
      doneAt: null,
      spec: { type: "line", it, idle: true },
    };
    it.task = task;
    out.push({ item: it, task });
  }
  return out;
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
