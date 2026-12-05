// swarm/decor.mjs — 装饰形态池（v2.0「堆料」）。
//
// 设计目标：不再只有「一个方形一条横线」。这里提供 24 种装饰形态，分五类：
//   几何线框 / 设计标注 / 设计工具 / 文字符号 / 氛围
// 每种形态产出一个「多图元」item（parts 数组），由 view.renderParts 渲染、
// engine.drawDecor 用 pen 光标逐个锚点构建。
//
// 四个构图风格（blueprint / neon / paper / hud）决定形态子集、描边粗细、
// dash 模式、辉光强度与字体——参考官方 cinerama / JIZURA 的风格化规则。
//
// 确定性：所有随机走 hash01(seed,...)，同 seed + 同位置必得同一结果，
// seek / 重建不洗牌（cinerama 的 FNV+mix 思路）。

import { clamp } from "./util.mjs";

/** 确定性 hash → [0,1) */
export const hash01 = (seed, i, salt = 0) => {
  let h = (Math.trunc(seed || 1) ^ Math.imul(salt + 1, 0x9e3779b9)) >>> 0;
  h = Math.imul(h ^ (i + 1), 2654435761) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 2246822507) >>> 0;
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
};
/** hash 区间 */
export const hr = (seed, i, salt, a, b) => a + hash01(seed, i, salt) * (b - a);
/** hash 取整 */
export const hi = (seed, i, salt, a, b) => Math.floor(hr(seed, i, salt, a, b + 1 - 1e-9));

// ------------------------------------------------------------------ 风格
export const DECOR_STYLES = {
  blueprint: {
    label: "蓝图",
    sw: 1.15, glow: 0.35, dash: null, mono: true,
    // 子集：几何线框 + 标注 + 刻度
    pool: [0, 1, 2, 3, 5, 8, 10, 12, 13, 16, 19, 21, 25, 26, 27],
  },
  neon: {
    label: "霓虹",
    sw: 1.7, glow: 1.05, dash: null, mono: false,
    pool: [0, 2, 4, 6, 7, 9, 11, 14, 18, 20, 25, 28],
  },
  paper: {
    label: "手绘",
    sw: 1.25, glow: 0.12, dash: "4 3", mono: false,
    pool: [1, 3, 5, 8, 10, 11, 15, 17, 22, 23, 28],
  },
  hud: {
    label: "HUD",
    sw: 1.3, glow: 0.55, dash: null, mono: true,
    pool: [4, 6, 12, 13, 14, 16, 18, 19, 20, 21, 25, 26, 27, 28],
  },
};

export const styleOf = (name) => DECOR_STYLES[name] || DECOR_STYLES.blueprint;

// ------------------------------------------------------------ 形态构造器
// 每个构造器返回 { parts, w, h }（坐标相对 item 原点），或 null（条件不满足）
// ctx: { x, y, s, seed, i, col, col2, mono, labels, style }

const P = (pts, extra = {}) => ({ kind: "path", pts, ...extra });

// 0 三角形线框
const tri = (c) => {
  const s = c.s;
  return { w: s * 2, h: s * 1.8, parts: [P([
    { x: s, y: 0 }, { x: s * 2, y: s * 1.7 }, { x: 0, y: s * 1.7 },
  ], { shut: true, color: c.col })] };
};

// 1 方形 / 菱形
const rect = (c) => {
  const s = c.s;
  if (hash01(c.seed, c.i, 11) < 0.45) {
    // 菱形
    return { w: s * 1.8, h: s * 1.8, parts: [P([
      { x: s * 0.9, y: 0 }, { x: s * 1.8, y: s * 0.9 }, { x: s * 0.9, y: s * 1.8 }, { x: 0, y: s * 0.9 },
    ], { shut: true, color: c.col })] };
  }
  return { w: s * 1.7, h: s * 1.3, parts: [{ kind: "rect", x: 0, y: 0, w: s * 1.7, h: s * 1.3, rx: hash01(c.seed, c.i, 12) < 0.5 ? 0 : 2, color: c.col }] };
};

