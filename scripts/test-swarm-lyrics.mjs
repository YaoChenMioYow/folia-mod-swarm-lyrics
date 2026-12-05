// scripts/test-swarm-lyrics.mjs — 「Swarm 光标集群」冒烟测试（v1.1 滚动世界架构）。
// 覆盖：normLines 词级时间戳 / buildCharTimes 字符映射 / buildBlueprint 整曲单列布局 /
//       frontier gate / typeK 逐字跟唱进度 / seekTo 状态校准。
// 运行：node scripts/test-swarm-lyrics.mjs

import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
// 复用仓库级 scripts/client-test/node_modules 的既有 jsdom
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

// ---- jsdom 环境 ----
const { JSDOM } = require("jsdom");
const dom = new JSDOM("<!doctype html><html><body></body></html>");
global.document = dom.window.document;
global.window = dom.window;
global.SVGElement = dom.window.SVGElement;
global.requestAnimationFrame = (fn) => setTimeout(fn, 16);

const { normLines, buildCharTimes, buildBlueprint, buildTitleCard } = await import(
  pathToFileURL(path.resolve(here, "..", "swarm", "lyricsTasks.mjs")).href
);
const { Engine } = await import(pathToFileURL(path.resolve(here, "..", "swarm", "engine.mjs")).href);
const { prepText } = await import(pathToFileURL(path.resolve(here, "..", "swarm", "view.mjs")).href);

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
  ok(lines[0].words[1].start === 12, "词 start 正确");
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
  ok(charTimes[5].text === undefined, "charTimes 是纯时间对象");
  ok(charTimes[5].start === 11.5 && charTimes[6].start === 12, "空格跨越词间隙");
  ok(charTimes[charTimes.length - 1].end === 13.5, "末字符结束=词尾");
  // 回退：无词级时间戳
  const l2 = normLines([{ startTime: 5, endTime: 9, fullText: "abc" }])[0];
  const r2 = buildCharTimes(l2);
  ok(r2.charTimes.length === 3 && r2.charTimes[0].start === 5 && r2.charTimes[2].end === 9, "无词级时按行均分");
}

// ---------------------------------------------------------- buildBlueprint
console.log("# buildBlueprint 整曲单列布局");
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
  const textTasks = bp.tasks.filter((t) => t.spec.type === "text");
  const texts = bp.items.filter((it) => it.kind === "text");
  const decos = bp.items.filter((it) => it.kind === "line");
  ok(texts.length === lines.length, `每行一个 text item（got ${texts.length}）`);
  ok(textTasks.length === lines.length, "每行一个 text task（guide/deco 另算）");
  ok(decos.length >= 1, `句间隙装饰花纹已生成（got ${decos.length}）`);
  ok(decos.every((d) => d.pts.length >= 4 && d.task && d.task.spec.notBefore > 0), "花纹有锚点/task/notBefore 时机");
  ok(texts.every((it) => it.kind === "text" && it.layer === "world"), "text items 全为 world 层");
  ok(texts.every((it) => it.charTimes && Array.isArray(it.charTimes)), "charTimes 数组存在");
  const ys = texts.map((it) => it.y);
  ok(ys.every((y, i) => i === 0 || y > ys[i - 1]), "行 y 单调递增（单列不重叠）");
  ok(ys[ys.length - 1] > 600, `整曲总高超出单屏（滚动世界生效，got ${ys[ys.length - 1]}）`);
  ok(bp.docH > ys[ys.length - 1], "docH 覆盖尾行+留白");
  ok(bp.lineTop instanceof Map && bp.lineTop.size === lines.length, "lineTop 索引完整");
  ok(bp.items.filter((it) => it.kind === "text").every((it) => it.tb.x >= -60 && it.tb.x + it.tb.w <= 1060), "行横向在容器内（容差 60）");
}

// ---------------------------------------------------------- buildTitleCard
console.log("# buildTitleCard");
{
  const card = buildTitleCard({ title: "Test Song", artist: "Ada" }, 1000, 600, { accent: "#0D99FF" });
  ok(card && card.item.kind === "rect" && card.item.layer === "world", "标题卡为 world 层 rect");
  ok(card.item.label === "Test Song · Ada", "标题卡带歌名");
  const none = buildTitleCard(null, 1000, 600, { accent: "#0D99FF" });
  ok(none === null, "无歌曲时返回 null");
}

