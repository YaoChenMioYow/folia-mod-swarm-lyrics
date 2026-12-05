// swarm/lyricsTasks.mjs — 歌词 → 集群蓝图（本模组新写，编排思路承接 swarm-cursors）。
//
// 整首歌几十行歌词单屏放不下，也不该一次全建：把歌词按「时间窗」分幕（act），
// 每幕只包含 ±窗内的行，幕切换时旧幕淡出、新幕重建。蓝图为当前幕生成：
//   - 每行歌词 = text item + task（unlockTime = 行startTime - 提前量）
//   - 行横向错落（居中 ± 偏移），行距随字号；≥3 行同 x 时拉一条参考线 guide
//   - 大字号行（标题/长句）走 grow 步进
//
// text item 结构与 view.prepText 约定一致：
//   { kind:'text', full:<div>, tb:{x,y,w,h}, fs, lh, align, x,y,w,h, op, fade, layer:'over' }

import { rand, clamp } from "./util.mjs";

const ACT_WINDOW = 24; // 每幕时间窗（秒）：当前行前 6s 后 12s 左右
const LEAD = 0.8; // 任务提前解锁量（拉框先行）
const MAX_ROW_W = 0.72; // 行最大宽度占比

// 简单转义（歌词可能含 < > &）
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** 把 ctx.lines 的行转成普通化结构。 */
function normLines(lines) {
  return (lines || [])
    .map((l, i) => {
      const start = Number.isFinite(l.startTime) ? l.startTime : 0;
      const end = Number.isFinite(l.endTime) ? l.endTime : start + 3;
      const text = String(l.fullText || l.text || "").trim();
      return { index: i, start, end, text, chars: l.chars || null };
    })
    .filter((l) => l.text.length > 0);
}

/** 幕划分：按时间轴把行分组，每幕覆盖一个 ACT_WINDOW 窗口。 */
function splitActs(lines) {
  const acts = [];
  let cur = null;
  for (const l of lines) {
    if (!cur || l.start > cur.until) {
      cur = { until: l.start + ACT_WINDOW, lines: [] };
      acts.push(cur);
    }
    cur.lines.push(l);
    // 幕截止时间随行推进：最后一行结束 + 缓冲
    cur.until = Math.max(cur.until, l.end + 1.5);
    if (cur.until - cur.lines[0].start > ACT_WINDOW * 1.6 && cur.lines.length >= 3) {
      // 幕过载：提前收束，后续行开新幕（重叠期允许过渡）
      cur.until = Math.min(cur.until, cur.lines[cur.lines.length - 1].end + 1);
    }
  }
  return acts;
}

/**
 * 构建一幕的蓝图。
 * @param act 幕（行数组）
 * @param W,H 容器尺寸
 * @param opts {accent, fg, sub, first:bool} first=歌曲第一幕（含标题卡）
 * @returns {items, tasks, guides, endTime}
 */