// 2 六边形
const hex = (c) => {
  const s = c.s;
  const pts = [];
  for (let k = 0; k < 6; k++) {
    const a = (Math.PI / 3) * k - Math.PI / 2;
    pts.push({ x: s + Math.cos(a) * s, y: s + Math.sin(a) * s });
  }
  return { w: s * 2, h: s * 2, parts: [P(pts, { shut: true, color: c.col })] };
};

// 3 同心圆环
const rings = (c) => {
  const s = c.s;
  const n = hi(c.seed, c.i, 13, 2, 3);
  const parts = [];
  for (let k = 0; k < n; k++) {
    parts.push({ kind: "circle", cx: s, cy: s, r: s * (0.42 + k * 0.29), color: k === 0 ? c.col2 : c.col, op: 0.9 - k * 0.15 });
  }
  return { w: s * 2, h: s * 2, parts };
};

// 4 十字准星
const cross = (c) => {
  const s = c.s;
  return {
    w: s * 2, h: s * 2,
    parts: [
      { kind: "line", x1: s, y1: 0, x2: s, y2: s * 2, color: c.col },
      { kind: "line", x1: 0, y1: s, x2: s * 2, y2: s, color: c.col },
      { kind: "circle", cx: s, cy: s, r: s * 0.34, color: c.col2 },
    ],
  };
};

// 5 角括号（Figma 选框角）
const corners = (c) => {
  const s = c.s;
  const l = s * 0.42;
  const w = s * 1.8;
  const h = s * 1.25;
  const parts = [
    { kind: "line", x1: 0, y1: l, x2: 0, y2: 0, color: c.col },
    { kind: "line", x1: 0, y1: 0, x2: l, y2: 0, color: c.col },
    { kind: "line", x1: w, y1: 0, x2: w - l, y2: 0, color: c.col },
    { kind: "line", x1: w, y1: 0, x2: w, y2: l, color: c.col },
    { kind: "line", x1: w, y1: h, x2: w - l, y2: h, color: c.col },
    { kind: "line", x1: w, y1: h, x2: w, y2: h - l, color: c.col },
    { kind: "line", x1: 0, y1: h - l, x2: 0, y2: h, color: c.col },
    { kind: "line", x1: 0, y1: h, x2: l, y2: h, color: c.col },
  ];
  return { w, h, parts };
};

// 6 虚线圆 + 中心点
const dashRing = (c) => {
  const s = c.s;
  return {
    w: s * 2, h: s * 2,
    parts: [
      { kind: "circle", cx: s, cy: s, r: s * 0.78, color: c.col, dash: "5 4" },
      { kind: "circle", cx: s, cy: s, r: s * 0.14, color: c.col2, fill: c.col2, op: 0.9 },
    ],
  };
};

// 7 点阵小样
const dots = (c) => {
  const s = c.s;
  const n = hi(c.seed, c.i, 17, 3, 4);
  const pts = [];
  for (let r = 0; r < n; r++)
    for (let k = 0; k < n; k++) pts.push({ x: s * 0.2 + (k * s * 1.3) / (n - 1), y: s * 0.2 + (r * s * 1.3) / (n - 1) });
  return { w: s * 1.7, h: s * 1.7, parts: [{ kind: "dots", pts, r: 1.25, color: c.col, op: 0.7 }] };
};

// 8 尺寸标注线（设计标注：双向箭头 + 数字）
const dimLine = (c) => {
  const s = c.s;
  const w = s * 2.6;
  const val = Math.round(hr(c.seed, c.i, 18, 24, 320));
  const parts = [
    { kind: "line", x1: 0, y1: 0, x2: w, y2: 0, color: c.col },
    { kind: "line", x1: 0, y1: -s * 0.22, x2: 0, y2: s * 0.22, color: c.col, op: 0.8 },
    { kind: "line", x1: w, y1: -s * 0.22, x2: w, y2: s * 0.22, color: c.col, op: 0.8 },
  ];
  if (c.labels) parts.push({ kind: "text", x: w / 2, y: -s * 0.16, text: String(val), fs: Math.max(8, s * 0.42), color: c.col, anchor: "middle", mono: c.mono });
  return { w, h: s * 0.6, parts };
};

