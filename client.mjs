// mods/swarm-lyrics/client.mjs
// 「Swarm 光标集群」歌词动画：改编自 Joel Califa 的 Swarm（swarm-cursors 移植底本）。
// 一群设计工具光标（crosshair 拉框、I-beam 逐字打字、标尺参考线）随播放进度把歌词
// 现场「重建」出来：行按时间窗分幕，光标提前拉框打字，唱过的行沉淀变暗，句间 flock。
//
// 契约（已装模组 lizi-001 / wenflash / visualizer-kinetic 实证）：
// ctx.lines / ctx.lyricTime.get() / ctx.getLineIndex() / ctx.onLyricTime /
// ctx.isPaused() / ctx.getTheme() / ctx.song / ctx.onFrame / ctx.onResize /
// ctx.onChange / ctx.getDisplay() / ctx.staticMode / mount 返回 disposer。

import { View } from "./swarm/view.mjs";
import { Engine } from "./swarm/engine.mjs";
import { Sound } from "./swarm/sound.mjs";
import { buildActBlueprint, buildTitleCard, splitActs, normLines, ACT_WINDOW } from "./swarm/lyricsTasks.mjs";
import { COLORS, BLUE, clamp } from "./swarm/util.mjs";

const DEFAULTS = {
  sound: false,
  density: 1,
  speed: "1",
  textColor: "#f4f4f5",
  accent: "#0D99FF",
};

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
    description: { "zh-CN": "留空跟随主题时也是它；清不掉就填一个接近主题的值。", en: "Used when not following the theme." },
    group: { "zh-CN": "外观", en: "Appearance" },
  },
  {
    key: "accent", type: "color", defaultValue: DEFAULTS.accent,
    label: { "zh-CN": "强调色", en: "Accent" },
    description: { "zh-CN": "标题行与参考线框的颜色。", en: "Headline color and selection boxes." },
    group: { "zh-CN": "外观", en: "Appearance" },
  },
  {
    key: "sound", type: "boolean", defaultValue: DEFAULTS.sound,
    label: { "zh-CN": "合成音效", en: "Synth sound" },
    description: { "zh-CN": "打字机与玻璃钢琴（E 大调五声音阶），随光标声像。默认关。", en: "Typewriter clicks and a glass piano, panned to the cursors. Off by default." },
    group: { "zh-CN": "音效", en: "Sound" },
  },
];

const songKeyOf = (song) => {
  if (!song) return "";
  if (song.source && song.id) return `${song.source}:${song.id}`;
  return `${song.title || ""}|${song.artist || ""}`;
};

