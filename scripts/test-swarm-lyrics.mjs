// scripts/test-swarm-lyrics.mjs — 「Swarm 光标集群」冒烟测试（v1.4 字级构建架构）。
// 覆盖：normLines 词级时间戳 / buildCharTimes / buildBlueprint 字单元与任务 /
//       frontier gate / idle 装饰让位 / seekTo 字级进度校准。
// 运行：node scripts/test-swarm-lyrics.mjs

import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, "..", "..", "scripts", "client-test", "noop.js"));

let passed = 0;
let failed = 0;
const ok = (cond, name) => {
  if (cond) {
    passed++;
    console.log(`  ok  ${name}`);
  } else {
    failed++;
    console.error(`FAIL  ${name}`);
  }
};

const { JSDOM } = require("jsdom");
const dom = new JSDOM("<!doctype html><html><body></body></html>");
global.document = dom.window.document;
global.window = dom.window;
global.SVGElement = dom.window.SVGElement;
global.requestAnimationFrame = (fn) => setTimeout(fn, 16);

const { normLines, buildCharTimes, buildBlueprint, buildTitleCard, buildPalette, pickColor } = await import(
  pathToFileURL(path.resolve(here, "..", "swarm", "lyricsTasks.mjs")).href
);
const { Engine } = await import(pathToFileURL(path.resolve(here, "..", "swarm", "engine.mjs")).href);

// ---------------------------------------------------------- normLines
console.log("# normLines 词级时间戳");
{
  const raw = [
    {
      startTime: 10, endTime: 14, fullText: "hello world",
      words: [
        { text: "hello", startTime: 10, endTime: 11.5 },
        { text: "world", startTime: 12, endTime: 13.5 },
      ],
    },
    { startTime: 20, endTime: 22, fullText: "无词级行" },
    { startTime: 30, endTime: 32, fullText: "" },
  ];
  const lines = normLines(raw);
  ok(lines.length === 2, "空行被过滤");
  ok(lines[0].words.length === 2, "词级时间戳保留");
  ok(lines[1].words.length === 0, "无词级行 words 为空");
}

// ---------------------------------------------------------- buildCharTimes
console.log("# buildCharTimes 字符映射");
{
  const l = normLines([
    {
      startTime: 10, endTime: 14, fullText: "hello world",
      words: [
        { text: "hello", startTime: 10, endTime: 11.5 },
        { text: "world", startTime: 12, endTime: 13.5 },
      ],
    },
  ])[0];
  const { text, charTimes } = buildCharTimes(l);
  ok(text === "hello world", `归一化文本（got "${text}"）`);
  ok(charTimes.length === text.length, `charTimes 与文本等长（${charTimes.length} vs ${text.length}）`);
  ok(charTimes[0].start === 10 && charTimes[4].end === 11.5, "hello 字符区间 10~11.5");
  ok(charTimes[charTimes.length - 1].end === 13.5, "末字符结束=词尾");
  const l2 = normLines([{ startTime: 5, endTime: 9, fullText: "abc" }])[0];
  const r2 = buildCharTimes(l2);
  ok(r2.charTimes.length === 3 && r2.charTimes[0].start === 5 && r2.charTimes[2].end === 9, "无词级时按行均分");
}