// 9 角度弧 + 度数
const angleArc = (c) => {
  const s = c.s;
  const deg = Math.round(hr(c.seed, c.i, 19, 22, 148));
  const a1 = (deg * Math.PI) / 180;
  const parts = [
    { kind: "line", x1: 0, y1: 0, x2: s * 1.6, y2: 0, color: c.col },
    { kind: "line", x1: 0, y1: 0, x2: Math.cos(a1) * s * 1.6, y2: Math.sin(a1) * s * 1.6, color: c.col },
    { kind: "arc", cx: 0, cy: 0, r: s * 0.72, a0: 0, a1, color: c.col2, dash: "3 3" },
  ];
  if (c.labels) {
    const am = a1 / 2;
    parts.push({ kind: "text", x: Math.cos(am) * s * 1.0, y: Math.sin(am) * s * 1.0 + s * 0.12, text: `${deg}°`, fs: Math.max(8, s * 0.4), color: c.col2, anchor: "middle", mono: c.mono });
  }
  return { w: s * 1.7, h: s * 1.7, parts };
};

// 10 坐标标注
const coords = (c) => {
  const s = c.s;
  const x = Math.round(hr(c.seed, c.i, 21, 12, 960));
  const y = Math.round(hr(c.seed, c.i, 22, 8, 540));
  const parts = [
    { kind: "line", x1: 0, y1: 0, x2: s * 0.7, y2: -s * 0.5, color: c.col, op: 0.75 },
    { kind: "circle", cx: 0, cy: 0, r: 2.2, color: c.col2, fill: c.col2 },
  ];
  if (c.labels) parts.push({ kind: "text", x: s * 0.8, y: -s * 0.46, text: `${x}, ${y}`, fs: Math.max(8, s * 0.38), color: c.col, mono: c.mono });
  return { w: s * 2.4, h: s * 0.6, parts };
};

// 11 箭头指引线
const arrow = (c) => {
  const s = c.s;
  const w = s * 2.2;
  const dir = hash01(c.seed, c.i, 23) < 0.5 ? 1 : -1;
  const tip = dir > 0 ? w : 0;
  const tail = dir > 0 ? 0 : w;
  const head = s * 0.34;
  return {
    w, h: s * 0.9,
    parts: [
      { kind: "line", x1: tail, y1: s * 0.45, x2: tip, y2: s * 0.45, color: c.col },
      { kind: "line", x1: tip, y1: s * 0.45, x2: tip - dir * head, y2: s * 0.45 - head * 0.7, color: c.col },
      { kind: "line", x1: tip, y1: s * 0.45, x2: tip - dir * head, y2: s * 0.45 + head * 0.7, color: c.col },
    ],
  };
};

// 12 对齐参考线组
const alignSet = (c) => {
  const s = c.s;
  const h = s * 2.2;
  const w = s * 2.0;
  const n = hi(c.seed, c.i, 24, 2, 3);
  const parts = [];
  for (let k = 0; k < n; k++)
    parts.push({ kind: "line", x1: (w * (k + 0.5)) / n, y1: 0, x2: (w * (k + 0.5)) / n, y2: h, color: c.col, dash: "2 4", op: 0.75 });
  return { w, h, parts };
};

// 13 画板边框（带标签）
const artboard = (c) => {
  const s = c.s;
  const w = s * 2.4;
  const h = s * 1.55;
  const parts = [{ kind: "rect", x: 0, y: s * 0.22, w, h: h - s * 0.22, rx: 1, color: c.col }];
  if (c.labels) parts.push({ kind: "text", x: 0, y: s * 0.16, text: `Frame ${hi(c.seed, c.i, 25, 1, 24)}`, fs: Math.max(8, s * 0.36), color: c.col2, mono: c.mono });
  return { w, h, parts };
};

// 14 图层条（3~5 条横条）
const layerBars = (c) => {
  const s = c.s;
  const n = hi(c.seed, c.i, 26, 3, 5);
  const w = s * 2.2;
  const bh = s * 0.16;
  const gap = s * 0.14;
  const parts = [];
  for (let k = 0; k < n; k++) {
    const lw = w * hr(c.seed, c.i, 27 + k, 0.55, 1);
    parts.push({ kind: "rect", x: 0, y: k * (bh + gap), w: lw, h: bh, rx: bh / 2, color: k % 2 ? c.col2 : c.col, fill: k % 2 ? c.col2 : "none", op: k % 2 ? 0.28 : 0.85 });
  }
  return { w, h: n * (bh + gap), parts };
};

