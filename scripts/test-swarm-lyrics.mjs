// scripts/test-swarm-lyrics.mjs — 「Swarm 光标集群」冒烟测试。
// 覆盖：幕划分 / 蓝图构建（jsdom）/ Engine seekTo 状态校准 / 静态预览数据面。
// 运行：node scripts/test-swarm-lyrics.mjs（需先 npm i jsdom 于 scripts/client-test/node_modules，
//       这里直接复用 E:\Project\FoliaMods\scripts\client-test\node_modules 的既有 jsdom）。

import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
// 复用仓库级 scripts/client-test/node_modules 的既有 jsdom（含 junction 的情况也能解析）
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

// ---- jsdom 环境（lyricsTasks 需要 document.createElement）----
const { JSDOM } = require("jsdom");
const dom = new JSDOM("<!doctype html><html><body></body></html>");
global.document = dom.window.document;
global.window = dom.window;
global.SVGElement = dom.window.SVGElement;
global.requestAnimationFrame = (fn) => setTimeout(fn, 16);

const { splitActs, normLines, buildActBlueprint, buildTitleCard, ACT_WINDOW } = await import(
  pathToFileURL(path.resolve(here, "..", "swarm", "lyricsTasks.mjs")).href
);
const { Engine } = await import(pathToFileURL(path.resolve(here, "..", "swarm", "engine.mjs")).href);

// ---------------------------------------------------------- normLines/splitActs
console.log("# normLines / splitActs");
{
  const raw = [
    { startTime: 0, endTime: 3.2, fullText: "第一句歌词" },
    { startTime: 3.5, endTime: 7, fullText: "第二句" },
    { startTime: 40, endTime: 44, fullText: "副歌来了" },
    { startTime: 44.5, endTime: 48, fullText: " encore " },
    { startTime: 50, endTime: 52, fullText: "" }, // 空行应被过滤
  ];
  const lines = normLines(raw);
  ok(lines.length === 4, "空行被过滤");
  ok(lines[3].text === "encore", "文本 trim");
  const acts = splitActs(lines);
  ok(acts.length >= 2, `长间隙分幕（got ${acts.length}）`);
  ok(acts[0].lines.length === 2, "第一幕含前两行");
  ok(acts[1].lines[0].text === "副歌来了", "第二幕从副歌开始");
  ok(acts.every((a) => a.until - a.lines[0].start <= ACT_WINDOW * 2.5 + 2), "幕长有上界");
}

// ---------------------------------------------------------- buildActBlueprint
console.log("# buildActBlueprint");
{
  const act = {
    lines: normLines([
      { startTime: 10, endTime: 14, fullText: "一二三四五六七八九十" },
      { startTime: 14.2, endTime: 18, fullText: "ab" },
      { startTime: 18.5, endTime: 22, fullText: "第三句歌词内容较长一些一些" },
      { startTime: 22.5, endTime: 26, fullText: "第四句" },
      { startTime: 26.5, endTime: 30, fullText: "第五句" },
    ]),
    until: 44,
  };
  const bp = buildActBlueprint(act, 1000, 600, { accent: "#0D99FF", fg: "#f4f4f5", first: true });
  const textTasks = bp.tasks.filter((t) => t.spec.type === "text");
  const guideTasks = bp.tasks.filter((t) => t.spec.type === "guide");
  ok(bp.items.length === act.lines.length, "每行一个 item");
  ok(textTasks.length === bp.items.length, "每行一个 text task");
  ok(bp.tasks.length >= bp.items.length, "tasks ≥ items（可能含 guide）");
  ok(bp.items.every((it) => it.kind === "text"), "items 全为 text");
  ok(guideTasks.every((g) => g.spec.g.deps.length >= 3), `guide 依赖 ≥3 行（got ${guideTasks.map((g) => g.spec.g.deps.length)}）`);
  ok(textTasks.every((t) => t.unlockTime >= 0), "unlockTime 非负");
  const t0 = textTasks[0];
  ok(t0.unlockTime === Math.max(0, 10 - 0.8), `首行提前 0.8s 解锁（got ${t0.unlockTime}）`);
  ok(textTasks.every((t, i) => i === 0 || t.unlockTime >= textTasks[i - 1].unlockTime - 1e-9), "tasks 按时间有序");
  ok(t0.spec.grow === true, "标题行走 grow 步进");
  const ys = bp.items.map((it) => it.y);
  ok(ys.every((y, i) => i === 0 || y > ys[i - 1]), "行 y 单调递增（不重叠）");
  ok(bp.items.every((it) => it.tb.x >= 0 && it.tb.x + it.tb.w <= 1000 + 60), "行横向在容器内（容差 60）");
  ok(textTasks.every((t) => t.dur >= 1.2 && t.dur <= 3.2), "dur 夹取 1.2~3.2");
}