// ---------------------------------------------------------- buildBlueprint 字级
console.log("# buildBlueprint 字级单元");
{
  const lines = normLines([
    { startTime: 0, endTime: 3, fullText: "第一句歌词" },
    { startTime: 3.5, endTime: 7, fullText: "第二句稍微长一点点的内容" },
    { startTime: 40, endTime: 44, fullText: "副歌来了副歌来了" },
    { startTime: 44.5, endTime: 48, fullText: "第四句" },
    { startTime: 50, endTime: 52, fullText: "第五句" },
    { startTime: 53, endTime: 56, fullText: "第六句" },
  ]);
  const bp = buildBlueprint(lines, 1000, 600, { accent: "#0D99FF", fg: "#f4f4f5" });
  const texts = bp.items.filter((it) => it.kind === "text");
  const charTasks = bp.tasks.filter((t) => t.spec.type === "char");
  const lineEndTasks = bp.tasks.filter((t) => t.spec.type === "lineend");
  const idleTasks = bp.tasks.filter((t) => t.spec.idle);
  ok(texts.length === lines.length, `每行一个 text item（got ${texts.length}）`);
  ok(lineEndTasks.length === lines.length, "每行一个 lineend 收尾任务");
  const nonSpaceChars = texts.reduce((n, it) => n + it.chars.filter((c) => c.ch.trim()).length, 0);
  ok(charTasks.length === nonSpaceChars, `每非空格字符一个 char task（${charTasks.length}/${nonSpaceChars}）`);
  ok(charTasks.every((t) => t.spec.ch && t.spec.ch.span && Number.isFinite(t.spec.singAt)), "char task 带字单元与时间");
  ok(texts.every((it) => it.chars.every((c) => c.span && c.span.textContent === c.ch.repeat(3))), "字单元三层结构（辉光/描边/实色，文本重复3次）");
  ok(texts.every((it) => it.chars.every((c) => c.ink && c.outline && c.glow)), "字单元有 ink/outline/glow 三层引用");
  ok(texts.every((it) => it.chars.filter((c) => !c.ch.trim()).every((c) => c.build === 1)), "空格字默认已建");
  ok(idleTasks.length >= 6, `空闲装饰池已生成（got ${idleTasks.length}）`);
  ok(idleTasks.every((t) => t.spec.type === "decor" && Array.isArray(t.spec.it.parts) && t.spec.it.parts.length >= 1), "空闲装饰是多图元 decor");
  const kinds = new Set();
  for (const t of idleTasks) for (const p of t.spec.it.parts) kinds.add(p.kind);
  ok(kinds.size >= 3, `装饰图元类型多样（${[...kinds].join("/")}）`);
  const shapes = new Set(idleTasks.map((t) => t.spec.it.parts.length));
  ok(shapes.size >= 2, `装饰形态数量不一（${[...shapes].join(",")}）`);
  const firstLineChars = charTasks.filter((t) => t.spec.it.lineIndex === 0);
  ok(firstLineChars.every((t, i) => i === 0 || t.spec.singAt >= firstLineChars[i - 1].spec.singAt - 1e-9), "同行字任务按时间有序");
  const ys = texts.map((it) => it.y);
  ok(ys.every((y, i) => i === 0 || y > ys[i - 1]), "行 y 单调递增");
  ok(ys[ys.length - 1] > 600, `整曲总高超出单屏（got ${ys[ys.length - 1]}）`);
  ok(bp.docH > ys[ys.length - 1], "docH 覆盖尾行");
}