export function buildActBlueprint(act, W, H, opts = {}) {
  const items = [];
  const tasks = [];
  const guides = [];
  const rows = [];
  const actStart = act.lines[0].start;
  const isTitle = opts.first || act.lines.length <= 2;

  // 标题行（第一幕首行或单独行）字号更大
  const baseFs = clamp(Math.round(H * 0.058), 26, 64);
  const titleFs = clamp(Math.round(H * 0.085), 36, 88);

  let y = H * 0.16 + rand(-12, 12);
  act.lines.forEach((l, i) => {
    const isHead = isTitle && i === 0 && l.text.length <= 16;
    const fs = isHead ? titleFs : baseFs * (0.86 + Math.min(0.28, l.text.length / 60) * 0.4);
    const lh = Math.round(fs * 1.32);
    const maxW = Math.round(W * MAX_ROW_W);
    const offX = rand(-0.03, 0.03) * W;
    const x = Math.round(W / 2 - maxW / 2 + offX);
    const wrap = Math.max(1, Math.ceil(l.text.length * fs * 1.05 / maxW));
    const h = wrap * lh;
    const cx = Math.round(W / 2 + offX * 1.6 - (isHead ? 0 : rand(-18, 18)));

    const full = document.createElement("div");
    full.style.cssText = `font-family:Inter,"PingFang SC","Microsoft YaHei",system-ui,sans-serif;font-weight:${isHead ? 700 : 600};font-size:${fs}px;line-height:${lh}px;letter-spacing:${(fs * 0.01).toFixed(2)}px;color:${isHead ? opts.accent : opts.fg};`;
    full.innerHTML = esc(l.text);

    const it = {
      kind: "text",
      full,
      layer: "over",
      key: l.index,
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
      editing: false,
      done: false,
      styled: false,
      op: 1,
      fade: 1,
      v: 0,
      rv: -1,
    };
    items.push(it);
    rows.push({ it, l, isHead, cx });

    const task = {
      id: `line-${l.index}`,
      y: Math.round(y),
      layer: "over",
      unlockTime: Math.max(0, l.start - LEAD),
      dur: Math.min(3.2, Math.max(1.2, (l.end - l.start) * 0.9)),
      deps: [],
      state: "wait",
      doneAt: null,
      spec: { type: "text", it, grow: isHead || fs >= baseFs * 1.25 },
    };
    tasks.push(task);
    it.task = task;

    y += h + Math.round(lh * 0.62 + rand(0, 18));
  });

  // 参考线：≥3 行中心 x 接近（±26px）时拉一条竖线
  if (rows.length >= 3) {
    const xs = rows.map((r) => r.cx).sort((a, b) => a - b);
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
          y: Math.round(rows[0].it.y),
          layer: "over",
          unlockTime: Math.max(0, actStart - LEAD),
          dur: 1,
          deps: [],
          state: "wait",
          doneAt: null,
          spec: { type: "guide", g },
        };
        guides.push(g);
        tasks.push(gtask);
        g.task = gtask;
        // 相关行挂 snap：drawText 完成后把行吸附到参考线
        for (const r of rows)
          if (Math.abs(r.cx - pos) < 40 && r.it.task) {
            r.it.task.spec.snap = g;
            g.deps.push(r.it.task);
          }
        break;
      }
    }
  }

  tasks.sort((a, b) => a.unlockTime - b.unlockTime || a.y - b.y);
  const endTime = Math.max(...act.lines.map((l) => l.end));
  return { items, tasks, guides, endTime };
}

/** 第一幕附带的标题卡（专辑框）：一个 rect item 框住歌名。 */
export function buildTitleCard(song, W, H, opts = {}) {
  if (!song || !song.title) return null;
  const title = String(song.title);
  const w = clamp(Math.round(W * 0.34), 240, 460);
  const h = clamp(Math.round(H * 0.1), 64, 130);
  const x = Math.round(W * 0.5 - w / 2 + rand(-0.08, 0.08) * W);
  const y = Math.round(H * 0.08 + rand(-10, 10));
  const it = {
    kind: "rect",
    layer: "under",
    x,
    y,
    w,
    h,
    dx: 0,
    dy: 0,
    radius: 14,
    css: `background-color:${hexA(opts.accent, 0.16)};border:1.5px solid ${opts.accent};`,
    // 标题卡内嵌歌名文本（卡片完成后随 .f 淡入）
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
    layer: "under",
    unlockTime: 0.2,
    dur: 1.4,
    deps: [],
    state: "wait",
    doneAt: null,
    spec: { type: "rect", it },
  };
  return { item: it, task };
}

const hexA = (hex, a) => {
  const v = /^#[0-9a-fA-F]{6}$/.test(String(hex)) ? String(hex).slice(1) : "0D99FF";
  const r = parseInt(v.slice(0, 2), 16), g = parseInt(v.slice(2, 4), 16), b = parseInt(v.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${a})`;
};

/** 按时间找当前幕。 */
export function actForTime(acts, time) {
  for (let i = acts.length - 1; i >= 0; i--) {
    if (time >= acts[i].start) return acts[i];
  }
  return acts[0] || null;
}

export function splitActsExport(lines) {
  return normLines(lines);
}

export { splitActs, normLines, ACT_WINDOW, LEAD };