// ---------------------------------------------------------- buildTitleCard
console.log("# buildTitleCard");
{
  const card = buildTitleCard({ title: "Test Song", artist: "Ada" }, 1000, 600, { accent: "#0D99FF" });
  ok(card && card.item.kind === "rect", "标题卡为 rect item");
  ok(card.task.unlockTime === 0.2, "标题卡在 0.2s 解锁");
  ok(card.item.x >= 0 && card.item.x + card.item.w <= 1000, "标题卡在容器内");
  const none = buildTitleCard(null, 1000, 600, { accent: "#0D99FF" });
  ok(none === null, "无歌曲时返回 null");
}

// ---------------------------------------------------------- Engine.seekTo
console.log("# Engine.seekTo");
{
  // 最小 View stub
  const view = {
    W: 1000,
    H: 600,
    vp: { sx: 0, sy: 0, ox: 0, oy: 0, vw: 1000, vh: 600 },
  };
  const act = {
    lines: normLines([
      { startTime: 10, endTime: 14, fullText: "line one" },
      { startTime: 20, endTime: 24, fullText: "line two" },
      { startTime: 30, endTime: 34, fullText: "line three" },
    ]),
    until: 60,
  };
  const bp = buildActBlueprint(act, 1000, 600, { accent: "#0D99FF", fg: "#fff", first: false });
  const engine = new Engine(view, { density: 1 });
  engine.setModel({ items: bp.items, tasks: bp.tasks, guides: bp.guides });

  ok(engine.tasks.every((t) => t.state === "wait"), "初始全部 wait");

  // seek 到第二行中部：第一行应补完成，第二行保持 wait/active，第三行未动
  engine.seekTo(22);
  const states = engine.tasks.map((t) => t.state);
  ok(states[0] === "done", `第一行已补完成（got ${states[0]}）`);
  ok(states[1] === "wait", `第二行未开始（got ${states[1]}）`);
  ok(states[2] === "wait", "第三行未动");
  const it0 = bp.items[0];
  ok(it0.shown === it0.total && it0.vis && it0.done, "第一行文字已满/可见/完成");
  ok(engine.doneCount === 1, `doneCount=1（got ${engine.doneCount}）`);

  // 倒退回第一行之前：全部重置
  engine.seekTo(5);
  ok(engine.tasks.every((t) => t.state === "wait"), "倒退回全部 wait");
  ok(bp.items[0].shown === 0 && !bp.items[0].done, "第一行重置");

  // 越过全部行
  engine.seekTo(99);
  ok(engine.tasks.every((t) => t.state === "done" || t.spec.type === "guide"), "text 全补完成");
  // 再 seek 回去又前进：doneCount 不重复计数
  engine.seekTo(5);
  engine.seekTo(99);
  const doneTexts = engine.tasks.filter((t) => t.spec.type !== "guide" && t.state === "done").length;
  ok(doneTexts === 3, `doneCount 无重复累计（got ${engine.doneCount} vs done tasks ${doneTexts}）`);
  ok(engine.doneCount === doneTexts, `doneCount 与实际一致（got ${engine.doneCount}）`);
}

// ---------------------------------------------------------- available 时间 gate
console.log("# Engine.available 时间 gate");
{
  const view = { W: 1000, H: 600, vp: { sx: 0, sy: 0, ox: 0, oy: 0, vw: 1000, vh: 600 } };
  const act = {
    lines: normLines([
      { startTime: 5, endTime: 8, fullText: "alpha" },
      { startTime: 15, endTime: 18, fullText: "beta" },
    ]),
    until: 30,
  };
  const bp = buildActBlueprint(act, 1000, 600, { accent: "#0D99FF", fg: "#fff" });
  const engine = new Engine(view, { density: 1 });
  engine.setModel({ items: bp.items, tasks: bp.tasks, guides: bp.guides });
  engine.started = true;
  engine.songTime = 4.0;
  ok(engine.available().length === 0, `t=4 未到首行解锁点 4.2（got ${engine.available().length}）`);
  engine.songTime = 4.3;
  ok(engine.available().length === 1, `t=4.3 只解锁首行（got ${engine.available().length}）`);  engine.songTime = 14.5;
  ok(engine.available().length === 2, `t=14.5 两行都解锁（got ${engine.available().length}）`);
}

// ---------------------------------------------------------- 幕切换覆盖
console.log("# actForTime 幕覆盖（经 client 的 ensureAct 等价逻辑）");
{
  const lines = normLines([
    { startTime: 0, endTime: 3, fullText: "a" },
    { startTime: 3.5, endTime: 6, fullText: "b" },
    { startTime: 30, endTime: 33, fullText: "c" },
    { startTime: 33.5, endTime: 36, fullText: "d" },
  ]);
  const acts = splitActs(lines);
  ok(acts.length === 2, `间隙分两幕（got ${acts.length}）`);
  // 幕一覆盖 0~until，幕二从 30 起
  ok(acts[0].lines.length === 2 && acts[1].lines.length === 2, "两幕各两行");
  ok(acts[1].lines[0].start === 30, "幕二起点=30");
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