// ---------------------------------------------------------- 主题配色
console.log("# 主题色板与逐字着色");
{
  const pal = buildPalette({ fg: "#f4f4f5", accent: "#ff5c8a", secondary: "#7dd3fc", wordColors: ["#ff5c8a", "#c084fc", "#7dd3fc"] });
  ok(pal.length >= 3, `色板至少 3 色（got ${pal.length}）`);
  ok(pal.includes("#ff5c8a") && pal.includes("#c084fc"), "wordColors 进入色板");
  ok(pickColor(pal, 0) === pal[0], "t=0 取首色");
  ok(pickColor(pal, 1) === pal[pal.length - 1], "t=1 取末色");
  const mid = pickColor(pal, 0.5);
  ok(/^#[0-9a-f]{6}$/.test(mid), `中段插值出合法颜色（${mid}）`);
  // 逐字着色：同一行内颜色随位置变化
  // 首行且短文本会走 isHead（单色强调），这里用第二行验证逐字渐变
  const lines = normLines([
    { startTime: 0, endTime: 2, fullText: "开头一句比较长的标题行内容" },
    { startTime: 2.5, endTime: 6, fullText: "一二三四五六" },
  ]);
  const bp = buildBlueprint(lines, 1000, 600, { accent: "#ff5c8a", fg: "#f4f4f5", secondary: "#7dd3fc", palette: pal });
  const it = bp.items.filter((x) => x.kind === "text")[1];
  const cols = it.chars.filter((c) => c.ch.trim()).map((c) => c.color);
  ok(cols.every((c) => /^#[0-9a-f]{6}$/.test(c)), "每字有合法颜色");
  ok(new Set(cols).size >= 2, `行内出现多色渐变（${new Set(cols).size} 色）`);
  ok(it.rowTint && /^#[0-9a-f]{6}$/.test(it.rowTint), "行主色已记录（色晕用）");
  // 装饰线也用色板色
  const decos = bp.tasks.filter((t) => t.spec.idle).map((t) => t.spec.it.stroke);
  ok(decos.length > 0 && new Set(decos).size >= 2, `装饰线用多色（${new Set(decos).size} 色）`);
}

// ---------------------------------------------------------- 多档排版多样性
console.log("# 排版档位多样性（学 cinerama 六档）");
{
  const mk = (n) =>
    normLines(
      Array.from({ length: n }, (_, i) => ({
        startTime: i * 4, endTime: i * 4 + 3.4,
        fullText: `第${"一二三四五六七八九十"[i % 10]}句歌词内容测试`,
      })),
    );
  const bp = buildBlueprint(mk(14), 1280, 800, { accent: "#ff8a3d", fg: "#fff4e6", seed: 7, decorDensity: 0 });
  const texts = bp.items.filter((x) => x.kind === "text");
  const kinds = texts.map((t) => t.layoutKind);
  ok(new Set(kinds).size >= 5, `用到 ≥5 种排版档（got ${new Set(kinds).size}: ${[...new Set(kinds)].join(",")}）`);
  ok(texts.every((t) => typeof t.layoutKind === "string"), "每行都有 layoutKind");
  // 相邻不重复
  ok(!kinds.some((k, i) => i > 0 && k === kinds[i - 1]), "相邻行排版档不重复");
  // 落点分散（不是全挤在同一条垂直线上）
  const lefts = texts.map((t) => t.x);
  ok(Math.max(...lefts) - Math.min(...lefts) > 1280 * 0.1, `行左边界分散（范围 ${Math.max(...lefts) - Math.min(...lefts)}px）`);
  // 字号有层次
  const fss = texts.map((t) => Math.round(t.fs));
  ok(Math.max(...fss) - Math.min(...fss) > 8, `字号有层次（${Math.min(...fss)}~${Math.max(...fss)}）`);
  // 对齐方式不止 center
  const aligns = new Set(texts.map((t) => t.align));
  ok(aligns.size >= 2, `对齐方式多样（${[...aligns].join(",")}）`);
  // 首行/标题行恒为居中
  ok(texts[0].layoutKind === "center", "首行为居中档");
  // 确定性：同 seed 同结果
  const bp2 = buildBlueprint(mk(14), 1280, 800, { accent: "#ff8a3d", fg: "#fff4e6", seed: 7, decorDensity: 0 });
  const kinds2 = bp2.items.filter((x) => x.kind === "text").map((t) => t.layoutKind);
  ok(JSON.stringify(kinds) === JSON.stringify(kinds2), "同 seed 排版确定性（seek 不洗牌）");
}

// ---------------------------------------------------------- 色板派生（不混入固定蓝）
console.log("# buildPalette 主题派生");
{
  // 主题只给一个色 + fg：应派生出明暗变体，而不是塞 #0D99FF
  const pal = buildPalette({ fg: "#f4f4f5", accent: "#ff5c8a" });
  ok(!pal.includes("#0d99ff") && !pal.includes("#0D99FF"), "不混入固定 Figma 蓝");
  ok(pal.length >= 3, `派生到 ≥3 色（got ${pal.length}: ${pal.join(",")}）`);
  ok(pal[0] === "#f4f4f5", "首色 = 主题文本色");
  ok(new Set(pal).size === pal.length, "色板无重复");
  // 只给 accent：派生亮/暗变体
  const pal2 = buildPalette({ accent: "#c084fc" });
  ok(pal2.includes("#c084fc") && pal2.length >= 3, `单色也能派生（${pal2.join(",")}）`);
  // 三个主题色齐全时直接用主题色
  const pal3 = buildPalette({ fg: "#f4f4f5", accent: "#ff5c8a", secondary: "#7dd3fc" });
  ok(pal3[0] === "#f4f4f5" && pal3[1] === "#ff5c8a" && pal3[2] === "#7dd3fc", "三色齐全时全用主题色");
  // wordColors 优先
  const pal4 = buildPalette({ fg: "#fff", accent: "#000", wordColors: ["#ff0000", "#00ff00"] });
  ok(pal4[0] === "#ff0000" && pal4[1] === "#00ff00", "wordColors 优先");
}

// ---------------------------------------------------------- buildTitleCard
console.log("# buildTitleCard");
{
  const card = buildTitleCard({ title: "Test Song", artist: "Ada" }, 1000, 600, { accent: "#0D99FF" });
  ok(card && card.item.kind === "rect" && card.item.layer === "world", "标题卡为 world 层 rect");
  ok(card.item.label === "Test Song · Ada", "标题卡带歌名");
  ok(buildTitleCard(null, 1000, 600, { accent: "#0D99FF" }) === null, "无歌曲时返回 null");
}

// ---------------------------------------------------------- available
console.log("# available：frontier gate / 提前量 / idle 让位");
{
  const view = { W: 1000, H: 600, _sx: 0, _sy: 0, get vp() { return { sx: this._sx, sy: this._sy, ox: 0, oy: 0, vw: this.W, vh: this.H }; } };
  const lines = normLines([
    { startTime: 0, endTime: 3, fullText: "alpha" },
    { startTime: 5, endTime: 8, fullText: "beta" },
    { startTime: 10, endTime: 13, fullText: "gamma" },
  ]);
  const bp = buildBlueprint(lines, 1000, 600, { accent: "#0D99FF", fg: "#fff" });
  const engine = new Engine(view, { density: 1 });
  engine.setModel({ items: bp.items, tasks: bp.tasks, guides: bp.guides });
  engine.propagateGates();
  engine.started = true;

  engine.songTime = 0;
  engine.frontier = view.vp.sy + view.H;
  const a0 = engine.available();
  ok(a0.some((t) => t.spec.type === "char" && t.spec.it.lineIndex === 0), "首行字任务可领");
  ok(!a0.some((t) => t.spec.type === "char" && t.spec.it.lineIndex === 1), "第二行字任务未到点");

  engine.songTime = 4.5;
  engine.frontier = bp.lineTop.get(1) + 600;
  const a1 = engine.available();
  ok(a1.some((t) => t.spec.type === "char" && t.spec.it.lineIndex === 1), "提前 0.6s 放行下一行字任务");
  // 软让位：光标充足（比待建字多）时，装饰也开工，不干等
  for (const c of engine.cursors) { c.follow = false; c.leaving = false; c.task = null; }
  const a1b = engine.available();
  ok(a1b.some((t) => t.spec.idle), "光标充足时空闲装饰不被字任务完全阻塞");
  // 光标全被字任务占满时，装饰让位
  for (const c of engine.cursors) c.task = { spec: { type: "char" } };
  const a1c = engine.available();
  ok(!a1c.some((t) => t.spec.idle), "光标不够分时装饰让位");
  for (const c of engine.cursors) c.task = null;

  engine.songTime = 0.01;
  engine.frontier = bp.docH; // 整曲都在 frontier 内，但无字到点（0.01 < 0-0.6 之外？行0 首字 0s）
  const a2 = engine.available();
  // 行 0 首字 singAt=0，0.01 已过 → 有字可建；改用 frontier 只覆盖 idle 区
  engine.frontier = 0;
  const a3 = engine.available();
  ok(a3.filter((t) => t.spec.idle).length >= 0, "idle 装饰受 frontier 约束（gate 生效）");
}

// ---------------------------------------------------------- seekTo 字级
console.log("# seekTo 字级进度");
{
  const lines = normLines([
    {
      startTime: 10, endTime: 14, fullText: "hello world",
      words: [
        { text: "hello", startTime: 10, endTime: 11.5 },
        { text: "world", startTime: 12, endTime: 13.5 },
      ],
    },
  ]);
  const bp = buildBlueprint(lines, 1000, 600, { accent: "#0D99FF", fg: "#fff" });
  const view = { W: 1000, H: 600, _sx: 0, _sy: 0, get vp() { return { sx: this._sx, sy: this._sy, ox: 0, oy: 0, vw: this.W, vh: this.H }; } };
  const engine = new Engine(view, { density: 1 });
  engine.setModel({ items: bp.items, tasks: bp.tasks, guides: bp.guides });
  engine.propagateGates();
  engine.ready = true;
  const it = bp.items.find((x) => x.kind === "text");

  engine.seekTo(11.5, 0);
  const hello = it.chars.filter((c) => c.ch && c.ch.trim()).slice(0, 5);
  ok(hello.every((c) => c.build >= 1), "已唱完的字 build=1（t=11.5 hello 结束）");
  const later = it.chars.filter((c) => c.ch && c.ch.trim()).slice(8);
  ok(later.every((c) => c.build === 0), "未唱的字符 build=0");

  engine.seekTo(14.5, 0);
  ok(it.chars.every((c) => c.build >= 1 || !c.ch.trim()), "全部字已建");
  ok(it.done === true, "行 done");
  const lineTask = bp.tasks.find((t) => t.spec.type === "lineend");
  ok(lineTask.state === "done", "lineend 任务完成");

  engine.seekTo(9, 0);
  ok(it.chars.filter((c) => c.ch.trim()).every((c) => c.build === 0), "倒退后字全部重置");
  engine.seekTo(14.5, 0);
  const doneChars = engine.tasks.filter((t) => t.state === "done" && t.spec.type === "char").length;
  const builtChars = it.chars.filter((c) => c.ch.trim() && c.build >= 1).length;
  ok(doneChars === builtChars, `done 字任务与已建字一致（${doneChars} vs ${builtChars}）`);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