// 15 色板小方块行
const swatches = (c) => {
  const s = c.s;
  const n = hi(c.seed, c.i, 31, 4, 6);
  const side = s * 0.34;
  const gap = s * 0.1;
  const parts = [];
  for (let k = 0; k < n; k++) {
    const col = k % 3 === 0 ? c.col : k % 3 === 1 ? c.col2 : c.col;
    parts.push({ kind: "rect", x: k * (side + gap), y: 0, w: side, h: side, rx: 1, color: col, fill: col, op: 0.16 + (k % 3) * 0.12 });
    parts.push({ kind: "rect", x: k * (side + gap), y: 0, w: side, h: side, rx: 1, color: col, op: 0.9 });
  }
  return { w: n * (side + gap) - gap, h: side, parts };
};

// 16 像素刻度尺
const ruler = (c) => {
  const s = c.s;
  const w = s * 2.8;
  const parts = [{ kind: "line", x1: 0, y1: 0, x2: w, y2: 0, color: c.col }];
  const step = w / 12;
  for (let k = 0; k <= 12; k++) {
    const long = k % 3 === 0;
    parts.push({ kind: "line", x1: k * step, y1: 0, x2: k * step, y2: long ? s * 0.3 : s * 0.16, color: c.col, op: long ? 0.9 : 0.6 });
  }
  if (c.labels) parts.push({ kind: "text", x: 0, y: s * 0.56, text: `${Math.round(hr(c.seed, c.i, 32, 40, 980))}px`, fs: Math.max(8, s * 0.34), color: c.col2, mono: c.mono });
  return { w, h: s * 0.7, parts };
};

// 17 网格板（小方格阵）
const gridPlate = (c) => {
  const s = c.s;
  const w = s * 2;
  const h = s * 1.4;
  const cols = 4;
  const rows = 3;
  const parts = [{ kind: "rect", x: 0, y: 0, w, h, color: c.col, op: 0.85 }];
  for (let k = 1; k < cols; k++) parts.push({ kind: "line", x1: (w * k) / cols, y1: 0, x2: (w * k) / cols, y2: h, color: c.col, op: 0.45 });
  for (let k = 1; k < rows; k++) parts.push({ kind: "line", x1: 0, y1: (h * k) / rows, x2: w, y2: (h * k) / rows, color: c.col, op: 0.45 });
  return { w, h, parts };
};

// 18 星点簇
const starCluster = (c) => {
  const s = c.s;
  const n = hi(c.seed, c.i, 33, 3, 6);
  const parts = [];
  for (let k = 0; k < n; k++) {
    const cx = hr(c.seed, c.i, 34 + k, 0, s * 2);
    const cy = hr(c.seed, c.i, 44 + k, 0, s * 1.6);
    const r = hr(c.seed, c.i, 54 + k, 1.2, 2.6);
    parts.push({ kind: "circle", cx, cy, r, color: k % 2 ? c.col2 : c.col, fill: k % 2 ? c.col2 : c.col, op: 0.55 + hash01(c.seed, c.i, 64 + k) * 0.4 });
  }
  // 连线（星座感）
  if (n >= 3) parts.push(P(parts.slice(0, 3).map((p) => ({ x: p.cx, y: p.cy })), { color: c.col, op: 0.35, dash: "2 3" }));
  return { w: s * 2, h: s * 1.6, parts };
};

// 19 波纹弧（三层同心弧）
const ripples = (c) => {
  const s = c.s;
  const parts = [];
  const a0 = hr(c.seed, c.i, 71, -0.3, 0.3);
  for (let k = 0; k < 3; k++) {
    parts.push({ kind: "arc", cx: 0, cy: 0, r: s * (0.7 + k * 0.45), a0: a0, a1: a0 + Math.PI * 0.62, color: k % 2 ? c.col2 : c.col, op: 0.85 - k * 0.2 });
  }
  return { w: s * 2.2, h: s * 1.8, parts };
};

