// mods/swarm-lyrics/client.mjs
// 「Swarm 光标集群」歌词动画：改编自 Joel Califa 的 Swarm（swarm-cursors 移植底本）。
// 一群设计工具光标（crosshair 拉框、I-beam 逐字打字、标尺参考线）随播放进度把歌词
// 现场「重建」出来：整首歌词单列排在滚动世界里，视图平滑滚动跟随当前句，
// 光标随视图推进逐行构建，逐字显现跟唱（词级时间戳驱动）。
//
// 契约（lizi-001 / wenflash / visualizer-kinetic 已装模组实证 + asar 调查）：
// ctx.lines / ctx.lyricTime.get() / ctx.getLineIndex() / ctx.onLyricTime /
// ctx.isPaused() / ctx.getTheme() / ctx.song / ctx.coverUrl / ctx.onFrame /
// ctx.onResize(冻结{width,height}) / ctx.onChange / ctx.getDisplay() / ctx.staticMode

import { View } from "./swarm/view.mjs";
import { Engine } from "./swarm/engine.mjs";
import { Sound } from "./swarm/sound.mjs";
import { buildBlueprint, normLines, buildPalette, makeIdleDecorAt } from "./swarm/lyricsTasks.mjs";
import { BLUE, clamp } from "./swarm/util.mjs";

// 颜色默认值必须是合法 #rrggbb（宿主 settings 校验硬要求，空串会拒载整个模组）。
// 「跟随主题」改用另一个信号表达：设置值 === 默认值 且用户从未改过 → 跟主题。
const DECOR_STYLE_OK = new Set(["random", "blueprint", "neon", "paper", "hud"]);
const FOLLOW = "#010101"; // 哨兵值：任何等于它的设置都视为「跟随主题」（几乎不会有人主动选）
const DEFAULTS = {
  sound: false,
  density: 1,
  speed: "1",
  textColor: FOLLOW,
  accent: FOLLOW,
  decorStyle: "random",
  decorDensity: 1,
  decorLabels: true,
  mouseFollow: true,
};

// 合法 hex 判断（空串视为「跟随主题」）
const isHex = (v) => /^#[0-9a-fA-F]{6}$/.test(String(v || ""));