const hexToRgba = (hex, a) => {
  const v = /^#[0-9a-f]{6}$/i.test(String(hex)) ? String(hex).slice(1) : "0D99FF";
  const r = parseInt(v.slice(0, 2), 16), g = parseInt(v.slice(2, 4), 16), b = parseInt(v.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${a})`;
};

const mountStage = (container, ctx) => {
  const settingsOf = () => ({ ...DEFAULTS, ...(ctx.getSettings() || {}) });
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

  // ---- 歌词蓝图与幕管理 ----
  let acts = [];
  let linesNorm = [];
  let curActIx = -1;
  let blueprint = null; // 当前幕 {items, tasks, guides, endTime}
  let mountedItems = [];
  let lastSongKey = songKeyOf(ctx.song);
  let lastThemeSig = "";
  let disposed = false;

  const themeOf = () => {
    const t = ctx.getTheme() || {};
    return {
      accent: /^#[0-9a-fA-F]{6}$/.test(String(settings.accent || "")) ? settings.accent : (t.accentColor || BLUE),
      fg: /^#[0-9a-fA-F]{6}$/.test(String(settings.textColor || "")) ? settings.textColor : (t.primaryColor || "#f4f4f5"),
    };
  };

  const themeSig = () => {
    const t = ctx.getTheme() || {};
    return `${t.primaryColor || ""}|${t.accentColor || ""}|${settings.textColor}|${settings.accent}`;
  };

  const applyThemeVars = () => {
    const { fg } = themeOf();
    const rgb = host.style;
    rgb.setProperty("--fg", fg);
    rgb.setProperty("--ph", "#3B3D42");
  };

  const unmountBlueprint = () => {
    for (const it of mountedItems) {
      if (it.node && it.node.parentNode) it.node.remove();
      it.node = null;
    }
    mountedItems = [];
  };

  const mountBlueprint = (bp) => {
    unmountBlueprint();
    blueprint = bp;
    view.mount(bp.items);
    mountedItems = bp.items.slice();
    engine.setModel({ items: bp.items, tasks: bp.tasks, guides: bp.guides });
    engine.waitCount = bp.tasks.length;
    engine.seekTo(ctx.lyricTime.get());
  };

  const rebuildActs = () => {
    linesNorm = normLines(ctx.lines);
    acts = splitActs(linesNorm);
    curActIx = -1;
    unmountBlueprint();
    blueprint = null;
  };

  const ensureAct = (time) => {
    if (!acts.length) return;
    let ix = -1;
    for (let i = 0; i < acts.length; i++) {
      const a = acts[i];
      if (time >= a.lines[0].start - 1.2 && time < a.until + 2.5) {
        ix = i;
        break;
      }
    }
    if (ix < 0) {
      // 幕间隙：找下一幕
      for (let i = 0; i < acts.length; i++)
        if (acts[i].lines[0].start >= time) {
          ix = i;
          break;
        }
      if (ix < 0) ix = acts.length - 1;
    }
    if (ix === curActIx) return;

    const { accent, fg } = themeOf();
    const bp = { items: [], tasks: [], guides: [], endTime: 0 };
    if (ix === 0) {
      const card = buildTitleCard(ctx.song, view.W, view.H, { accent });
      if (card) {
        bp.items.push(card.item);
        bp.tasks.push(card.task);
      }
    }
    const actBp = buildActBlueprint(acts[ix], view.W, view.H, { accent, fg, first: ix === 0 });
    bp.items.push(...actBp.items);
    bp.tasks.push(...actBp.tasks);
    bp.guides.push(...actBp.guides);
    bp.endTime = actBp.endTime;
    bp.start = acts[ix].lines[0].start;
    curActIx = ix;
    mountBlueprint(bp);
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
  view.intro.classList.add("on");
  view.hud.classList.add("on");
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

  ctx.onFrame && ctx.onFrame((ts) => {
    if (disposed) return;
    const display = ctx.getDisplay ? ctx.getDisplay() : {};
    const showText = display.showText !== false;
    root.style.visibility = showText ? "visible" : "hidden";
    if (!showText) return;

    const time = ctx.lyricTime.get();
    const paused = ctx.isPaused ? ctx.isPaused() : false;
    if (time !== lastFrameTime) {
      lastFrameTime = time;
      engine.songTime = time;

      // 当前行中心（flock 目标）
      const lineIx = ctx.getLineIndex ? ctx.getLineIndex() : -1;
      if (lineIx !== lastLine) {
        lastLine = lineIx;
        const l = linesNorm.find((x) => x.index === lineIx) || null;
        if (l && blueprint) {
          const it = blueprint.items.find((x) => x.kind === "text" && x.task && x.task.id === `line-${l.index}`);
          if (it) engine.currentLineCenter = { x: it.tb.x + it.tb.w / 2, y: it.tb.y + it.tb.h / 2 };
        } else engine.currentLineCenter = null;
      }

      ensureAct(time);
      // 唱过的旧行淡出
      if (blueprint)
        for (const it of blueprint.items) {
          if (it.kind !== "text" || !it.task) continue;
          const l = linesNorm[it.task.id.startsWith("line-") ? Number(it.task.id.slice(5)) : -1];
          const target = it.done ? (l && time > l.end + 4 ? 0.32 : 1) : 1;
          if (it.fade !== target) {
            it.fade += (target - it.fade) * 0.06;
            it.v++;
          }
        }
    }
    // 引擎每帧都步进（暂停时光标仍呼吸/漂移；dt 用真实帧差近似）
    engine.step(0.016);
    view.render(engine);

    if (paused !== lastPaused) {
      lastPaused = paused;
      if (sfx) sfx.setOn(!!settings.sound && !paused);
    }

    // HUD 状态（低频）
    if (!hudT || ts - hudT > 300) {
      hudT = ts;
      const done = engine.doneCount;
      const total = engine.tasks.length;
      const workers = engine.cursors.length;
      view.status.innerHTML = `<b>${workers}</b> agents · <b>${done}</b>/${total} lines`;
      view.barFill.style.width = total ? `${Math.round((done / total) * 100)}%` : "0%";
      const busy = engine.cursors.filter((c) => c.task).slice(-5);
      const key = busy.map((c) => c.id).join(",");
      if (key !== view._dots) {
        view._dots = key;
        view.dots.innerHTML = busy.map((c) => `<i style="background:${c.color}" title="${c.name}">${c.name[0]}</i>`).join("");
      }
    }
  });
  let hudT = 0;

  // 跨句校准：句切换/暂停翻转时按播放时钟 seek（行内交给打字机自己走）
  ctx.onLyricTime && ctx.onLyricTime((time) => {
    if (disposed) return;
    const lineIx = ctx.getLineIndex ? ctx.getLineIndex() : -1;
    const paused = ctx.isPaused ? ctx.isPaused() : false;
    if (lineIx !== lastLine || paused !== lastPaused) {
      engine.seekTo(time);
    }
  });

  // 尺寸：重建当前幕
  ctx.onResize && ctx.onResize(() => {
    if (disposed) return;
    const w = Math.max(320, container.clientWidth || window.innerWidth);
    const h = Math.max(240, container.clientHeight || window.innerHeight);
    view.measure(w, h);
    if (curActIx >= 0) {
      const time = ctx.lyricTime.get();
      curActIx = -1;
      ensureAct(time);
    }
  });

  // 设置/主题/换歌
  ctx.onChange && ctx.onChange(() => {
    if (disposed) return;
    const next = settingsOf();
    const songKey = songKeyOf(ctx.song);
    const themeChanged = themeSig() !== lastThemeSig;
    const songChanged = songKey !== lastSongKey;
    const densityChanged = next.density !== settings.density;
    const speedChanged = next.speed !== settings.speed;
    const soundChanged = next.sound !== settings.sound;
    settings = next;

    if (songChanged) {
      lastSongKey = songKey;
      rebuildActs();
      view.makeIntro(coverOf(), (ctx.song && ctx.song.title) || "Folia");
      introGone = false;
      view.intro.classList.remove("gone");
      view.intro.classList.add("on");
      clearTimeout(introTimer);
      setTimeout(dismissIntro, 1600);
    }
    if (themeChanged) {
      lastThemeSig = themeSig();
      applyThemeVars();
      // 重建当前幕换色
      if (curActIx >= 0) {
        const time = ctx.lyricTime.get();
        curActIx = -1;
        ensureAct(time);
      }
    }
    if (densityChanged) engine.density = Number(settings.density) || 1;
    if (speedChanged) engine.speed = Number(settings.speed) || 1;
    if (soundChanged) {
      if (settings.sound) ensureSfx();
      else if (sfx) sfx.setOn(false);
    }
  });

  // 静态预览（样式选择器）：直接补完当前句为止的两行
  if (ctx.staticMode) {
    const time = Number.isFinite(ctx.staticLineIndex) && ctx.lines[ctx.staticLineIndex]
      ? ctx.lines[ctx.staticLineIndex].startTime
      : ctx.lines?.[0]?.startTime || 0;
    rebuildActs();
    ensureAct(time);
    if (blueprint) {
      engine.songTime = time + 8;
      engine.seekTo(engine.songTime);
      for (const it of blueprint.items) {
        it.vis = true;
        it.done = true;
        if (it.kind === "text") it.shown = it.total;
        it.styled = true;
        it.v++;
      }
      engine.flocking = true;
      for (let i = 0; i < 14; i++) {
        const p = engine.fromViewport(view.W * (0.2 + 0.6 * Math.random()), view.H * (0.2 + 0.6 * Math.random()));
        const c = engine.makeCursor(p.x, p.y);
        c.follow = true;
        engine.cursors.push(c);
      }
    }
    view.render(engine);
    const stop = setInterval(() => engine.follow(0.016, engine.cursors), 16);
    return () => {
      clearInterval(stop);
      root.remove();
    };
  }

  // 鼠标跟随：宿主容器不收事件（pointer-events:none），监听 window 但只取坐标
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

  // 启动：先建第一幕（intro 期间 clock 已走）
  rebuildActs();
  ensureAct(ctx.lyricTime.get());

  return () => {
    disposed = true;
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
    mount: (container, ctx) => mountStage(container, ctx),
  });
}