// ---------------------------------------------------------- frontier gate
console.log("# Engine frontier gate");
{
  const viewStub = () => {
    const v = {
      W: 1000, H: 600, _sx: 0, _sy: 0,
      get vp() {
        return { sx: this._sx, sy: this._sy, ox: 0, oy: 0, vw: this.W, vh: this.H };
      },
    };
    return v;
  };
  const lines = normLines([
    { startTime: 0, endTime: 3, fullText: "alpha" },
    { startTime: 5, endTime: 8, fullText: "beta" },
    { startTime: 10, endTime: 13, fullText: "gamma" },
  ]);
  const bp = buildBlueprint(lines, 1000, 600, { accent: "#0D99FF", fg: "#fff" });
  const view = viewStub();
  const engine = new Engine(view, { density: 1 });
  engine.setModel({ items: bp.items, tasks: bp.tasks, guides: bp.guides });
  engine.propagateGates();
  engine.started = true;
  engine.frontier = view.vp.sy + view.H; // 初始视口下沿

  // 行 0 在首屏内 → 可用；行 1/2 在屏外 → gate 拦截
  const avail0 = engine.available();
  ok(avail0.length >= 1 && avail0.every((t) => t.y < engine.frontier), `首屏行可用（got ${avail0.length}）`);

  // 滚动到行 1：gate 放行（且时间接近行首，lenient 节流才允许）
  view._sy = bp.lineTop.get(1) - 600 + 60;
  engine.frontier = view._sy + view.H;
  engine.songTime = 5; // 行 1 的 singAt
  const avail1 = engine.available();
  ok(avail1.some((t) => t.id === "line-1"), "滚动后行 1 解锁");
  ok(!avail1.some((t) => t.id === "line-2"), "行 2 仍在 gate 外");
  // 时间尚早时同样不放行（避免光标提前扎堆）
  view._sy = 0;
  engine.frontier = view.H;
  engine.songTime = 0;
  ok(!engine.available().some((t) => t.id === "line-1"), "时间未近行首不放行（节流）");
}

// ---------------------------------------------------------- typeK 逐字跟唱
console.log("# Engine typeK 逐字进度");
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
  const it = bp.items[0];
  prepText(it); // 测试不经 view.makeNode，手动跑文本拆分
  ok(it.charTimes.length === it.seq.length, `charTimes 与 prepText 归一化长度一致（${it.charTimes.length} vs ${it.seq.length}）`);

  const view = { W: 1000, H: 600, _sx: 0, _sy: 0, vp: { sx: 0, sy: 0, ox: 0, oy: 0, vw: 1000, vh: 600 } };
  const engine = new Engine(view, { density: 1 });
  engine.setModel({ items: bp.items, tasks: bp.tasks, guides: bp.guides });
  engine.ready = true;

  // shownAtTime 二分
  ok(engine.shownAtTime(it.charTimes, 9.9) === 0, "t=9.9 显 0 字");
  ok(engine.shownAtTime(it.charTimes, 10.5) > 0 && engine.shownAtTime(it.charTimes, 10.5) < 6, "t=10.5 显部分 hello");
  ok(engine.shownAtTime(it.charTimes, 12.5) >= 6, "t=12.5 进入 world");
  ok(engine.shownAtTime(it.charTimes, 14) === it.charTimes.length, "t=14 全显");

  // seekTo 中部：构建进度（reveal）直接落位
  engine.seekTo(12.5, 0);
  ok(it.reveal > 0 && it.reveal < 1, `seek t=12.5 构建进度部分（${it.reveal && it.reveal.toFixed(2)}）`);
  ok(it.shown === it.total, "文字全量在场（clip 控制可见区）");
  ok(it.vis, "行可见");
  // 完成行状态
  engine.seekTo(14.5, 0);
  ok(it.reveal === 1 && it.done, "t=14.5 行构建完成");
  ok(engine.tasks[0].state === "done", "task done");
  // doneCount 一致性（倒退再前进）
  engine.seekTo(9, 0);
  engine.seekTo(14.5, 0);
  ok(engine.doneCount === 1, `倒退重进不重复计数（got ${engine.doneCount}）`);
  ok(it.shown === 0 || it.shown === it.total || it.editing, "倒退后状态合理");
}

// ---------------------------------------------------------- seekTo 倒退重置
console.log("# seekTo 倒退重置");
{
  const lines = normLines([
    { startTime: 0, endTime: 3, fullText: "one" },
    { startTime: 5, endTime: 8, fullText: "two" },
    { startTime: 10, endTime: 13, fullText: "three" },
    { startTime: 15, endTime: 18, fullText: "four" },
    { startTime: 20, endTime: 23, fullText: "five" },
    { startTime: 25, endTime: 28, fullText: "six" },
  ]);
  const bp = buildBlueprint(lines, 1000, 600, { accent: "#0D99FF", fg: "#fff" });
  const view = { W: 1000, H: 600, _sx: 0, _sy: 0, vp: { sx: 0, sy: 0, ox: 0, oy: 0, vw: 1000, vh: 600 } };
  const engine = new Engine(view, { density: 1 });
  engine.setModel({ items: bp.items, tasks: bp.tasks, guides: bp.guides });
  engine.propagateGates();
  engine.ready = true;
  engine.seekTo(99, bp.docH);
  const doneBefore = engine.tasks.filter((t) => t.spec.type === "text" && t.state === "done").length;
  ok(doneBefore === 6, `全部补完成（${doneBefore}）`);
  // 倒退到中段：视口对准行 2（行 4/5 在视口下沿之外）
  const sy2 = Math.max(0, bp.lineTop.get(2) - 200);
  engine.seekTo(11, sy2);
  const states = engine.tasks.filter((t) => t.spec.type === "text").map((t) => t.state);
  ok(states.slice(0, 3).every((s) => s === "done"), `视口内前三行保持 done（got ${states.slice(0, 3)}）`);
  ok(states[4] === "wait" && states[5] === "wait", `视口外的行 4/5 被重置（got ${states[4]},${states[5]}）`);
  const doneCount = engine.tasks.filter((t) => t.spec.type === "text" && t.state === "done").length;
  ok(engine.doneCount === doneCount, `doneCount 与实际一致（${engine.doneCount} vs ${doneCount}）`);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