const SETTINGS = [
  {
    key: "density", type: "number", min: 0.4, max: 1.5, step: 0.05, defaultValue: DEFAULTS.density,
    label: { "zh-CN": "光标密度", en: "Cursor density" },
    description: { "zh-CN": "同屏光标数量倍率。", en: "Multiplier for on-screen cursors." },
    group: { "zh-CN": "集群", en: "Swarm" },
  },
  {
    key: "speed", type: "select", defaultValue: DEFAULTS.speed,
    options: [
      { value: "1", label: { "zh-CN": "1× 悠闲", en: "1× relaxed" } },
      { value: "2", label: { "zh-CN": "2× 利落", en: "2× brisk" } },
      { value: "3", label: { "zh-CN": "3× 疾速", en: "3× rapid" } },
    ],
    label: { "zh-CN": "构建速度", en: "Build speed" }, group: { "zh-CN": "集群", en: "Swarm" },
  },
  {
    key: "textColor", type: "color", defaultValue: DEFAULTS.textColor,
    label: { "zh-CN": "歌词颜色", en: "Lyrics color" },
    description: { "zh-CN": "保持默认（近黑 #010101）即跟随主题主色；选其它颜色才覆盖。", en: "Keep the default black to follow the theme; pick another color to override." },
    group: { "zh-CN": "外观", en: "Appearance" },
  },
  {
    key: "accent", type: "color", defaultValue: DEFAULTS.accent,
    label: { "zh-CN": "强调色", en: "Accent" },
    description: { "zh-CN": "保持默认（近黑 #010101）即跟随主题强调色；选其它颜色才覆盖。", en: "Keep the default black to follow the theme accent; pick another color to override." },
    group: { "zh-CN": "外观", en: "Appearance" },
  },
  {
    key: "decorStyle", type: "select", defaultValue: DEFAULTS.decorStyle,
    options: [
      { value: "random", label: { "zh-CN": "随机（每首不同）", en: "Random (per song)" } },
      { value: "blueprint", label: { "zh-CN": "蓝图 Blueprint", en: "Blueprint" } },
      { value: "neon", label: { "zh-CN": "霓虹 Neon", en: "Neon" } },
      { value: "paper", label: { "zh-CN": "手绘 Paper", en: "Paper" } },
      { value: "hud", label: { "zh-CN": "HUD", en: "HUD" } },
    ],
    label: { "zh-CN": "装饰风格", en: "Decor style" },
    description: { "zh-CN": "光标空闲时搭的装饰形态与线感。", en: "Shape language for idle decorations." },
    group: { "zh-CN": "装饰", en: "Decoration" },
  },
  {
    key: "decorDensity", type: "number", min: 0, max: 2, step: 0.1, defaultValue: DEFAULTS.decorDensity,
    label: { "zh-CN": "装饰密度", en: "Decor density" },
    description: { "zh-CN": "0 = 关闭装饰。", en: "0 disables decorations." },
    group: { "zh-CN": "装饰", en: "Decoration" },
  },
  {
    key: "decorLabels", type: "boolean", defaultValue: DEFAULTS.decorLabels,
    label: { "zh-CN": "标注文字", en: "Annotation labels" },
    description: { "zh-CN": "尺寸/坐标/角度等设计标注数字。", en: "Dimension, coordinate and angle labels." },
    group: { "zh-CN": "装饰", en: "Decoration" },
  },
  {
    key: "mouseFollow", type: "boolean", defaultValue: DEFAULTS.mouseFollow,
    label: { "zh-CN": "鼠标吸引光标", en: "Cursors follow pointer" },
    description: { "zh-CN": "空闲光标围着鼠标转并轻轻躲开，关掉就自由漂移。", en: "Idle cursors orbit the pointer and shy away from it." },
    group: { "zh-CN": "集群", en: "Swarm" },
  },
  {
    key: "sound", type: "boolean", defaultValue: DEFAULTS.sound,
    label: { "zh-CN": "合成音效", en: "Synth sound" },
    description: { "zh-CN": "打字机与玻璃钢琴（E 大调五声音阶），随光标声像。默认关。", en: "Typewriter clicks and a glass piano, panned to the cursors. Off by default." },
    group: { "zh-CN": "音效", en: "Sound" },
  },
];

// 歌曲身份 → 确定性 seed（同曲每次重建得到同一套装饰构图）
const songSeed = (key) => {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return (h >>> 0) || 1;
};

const songKeyOf = (song) => {
  if (!song) return "";
  if (song.source && song.id) return `${song.source}:${song.id}`;
  return `${song.title || ""}|${song.artist || ""}`;
};