// 20 贝塞尔藤蔓
const vine = (c) => {
  const s = c.s;
  const w = s * 2.4;
  const h = s * 1.5;
  const parts = [
    P([
      { x: 0, y: h },
      { x: w * 0.3, y: h * 0.1, cx: w * 0.16, cy: h * 0.05 },
      { x: w * 0.66, y: h * 0.55, cx: w * 0.48, cy: h * 0.95 },
      { x: w, y: 0, cx: w * 0.86, cy: h * 0.12 },
    ], { curve: true, color: c.col }),
  ];
  // 叶片小点
  parts.push({ kind: "circle", cx: w * 0.32, cy: h * 0.22, r: 1.9, color: c.col2, fill: c.col2, op: 0.8 });
  parts.push({ kind: "circle", cx: w * 0.7, cy: h * 0.5, r: 1.6, color: c.col2, fill: c.col2, op: 0.65 });
  return { w, h, parts };
};

// 21 闪电折线
const bolt = (c) => {
  const s = c.s;
  const parts = [P([
    { x: s * 0.6, y: 0 }, { x: s * 1.2, y: s * 0.62 }, { x: s * 0.75, y: s * 0.62 },
    { x: s * 1.35, y: s * 1.5 }, { x: s * 0.42, y: s * 0.86 }, { x: s * 0.85, y: s * 0.86 },
  ], { shut: true, color: c.col })];
  return { w: s * 1.4, h: s * 1.5, parts };
};

// 22 雪花六角
const snowflake = (c) => {
  const s = c.s;
  const cx = s;
  const cy = s;
  const parts = [];
  for (let k = 0; k < 3; k++) {
    const a = (Math.PI / 3) * k;
    parts.push({ kind: "line", x1: cx - Math.cos(a) * s, y1: cy - Math.sin(a) * s, x2: cx + Math.cos(a) * s, y2: cy + Math.sin(a) * s, color: c.col });
  }
  for (let k = 0; k < 3; k++) {
    const a = (Math.PI / 3) * k;
    const ex = cx + Math.cos(a) * s * 0.55;
    const ey = cy + Math.sin(a) * s * 0.55;
    parts.push({ kind: "line", x1: ex, y1: ey, x2: ex + Math.cos(a + 1.05) * s * 0.28, y2: ey + Math.sin(a + 1.05) * s * 0.28, color: c.col, op: 0.75 });
    parts.push({ kind: "line", x1: ex, y1: ey, x2: ex + Math.cos(a - 1.05) * s * 0.28, y2: ey + Math.sin(a - 1.05) * s * 0.28, color: c.col, op: 0.75 });
  }
  return { w: s * 2, h: s * 2, parts };
};

// 23 光斑圆（实心+环）
const orb = (c) => {
  const s = c.s;
  return {
    w: s * 2, h: s * 2,
    parts: [
      { kind: "circle", cx: s, cy: s, r: s * 0.62, color: c.col, fill: c.col, op: 0.12 },
      { kind: "circle", cx: s, cy: s, r: s * 0.62, color: c.col, op: 0.7 },
      { kind: "circle", cx: s, cy: s, r: s * 0.26, color: c.col2, fill: c.col2, op: 0.3 },
    ],
  };
};

// 24 分隔符文字
const dividers = (c) => {
  const s = c.s;
  const glyphs = ["— · —", "· · ·", "✦ ✦", "＋ ＋", "//  //"];
  const txt = glyphs[hi(c.seed, c.i, 81, 0, glyphs.length - 1)];
  return {
    w: s * 2.2, h: s * 0.6,
    parts: [{ kind: "text", x: s * 1.1, y: s * 0.42, text: txt, fs: Math.max(9, s * 0.46), color: c.col, anchor: "middle", mono: c.mono, op: 0.8 }],
  };
};

// 25 四角取景括号（Figma 选框角标，wenflash/JIZURA brackets）
const frameBrackets = (c) => {
  const s = c.s * 1.6;
  const L = Math.min(s * 0.34, s * 0.34);
  const parts = [];
  const corners = [[0, 0, 1, 1], [s, 0, -1, 1], [0, s, 1, -1], [s, s, -1, -1]];
  for (const [x, y, dx, dy] of corners) {
    parts.push({ kind: "line", x1: x, y1: y, x2: x + dx * L, y2: y, color: c.col, op: 0.42 });
    parts.push({ kind: "line", x1: x, y1: y, x2: x, y2: y + dy * L, color: c.col, op: 0.42 });
  }
  return { w: s, h: s, parts };
};