const mountStage = (folium, container, ctx) => {
  // 读设置时净化：把历史遗留/非法值拉回默认（曾发布过 textColor="" 的版本，
  // 宿主会把它存进 storage，回读后仍是空串 → 颜色解析失败、画面全黑）
  const disposers = [];
  const settingsOf = () => {
    const raw = { ...DEFAULTS, ...(ctx.getSettings() || {}) };
    if (!isHex(raw.textColor)) raw.textColor = DEFAULTS.textColor;
    if (!isHex(raw.accent)) raw.accent = DEFAULTS.accent;
    const n = Number(raw.decorDensity);
    raw.decorDensity = Number.isFinite(n) ? clamp(n, 0, 2) : DEFAULTS.decorDensity;
    const d = Number(raw.density);
    raw.density = Number.isFinite(d) ? clamp(d, 0.4, 1.5) : DEFAULTS.density;
    const sp = Number(raw.speed);
    raw.speed = Number.isFinite(sp) && sp > 0 ? String(sp) : DEFAULTS.speed;
    if (!DECOR_STYLE_OK.has(String(raw.decorStyle))) raw.decorStyle = DEFAULTS.decorStyle;
    return raw;
  };
  let settings = settingsOf();

  const W0 = Math.max(320, container.clientWidth || window.innerWidth);
  const H0 = Math.max(240, container.clientHeight || window.innerHeight);

  const root = document.createElement("div");
  root.style.cssText = "position:absolute;inset:0;overflow:hidden;pointer-events:none;";
  container.appendChild(root);

  const host = document.createElement("div");
  host.style.cssText = "position:absolute;inset:0;display:block;";
  root.appendChild(host);

  const view = new View(host, W0, H0);
  const engine = new Engine(view, { density: Number(settings.density) || 1 });
  engine.speed = Number(settings.speed) || 1;
  engine.mouseFollow = settings.mouseFollow !== false;

  let sfx = null;
  const ensureSfx = () => {
    if (!sfx) {
      sfx = new Sound();
      sfx.init();
      engine.sfx = sfx;
    }
    sfx.setOn(!!settings.sound);
    return sfx;
  };
  if (settings.sound) ensureSfx();

  // ---- 蓝图（整曲单列滚动世界） ----
  let linesNorm = [];
  let blueprint = null; // {items, tasks, guides, docW, docH, lineTop}
  let lastSongKey = songKeyOf(ctx.song);
  let lastThemeSig = "";
  let disposed = false;

  const themeOf = () => {
    const t = ctx.getTheme() || {};
    let fontStack = 'Inter,"PingFang SC","Microsoft YaHei",system-ui,sans-serif';
    let fontWeight = 600;
    try {
      if (folium.theme && folium.theme.resolveFontStack) fontStack = folium.theme.resolveFontStack(t);
      if (folium.theme && folium.theme.resolveFontWeight) fontWeight = Math.max(500, folium.theme.resolveFontWeight(t, 700));
    } catch { /* 宿主无该 API 时用兜底 */ }
    return {
      accent: isHex(settings.accent) && settings.accent !== FOLLOW ? settings.accent : (t.accentColor || t.primaryColor || BLUE),
      fg: isHex(settings.textColor) && settings.textColor !== FOLLOW ? settings.textColor : (t.primaryColor || "#f4f4f5"),
      secondary: t.secondaryColor || "#a1a1aa",
      wordColors: Array.isArray(t.wordColors) ? t.wordColors : null,
      fontStack,
      fontWeight,
      daylight: Boolean(t.isDaylight),
      fontScale: (ctx.getDisplay && ctx.getDisplay().lyricsFontScale) || 1,
    };
  };

  const themeSig = () => {
    const t = ctx.getTheme() || {};
    return `${t.primaryColor || ""}|${t.accentColor || ""}|${t.secondaryColor || ""}|${settings.textColor}|${settings.accent}`;
  };

  const applyThemeVars = () => {
    const { fg, accent, daylight } = themeOf();
    host.style.setProperty("--fg", fg);
    host.style.setProperty("--accent", accent);
    host.style.setProperty("--ph", daylight ? "#D9D9DE" : "#3B3D42");
    view.stage.classList.toggle("daylight", Boolean(daylight));
    // 四边环辉光：用主题强调色（三层同心，浓度递降）
    if (view.edge) {
      const a = /^#[0-9a-fA-F]{6}$/.test(String(themeOf().accent)) ? themeOf().accent : "#0D99FF";
      const rgb = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16).toString(16).padStart(2, "0")).join(",");
      const ch = a.slice(1);
      const r = parseInt(ch.slice(0, 2), 16), g = parseInt(ch.slice(2, 4), 16), bb = parseInt(ch.slice(4, 6), 16);
      view.edge.style.setProperty("--edge-core", `rgba(${r},${g},${bb},${daylight ? 0.28 : 0.5})`);
      view.edge.style.setProperty("--edge-mid", `rgba(${r},${g},${bb},${daylight ? 0.12 : 0.2})`);
      view.edge.style.setProperty("--edge-wide", `rgba(${r},${g},${bb},${daylight ? 0.06 : 0.1})`);
    }
    const v = view.vignette;
    if (v) {
      v.style.background = daylight
        ? "radial-gradient(ellipse 78% 68% at 50% 48%, rgba(255,255,255,0) 45%, rgba(0,0,0,.06) 100%)"
        : "radial-gradient(ellipse 78% 68% at 50% 48%, rgba(0,0,0,0) 45%, rgba(0,0,0,.42) 100%)";
    }
  };

  const unmountBlueprint = () => {
    if (!blueprint) return;
    for (const it of blueprint.items) {
      if (it.node && it.node.parentNode) it.node.remove();
      it.node = null;
    }
    blueprint = null;
  };

  const mountBlueprint = () => {
    unmountBlueprint();
    const { accent, fg, secondary, wordColors, fontStack, fontWeight, fontScale, daylight } = themeOf();
    const items = [];
    const tasks = [];
    const bp = buildBlueprint(linesNorm, view.W, view.H, {
      accent, fg, secondary, wordColors, fontStack, fontWeight, fontScale, daylight,
      seed: songSeed(songKeyOf(ctx.song)),
      decorStyle: settings.decorStyle,
      decorDensity: Number(settings.decorDensity) || 0,
      decorLabels: settings.decorLabels !== false,
      palette: buildPalette({ fg, accent, secondary, wordColors }),
    });
    items.push(...bp.items);
    tasks.push(...bp.tasks);
    blueprint = { items, tasks, guides: bp.guides, docW: bp.docW, docH: bp.docH, lineTop: bp.lineTop };
    view.clearWorld();
    view.setWorldSize(blueprint.docW, blueprint.docH);
    view.mount(items);
    engine.setModel({ items, tasks, guides: bp.guides });
    engine.propagateGates();
    // 装饰再生上下文（光标画完一个就在附近再造一个，别干等）
    lastBpOpts = {
      accent, fg, secondary, wordColors,
      seed: songSeed(songKeyOf(ctx.song)),
      decorStyle: settings.decorStyle,
      decorLabels: settings.decorLabels !== false,
      palette: buildPalette({ fg, accent, secondary, wordColors }),
    };
  };

  let lastBpOpts = null;
  let recycleSlot = 1000;
  // 空闲装饰完成 → 在同一区域再造一个（上限：场景里最多 110 个装饰 item）
  engine.onIdleDecorDone = (task) => {
    if (!lastBpOpts || disposed || !blueprint) return;
    const decorCount = blueprint.items.filter((x) => x.kind === "decor").length;
    if (decorCount > 110) return;
    // 位置：以刚完成的装饰为中心随机散开，落在视口上下各一屏内
    const src = task.spec.it;
    const vh = view.H;
    const yMin = Math.max(40, view.vp.sy - vh * 0.3);
    const yMax = Math.min(blueprint.docH - 60, view.vp.sy + vh * 1.25);
    const pos = {
      x: clamp(src.x + (Math.random() - 0.5) * view.W * 0.42, view.W * 0.03, view.W * 0.97),
      y: clamp(src.y + (Math.random() - 0.5) * vh * 0.8, yMin, yMax),
    };
    const made = makeIdleDecorAt(recycleSlot++, pos, view.W, view.H, lastBpOpts);
    if (!made) return;
    // 避免压在歌词行上
    const bands = blueprint.items.filter((x) => x.kind === "text");
    if (bands.some((b) => pos.y > b.y - 20 && pos.y < b.y + b.h + 20)) return;
    blueprint.items.push(made.item);
    view.mount([made.item]);
    engine.addTask(made.task);
  };

  // 歌词内容签名：宿主可能在挂载后才异步送来歌词（ctx.lines 挂载内不变的说法
  // 并不总成立），onFrame 里比对签名，变了就重建世界。
  let lyricSig = "";
  const sigOf = (ls) => ls.map((l) => `${l.index}:${l.start.toFixed(2)}:${l.end.toFixed(2)}:${l.text.length}`).join("|");

  const rebuild = () => {
    linesNorm = normLines(ctx.lines);
    lyricSig = sigOf(linesNorm);
    mountBlueprint();
    // 滚动对齐当前句
    scrollTarget = targetSyFor(ctx.lyricTime.get());
    cam.cy = scrollTarget + view.H * 0.44;
    cam.cx = view.W / 2;
    cam.z = 0.94;
    camLastLine = ctx.getLineIndex ? ctx.getLineIndex() : -1;
    camPulse = 0;
    camBeat = 0;
    camBeatVel = 0;
    view.applyCamera(0, -scrollTarget, 1);
    engine.frontier = scrollTarget + view.H;
    engine.seekTo(ctx.lyricTime.get(), scrollTarget);
  };

  // ---- 镜头状态（注视点模型）----
  let scrollTarget = 0;
  const cam = { cx: 0, cy: 0, z: 1 };
  let camLastLine = -1;
  let lastCamTs = 0;
  let camBeat = 0;
  let camBeatVel = 0;
  let camPulse = 0;
  const targetSyFor = (time) => {
    if (!blueprint) return 0;
    // 找当前句
    let cur = null;
    for (const l of linesNorm)
      if (time >= l.start && time < l.end) {
        cur = l;
        break;
      }
    if (!cur) {
      // 句间隙：取上一句或下一句中更近者
      for (const l of linesNorm)
        if (l.start >= time) {
          cur = l;
          break;
        }
      if (!cur && linesNorm.length) cur = linesNorm[linesNorm.length - 1];
    }
    if (!cur) return 0;
    const top = blueprint.lineTop.get(cur.index);
    if (!Number.isFinite(top)) return 0;
    return clamp(top - view.H * 0.34, 0, Math.max(0, blueprint.docH - view.H));
  };

  // ---- intro 封面 ----
  const coverOf = () => {
    try {
      if (ctx.coverUrl) return ctx.coverUrl;
      const c = ctx.getTheme && ctx.getTheme();
      return (c && c.coverUrl) || "";
    } catch {
      return "";
    }
  };
  view.makeIntro(coverOf(), (ctx.song && ctx.song.title) || "Folia");
  view.seedDust();
  view.intro.classList.add("on");
  applyThemeVars();

  let introGone = false;
  const dismissIntro = () => {
    if (introGone) return;
    introGone = true;
    view.intro.classList.remove("on");
    view.intro.classList.add("gone");
    if (settings.sound) ensureSfx().intro();
    engine.start();
  };
  const introTimer = setTimeout(dismissIntro, 2200);

  // ---- 时钟驱动 ----
  let lastLine = ctx.getLineIndex ? ctx.getLineIndex() : -1;
  let lastPaused = ctx.isPaused ? ctx.isPaused() : false;
  let lastFrameTime = -1;

  if (!ctx.onFrame) {
    // 宿主没提供 onFrame：退化为 setInterval 驱动（Lite/旧版本兼容）
    console.warn("[swarm-lyrics] ctx.onFrame missing → fallback to setInterval");
    const timer = setInterval(() => { try { frameTick(performance.now()); } catch (e) { console.warn("[swarm-lyrics] tick:", e); } }, 16);
    disposers.push(() => clearInterval(timer));
  }
  ctx.onFrame && ctx.onFrame((ts) => {
    if (disposed) return;
    // 单帧异常不能中断渲染链（cinerama playbook：paint 抛错会断开订阅）
    try { frameTick(ts); } catch (err) { console.warn("[swarm-lyrics] frame:", err); }
  });

  function frameTick(ts) {
    const display = ctx.getDisplay ? ctx.getDisplay() : {};
    const showText = display.showText !== false;
    root.style.visibility = showText ? "visible" : "hidden";
    // 注意：不能在这里 return——隐藏原生字幕时引擎仍要推进（任务/光标/装饰），
    // 只是整体不显示。旧代码直接 return 会让 onFrame 空转、光标静止在视口外。
    if (!showText) {
      engine.step(0.016);
      return;
    }

    const time = ctx.lyricTime.get();
    const paused = ctx.isPaused ? ctx.isPaused() : false;
    if (time !== lastFrameTime) {
      lastFrameTime = time;
      engine.songTime = time;

      // 歌词后来才到（或换歌）→ 重建世界
      const liveLines = ctx.lines;
      if (liveLines && liveLines.length) {
        const liveSig = sigOf(normLines(liveLines));
        if (liveSig && liveSig !== lyricSig) {
          rebuild();
        }
      }

      // 当前行中心（flock 目标，世界坐标）
      const lineIx = ctx.getLineIndex ? ctx.getLineIndex() : -1;
      if (lineIx !== lastLine) {
        lastLine = lineIx;
        if (blueprint) {
          const it = blueprint.items.find((x) => x.kind === "text" && x.lineIndex === lineIx);
          if (it) engine.currentLineCenter = { x: it.tb.x + it.tb.w / 2, y: it.tb.y + it.tb.h / 2 };
          else engine.currentLineCenter = null;
        }
      }

      // 滚动跟随目标（句切换/时间推进都更新）
      scrollTarget = targetSyFor(time);
    }

    // 当前句聚焦：非当前句压暗；进度用于下划线
    if (blueprint) {
      const li = ctx.getLineIndex ? ctx.getLineIndex() : -1;
      const cur = linesNorm.find((l) => l.index === li);
      const prog = cur ? clamp((time - cur.start) / Math.max(0.2, cur.end - cur.start), 0, 1) : 0;
      view.focusLine(engine, li, prog);
    }

    // ---- 运镜（camera）：注视点 + 锚点模型（p' = z*p + t）----
    // 参考 wenflash（λ=4.2 跟随唱字）、starfield（z 追句）、motionpath（漂移/推近）。
    // 关键：用真实 dt（帧率无关）；world transform 用正确的焦点公式。
    const dt = clamp((ts - lastCamTs) / 1000, 0.001, 0.05);
    lastCamTs = ts;
    const damp = (tau) => 1 - Math.exp(-dt / tau);

    const lineIxNow = ctx.getLineIndex ? ctx.getLineIndex() : -1;
    const curLine = linesNorm.find((l) => l.index === lineIxNow) || null;
    const curIt = curLine && blueprint
      ? blueprint.items.find((x) => x.kind === "text" && x.lineIndex === lineIxNow)
      : null;

    // 注视点（世界坐标）：当前行文字中心
    let wantCx = cam.cx;
    let wantCy = scrollTarget + view.H * 0.44;
    let wantZ = 0.94 + camBeat;
    if (curIt) {
      const buildP = curIt.chars.length
        ? curIt.chars.filter((c) => c.build >= 1).length / Math.max(1, curIt.chars.length)
        : 1;
      wantCx = curIt.tb.x + curIt.tb.w / 2;
      // 注视点偏向「当前行 + 下一行之间」：让当前句在视口上半，下方留出下一句，
      // 画面永远不空（wenflash 的链式排版就是这个效果）
      const nextTop = blueprint.lineTop.get(curLine.index + 1);
      const curCy = curIt.tb.y + curIt.tb.h / 2;
      if (nextTop != null && nextTop > curIt.tb.y) {
        // 取当前行中心与下一行中心的中点略偏上
        const nextIt = blueprint.items.find((x) => x.kind === "text" && x.lineIndex === curLine.index + 1);
        const nextCy = nextIt ? nextIt.tb.y + nextIt.tb.h / 2 : nextTop + curIt.tb.h / 2;
        wantCy = (curCy + nextCy) / 2 - view.H * 0.04;
      } else {
        wantCy = curCy;
      }
      // 基准 0.94（视野宽、能看到上下文），当前句构建时推近到 ~1.0，建成回落 0.97
      const breath = Math.sin(time * 0.55) * 0.006 + Math.sin(time * 0.83 + 1.7) * 0.004;
      wantZ = 0.94 + 0.075 * (1 - buildP) + 0.03 * buildP + breath + camBeat;
    }
    // 换句：镜头脉冲（前馈）+ beat 弹簧注入，形成「推了一刀」
    if (lineIxNow !== camLastLine) {
      if (camLastLine >= 0) {
        camPulse = curIt ? view.H * 0.03 : view.H * 0.018;
        camBeatVel += 0.9;
      }
      camLastLine = lineIxNow;
    }
    // beat 弹簧（学 cube：wobV += (-wob*180 - wobV*14)*dt）
    camBeatVel += (-camBeat * 180 - camBeatVel * 14) * dt;
    camBeat += camBeatVel * dt;

    const paused0 = ctx.isPaused ? ctx.isPaused() : false;
    const tauXY = paused0 ? 0.1 : 0.22;
    cam.cx += (wantCx - cam.cx) * damp(tauXY);
    cam.cy += (wantCy - cam.cy) * damp(tauXY);
    cam.z += (wantZ - cam.z) * damp(0.17);
    camPulse *= Math.exp(-dt * 4.6);

    // 世界 transform：锚点 (0.5W, 0.38H)，tx = ax - z*cx
    const camAx = view.W * 0.5;
    const camAy = view.H * 0.44;
    view.applyCamera(camAx - cam.z * cam.cx, camAy - cam.z * cam.cy + camPulse, cam.z);

    engine.step(dt);

    // 景深：按与当前句的纵向距离分配 depth（近 1 / 远 0.35）
    if (blueprint && curLine) {
      const curTop = blueprint.lineTop.get(curLine.index);
      const H = view.H;
      for (const it of blueprint.items) {
        if (it.kind !== "text") continue;
        const d = Math.abs(it.y - (curTop == null ? it.y : curTop));
        const t = clamp((d - H * 0.55) / (H * 0.9), 0, 1);
        const target = 1 - t * 0.65;
        if (it.depth == null) it.depth = target;
        else if (Math.abs(it.depth - target) > 0.004) {
          it.depth += (target - it.depth) * 0.08;
          it.v++;
        }
        // 呼吸辉光：只有当前句有，强度 = 构建中脉动 + 时间正弦
        const isCur = it.lineIndex === curLine.index;
        const bt = isCur ? 0.42 + Math.sin(time * 2.4) * 0.18 + (it.done ? 0.1 : 0.22) : 0;
        if (it.breath == null) it.breath = bt;
        else if (Math.abs(it.breath - bt) > 0.004) {
          it.breath += (bt - it.breath) * 0.16;
          it.v++;
        }
      }
    }

    // 唱过的旧行淡出（世界坐标行，按行结束时间）
    if (blueprint)
      for (const it of blueprint.items) {
        if (it.kind !== "text" || !it.task) continue;
        const l = linesNorm[it.lineIndex];
        const target = it.done ? (l && time > l.end + 6 ? 0.34 : 1) : 1;
        if (it.fade !== target) {
          it.fade += (target - it.fade) * 0.05;
          it.v++;
        }
      }
    view.render(engine, 0.016);

    if (paused !== lastPaused) {
      lastPaused = paused;
      if (sfx) sfx.setOn(!!settings.sound && !paused);
    }
  }

  // 跨句校准 + seek：句切换/暂停翻转时把打字进度按播放时钟落位
  ctx.onLyricTime && ctx.onLyricTime((time) => {
    if (disposed) return;
    const lineIx = ctx.getLineIndex ? ctx.getLineIndex() : -1;
    const paused = ctx.isPaused ? ctx.isPaused() : false;
    if (lineIx !== lastLine || paused !== lastPaused) {
      scrollTarget = targetSyFor(time);
      engine.seekTo(time, scrollTarget);
    }
  });

  // 尺寸：整曲重排（世界单列重算 y）
  ctx.onResize && ctx.onResize((size) => {
    if (disposed) return;
    const w = Math.max(320, (size && size.width) || container.clientWidth || window.innerWidth);
    const h = Math.max(240, (size && size.height) || container.clientHeight || window.innerHeight);
    view.measure(w, h);
    rebuild();
  });

  // 设置/主题/换歌
  ctx.onChange && ctx.onChange(() => {
    if (disposed) return;
    const next = settingsOf();
    const songKey = songKeyOf(ctx.song);
    const themeChanged = themeSig() !== lastThemeSig;
    const songChanged = songKey !== lastSongKey;
    settings = next;

    if (songChanged) {
      lastSongKey = songKey;
      rebuild();
      view.makeIntro(coverOf(), (ctx.song && ctx.song.title) || "Folia");
      introGone = false;
      view.intro.classList.remove("gone");
      view.intro.classList.add("on");
      clearTimeout(introTimer);
      setTimeout(dismissIntro, 1600);
    } else if (themeChanged) {
      lastThemeSig = themeSig();
      applyThemeVars();
      rebuild();
    }
    engine.density = Number(settings.density) || 1;
    engine.speed = Number(settings.speed) || 1;
    engine.mouseFollow = settings.mouseFollow !== false;
    if (!engine.mouseFollow) engine.mouse = null;
    if (settings.sound) ensureSfx();
    else if (sfx) sfx.setOn(false);
  });

  // 静态预览（样式选择器）：直接补完前几行，光标 flock 环绕
  if (ctx.staticMode) {
    const time = Number.isFinite(ctx.staticLineIndex) && ctx.lines[ctx.staticLineIndex]
      ? ctx.lines[ctx.staticLineIndex].startTime
      : ctx.lines?.[0]?.startTime || 0;
    rebuild();
    engine.songTime = time;
    const sy = scrollTarget;
    // 必须走 applyCamera：worldToView() 读的是 _camTx/_camTy，
    // 只写 _sy 会让所有覆盖层坐标归零、画面空白（此前 setScroll 的坑）
    view.applyCamera(0, -sy, 1);
    engine.frontier = sy + view.H;
    engine.seekTo(time + 10, sy);
    // 静态预览：seekTo 只标记字 build，行的 vis/done 要显式补
    if (blueprint) {
      for (const it of blueprint.items) {
        it.vis = true;
        if (it.kind === "text") {
          it.done = true;
          it.fade = 1;
          it.focus = 1;
          it.depth = 1;
          it.reveal = 1;
          it.breath = 0;
        } else if (it.kind === "decor" || it.kind === "line") {
          // 静态预览里装饰要完整显示（否则只剩零星碎片）
          it.placed = it.parts ? it.parts.length : (it.pts || []).length;
          it.grow = 1;
          it.done = true;
          it.fade = it.fade == null ? 0.72 : Math.max(0.55, it.fade);
        }
        it.v++;
      }
    }
    engine.flocking = true;
    engine.currentLineCenter = null;
    for (let i = 0; i < 14; i++) {
      const p = engine.fromViewport(view.W * (0.2 + 0.6 * Math.random()), view.H * (0.25 + 0.5 * Math.random()));
      const c = engine.makeCursor(p.x, p.y);
      c.follow = true;
      engine.cursors.push(c);
    }
    view.render(engine);
    const stop = setInterval(() => engine.follow(0.016, engine.cursors), 16);
    return () => {
      clearInterval(stop);
      root.remove();
    };
  }

  // 鼠标跟随：宿主容器不收事件（pointer-events:none），监听 window 只取坐标
  const onMove = (e) => {
    const r = root.getBoundingClientRect();
    engine.mouse = { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const onLeave = () => {
    engine.mouse = null;
  };
  window.addEventListener("pointermove", onMove, { passive: true });
  document.documentElement.addEventListener("pointerleave", onLeave);
  const unlock = () => {
    if (sfx) sfx.resume();
  };
  window.addEventListener("pointerdown", unlock, { passive: true });

  // 启动
  rebuild();
  engine.seekTo(ctx.lyricTime.get(), scrollTarget);
  // 立刻同步渲染首帧：不依赖 onFrame（宿主窗口被遮挡/最小化时 rAF 会暂停，
  // 到时画面会一直是空的；先画一帧至少保证「点开就有内容」）
  try {
    if (blueprint) {
      for (const it of blueprint.items) {
        if (it.kind === "text" && it.chars) {
          // 首帧至少让已唱过的行完整可见（未唱的留给逐字构建动画）
          const built = it.chars.filter((c) => c.build >= 1).length;
          if (built > 0) it.vis = true;
          it.v++;
        } else if (it.kind === "decor" || it.kind === "line") {
          it.vis = true;
          it.placed = it.parts ? it.parts.length : (it.pts || []).length;
          it.grow = 1;
          it.v++;
        } else it.v++;
      }
    }
    view.render(engine, 0.016);
  } catch (err) {
    console.warn("[swarm-lyrics] first frame:", err);
  }

  return () => {
    disposed = true;
    for (const fn of disposers) { try { fn(); } catch { /* 忽略 */ } }
    clearTimeout(introTimer);
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerdown", unlock);
    document.documentElement.removeEventListener("pointerleave", onLeave);
    if (sfx) sfx.close(0.25);
    unmountBlueprint();
    root.remove();
  };
};

export default function activate(folium) {
  folium.registries.visualizers.register({
    id: "swarm",
    label: { "zh-CN": "光标集群", en: "Swarm Cursors" },
    order: 477,
    hostLayers: { background: true, subtitles: true },
    settings: SETTINGS,
    mount: (container, ctx) => mountStage(folium, container, ctx),
  });
}