// 26 逐字进度刻度尺（wenflash marks-ticks + progress）
const progressTicks = (c) => {
  const s = c.s;
  const w = s * 2.6;
  const parts = [];
  // 刻度线：每 0.42em 一格
  const n = 10;
  for (let k = 0; k <= n; k++) {
    const long = k % 5 === 0;
    parts.push({ kind: "line", x1: (w * k) / n, y1: 0, x2: (w * k) / n, y2: long ? s * 0.26 : s * 0.14, color: c.col, op: long ? 0.5 : 0.28 });
  }
  // 已用进度（前 40~75%）
  const frac = hr(c.seed, c.i, 901, 0.3, 0.78);
  parts.push({ kind: "line", x1: 0, y1: s * 0.36, x2: w * frac, y2: s * 0.36, color: c.col2, sw: 2, op: 0.62 });
  if (c.labels) parts.push({ kind: "text", x: w, y: s * 0.3, text: `${Math.round(frac * 100)}%`, fs: Math.max(8, s * 0.32), color: c.col2, anchor: "end", mono: c.mono, op: 0.7 });
  return { w, h: s * 0.5, parts };
};

// 27 打字扫描头（wenflash marks-scan：一条发光竖线 + 上下刻度）
const scanHead = (c) => {
  const s = c.s;
  const h = s * 1.8;
  return {
    w: s * 0.5, h,
    parts: [
      { kind: "line", x1: s * 0.25, y1: 0, x2: s * 0.25, y2: h, color: c.col, sw: 2, op: 0.55 },
      { kind: "line", x1: 0, y1: 0, x2: s * 0.5, y2: 0, color: c.col, op: 0.8 },
      { kind: "line", x1: 0, y1: h, x2: s * 0.5, y2: h, color: c.col, op: 0.8 },
    ],
  };
};

// 28 图钉批注（Figma comment pin）
const commentPin = (c) => {
  const s = c.s;
  const r = s * 0.52;
  const n = hi(c.seed, c.i, 902, 1, 9);
  return {
    w: s * 1.3, h: s * 1.3,
    parts: [
      { kind: "circle", cx: r, cy: r, r, color: c.col, fill: c.col, op: 0.18 },
      { kind: "circle", cx: r, cy: r, r, color: c.col, op: 0.85 },
      // 尾巴（两条短线组成尖角）
      { kind: "line", x1: r * 0.55, y1: r * 1.62, x2: r * 0.3, y2: r * 1.95, color: c.col, op: 0.85 },
      { kind: "line", x1: r * 1.15, y1: r * 1.7, x2: r * 0.3, y2: r * 1.95, color: c.col, op: 0.85 },
      { kind: "text", x: r, y: r + s * 0.16, text: String(n), fs: Math.max(9, s * 0.42), color: c.col2, anchor: "middle", fw: 700 },
    ],
  };
};

const BUILDERS = [
  tri, rect, hex, rings, cross, corners, dashRing, dots,
  dimLine, angleArc, coords, arrow, alignSet, artboard, layerBars,
  swatches, ruler, gridPlate, starCluster, ripples, vine, bolt,
  snowflake, orb, dividers, frameBrackets, progressTicks, scanHead, commentPin,
];

/** 按索引构造一个装饰形态 */
export function makeDecor(kindIx, c) {
  const b = BUILDERS[kindIx];
  if (!b) return null;
  try {
    return b(c) || null;
  } catch {
    return null;
  }
}

export const DECOR_COUNT = BUILDERS.length;

/**
 * 一组可用的形态索引（按风格池筛选，剔除条件不满足的）。
 * @returns number[] 形态索引
 */
export function decorPoolFor(styleName, seed) {
  const st = styleOf(styleName);
  const pool = st.pool.filter((k) => k < BUILDERS.length);
  return pool.length ? pool : BUILDERS.map((_, i) => i);
}

/**
 * 确定性挑一个形态（同 seed + 同槽位恒定）。
 */
export function pickDecor(styleName, seed, slot, salt = 0) {
  const pool = decorPoolFor(styleName, seed);
  return pool[hi(seed, slot, 900 + salt, 0, pool.length - 1)];
}
