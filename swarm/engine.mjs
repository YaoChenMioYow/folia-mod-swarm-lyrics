// swarm/engine.mjs — 从 swarm-cursors swarm.js 移植的集群引擎（歌词场景改造版）。
// 保留：光标物理 follow（Boids-ish orbit）、任务调度 available/pick/step、
//       generator 原语 wait/moveTo/click/type/idle/leave、编排 drawText/drawBox/dragGuide。
// 改造：滚动世界（vp.sx/sy 由 client 随播放进度推进），任务解锁 = 行顶进入视口下沿
//       （滚动 frontier，即原版 gate 语义）；文字由 crosshair 拉框后整体「构建」
//       （clip 扫描 + 模糊转清晰）；seekTo(time) 按播放进度校准各行的构建进度。
// 删除：duplicate/editText/restyle（歌词无重复组件场景）、时间 gate。
// 原作：Swarm by Joel Califa；移植底本 swarm-rebuild。

import { MIN_AGENTS, MAX_AGENTS, INTRO_AGENTS, NAMES, COLORS, rand, clamp, easeInOut, easeOut, bump } from "./util.mjs";

export class Engine {
  constructor(view, opts = {}) {
    this.view = view;
    this.vp = view.vp;
    this.density = opts.density || 1;
    this.items = null;
    this.editLines = new Set();
    this.tasks = [];
    this.guides = [];
    this.cursors = [];
    this.started = false;
    this.ready = false;
    this.frontier = 0; // 已见过的最深滚动位置（原版语义）
    this.vel = 0;
    this.tempo = 1;
    this.speed = 1;
    this.time = 0;
    this.songTime = 0; // 由桥每帧写入的歌词时钟（秒）
    this.currentLineCenter = null; // 由桥更新的当前行中心（flock 目标，世界坐标）
    this.rulers = { want: 0, t: 0, lastNeed: -10 };
    this.lastScroll = null;
    this.nextId = 0;
    this.spawnCooldown = 0;
    this.flocking = false;
    this.lastT = null;
    this.tv = { x: 0, y: 0 };
    this.mouse = null;
    this.mouseFollow = true;
    this.retired = 0;
    this.doneCount = 0;
    this.waitCount = 0;
    this.onComplete = null;
    this.onStart = null;
    const vp = this.vp;
    for (let n = 0; n < INTRO_AGENTS; n++) {
      const side = n % 2 === 0;
      const p = this.fromViewport(side ? vp.ox - 40 - rand(0, 200) : vp.ox + vp.vw + 40 + rand(0, 200), vp.oy + rand(0.05, 0.95) * vp.vh);
      const c = this.makeCursor(p.x, p.y, n < MIN_AGENTS);
      c.follow = true;
      this.cursors.push(c);
    }
  }

  // 追加一个任务（装饰循环再生用）
  addTask(task) {
    this.tasks.push(task);
    if (this.items && task.spec && task.spec.it) this.items.push(task.spec.it);
    this.waitCount++;
  }

  setModel(m) {
    this.items = m.items;
    this.tasks = m.tasks;
    this.guides = m.guides;
    this.guideDeps = new Map(m.guides.map((g) => [g, g.deps || []]));
    this.waitCount = m.tasks.length;
    this.ready = true;
  }

  makeCursor(x, y, home = false) {
    const id = this.nextId++;
    const fast = Math.random() < 0.25;
    return {
      id, x, y, home,
      name: NAMES[id % NAMES.length],
      color: COLORS[id % COLORS.length],
      shape: "arrow", press: 0, task: null, gen: null, ov: null,
      idleFor: 0, leaving: false, worked: false, sticky: false,
      vx: 0, vy: 0, angle: 0,
      speed: fast ? rand(1000, 1500) : rand(300, 750),
      force: fast ? rand(3500, 6000) : rand(700, 1800),
      spin: fast ? rand(2.2, 3.4) : rand(0.8, 1.8),
      curl: rand(-1, 1), orbit: rand(70, 170), follow: false,
    };
  }

  get viewTop() {
    return this.vp.sy;
  }
  get viewBot() {
    return this.vp.sy + this.vp.vh;
  }
  fromViewport(x, y) {
    const vp = this.vp;
    return { x: x - vp.ox + vp.sx, y: y - vp.oy + vp.sy };
  }
  taskY(t) {
    return t.layer === "world" ? t.y : this.viewTop + t.y;
  }

  // 光标/item 的屏幕位置（音效声像用）
  scr(c) {
    const vp = this.vp;
    return c.sticky ? { x: c.x, y: c.y } : { x: c.x - vp.sx + vp.ox, y: c.y - vp.sy + vp.oy };
  }

  sfxPlace(kind, it, b) {
    if (!this.sfx) return;
    const vp = this.vp;
    b = b || this.bounds(it);
    let x = b.x + b.w / 2;
    let y = b.y + b.h / 2;
    if (!it || it.layer === "world") {
      x += vp.ox - vp.sx;
      y += vp.oy - vp.sy;
    }
    this.sfx.place(kind, x, y, b.w, b.h, vp.vw, vp.vh, (it && it.fs) || 0);
  }

  start() {
    if (this.started || !this.ready) return;
    this.started = true;
    this.startTime = this.time;
    for (const c of this.cursors) {
      c.follow = false;
      c.gen = null;
      c.angle = ((((c.angle + 180) % 360) + 360) % 360) - 180;
    }
    if (this.sfx) this.sfx.start();
    if (this.onStart) this.onStart();
  }

  bounds(it) {
    if (it.kind === "text") {
      let h = it.tb.h;
      if (it.editing && !it.selAll && it.total) {
        const lines = Math.max(1, Math.round(it.tb.h / it.lh));
        h = Math.min(it.tb.h, Math.max(it.lh, Math.ceil((it.shown / it.total) * lines) * it.lh));
      }
      const s = it.scale;
      const ax = it.align === "center" ? it.tb.w * (1 - s) / 2 : 0;
      return { x: it.tb.x + it.dx + ax, y: it.tb.y + it.dy, w: it.tb.w * s, h: h * s };
    }
    if (it.kind === "line" || it.kind === "decor") {
      return { x: it.x + it.dx, y: it.y + it.dy, w: it.w, h: it.h };
    }
    return {
      x: it.x + it.dx,
      y: it.y + it.dy,
      w: it.draw ? it.draw.w : it.w,
      h: it.draw ? it.draw.h : it.h,
    };
  }

  underline(it, b) {
    return { x: b.x, y: b.y + (it.lh * 0.5 + it.fs * 0.42) * it.scale, w: Math.min(b.w, it.tb.w * it.scale), h: 0 };
  }

  selection(it, extra) {
    const b = this.bounds(it);
    return Object.assign(
      {
        t: "box",
        b,
        handles: true,
        badge: `${Math.round(b.w)} × ${Math.round(b.h)}`,
        rulerLines: true,
        underline: it.kind === "text" ? this.underline(it, b) : undefined,
      },
      extra,
    );
  }

  // 可领任务：等待态 + deps 全 done + 世界任务已进滚动 frontier + 装饰到点
  // 文本行另加节流：距行首 >2.2s 不放行、同刻最多放行 2 行——避免一屏光标待命扎堆
  available() {
    const out = [];
    for (const t of this.tasks) {
      if (t.state !== "wait") continue;
      if (t.layer === "world" && t.gate > this.frontier) continue;
      const nb = t.spec && t.spec.notBefore;
      if (nb != null && this.songTime < nb) continue;
      const sp = t.spec || {};
      // 字任务：提前 0.6s 放行（够飞过去 + 拉框）；行收尾任务随字自然完成
      if (sp.type === "char") {
        if (sp.singAt != null && this.songTime < sp.singAt - 0.6) continue;
      } else if (sp.type === "lineend") {
        // 依赖未完成时不放行（由 deps 判断）
      } else if (sp.idle) {
        // 空闲装饰：只在「还有字等着、且没有富余光标」时才让位——
        // 有富余光标的就去搭东西，别干等（用户要求）
        const waitChars = this.tasks.filter(
          (q) => q.state === "wait" && q.spec && q.spec.type === "char" && q.gate <= this.frontier && (q.spec.singAt == null || this.songTime >= q.spec.singAt - 0.6),
        ).length;
        const freeCursors = this.cursors.filter((c) => !c.task && !c.leaving && !c.follow).length;
        // 富余光标（比待建字多）就去搭装饰；不够分时才让位给字
        if (waitChars > 0 && freeCursors < waitChars + 1) continue;
        // 并发上限：随光标数放大（最多一半光标同时在搭）
        const idleCap = Math.max(6, Math.round(this.cursors.filter((c) => !c.leaving).length * 0.5));
        if (this.cursors.filter((c) => c.task && c.task.spec && c.task.spec.idle).length >= idleCap) continue;
        // 视口上下各放宽一屏：提前把外围搭好，滚过去就是现成的
        const pad = this.vp.vh * 0.9;
        if (t.y < this.viewTop - pad || t.y > this.viewBot + pad) continue;
      }
      let ok = true;
      for (const d of t.deps)
        if (d.state !== "done") {
          ok = false;
          break;
        }
      if (ok) out.push(t);
    }
    return out;
  }

  pick(c, list) {
    let best = null;
    let bestS = Infinity;
    const top = this.viewTop - 40;
    const bot = this.viewBot;
    const cy = c.sticky ? c.y + this.viewTop : c.y;
    for (const t of list) {
      const y = this.taskY(t);
      const u = y >= top && y <= bot ? 0 : y < top ? 1 : 2;
      // 优先级：字任务 > 行收尾/参考线 > 装饰；idle 装饰永远排在最后
      const sp = t.spec || {};
      const prio = sp.type === "char" ? 0 : sp.type === "lineend" ? 1 : sp.idle ? 3 : 2;
      const s = prio * 1e9 + u * 1e6 + (u === 1 ? top - y : y) * 0.6 + Math.abs(y - cy) * 0.4;
      if (s < bestS) {
        bestS = s;
        best = t;
      }
    }
    return best;
  }

  // work that's unlocked but unfinished
  backlog() {
    let n = 0;
    for (const t of this.tasks) if (t.state !== "done" && (t.layer !== "world" || t.gate <= this.frontier)) n++;
    return n;
  }

  // 传播任务依赖链的最深 y 到 gate
  propagateGates() {
    for (const t of this.tasks) {
      if (t.layer !== "world") continue;
      let deepest = t.y;
      for (const d of t.deps)
        if (d.layer === "world" && d.y > deepest) deepest = d.y;
      t.gate = deepest;
    }
  }

  // seek 校准：按播放时间 + 视口位置直接落位（字级）
  seekTo(time, targetSy) {
    if (!this.ready) return;
    this.songTime = time;
    const bot = Number.isFinite(targetSy) ? targetSy + this.vp.vh : this.viewBot;
    const releaseCursor = (t) => {
      const held = this.cursors.filter((c) => c.task === t);
      if (held.length) {
        for (const c of held) {
          c.task = null;
          c.gen = null;
          c.ov = null;
          c.shape = "arrow";
        }
        // 任务被强行释放：复位等待，避免滞留 active 阻塞并发上限
        if (t.state === "active") {
          t.state = "wait";
          this.waitCount++;
        }
      }
    };
    for (const t of this.tasks) {
      const sp = t.spec || {};
      if (sp.type !== "char" && sp.type !== "rect" && sp.type !== "lineend") continue;
      const it = sp.it;
      const below = it.y > bot;
      if (sp.type === "char") {
        const ch = sp.ch;
        const span = Math.max(0.06, ch.end - ch.start);
        const progress = clamp((time - ch.start) / span, 0, 1);
        if (below) {
          // 未到达：重置
          if (t.state === "done") this.doneCount--;
          releaseCursor(t);
          t.state = "wait";
          ch.build = 0;
          it.v++;
        } else if (progress >= 1) {
          ch.build = 1;
          it.vis = true;
          it.v++;
          if (t.state !== "done") {
            releaseCursor(t);
            t.state = "done";
            t.doneAt = this.time;
            this.doneCount++;
          }
        } else if (progress > 0) {
          // 构建中：留一点进度让光标补完
          ch.build = Math.min(0.9, progress);
          it.vis = true;
          it.v++;
          if (t.state === "wait") {
            const idle = this.cursors.find((c) => !c.task && !c.leaving && !c.follow && !c.gen);
            if (idle) {
              t.state = "active";
              this.waitCount--;
              idle.task = t;
              idle.worked = true;
              idle.idleFor = 0;
              idle.gen = this.run(idle, t);
            }
          }
        } else {
          // 还没轮到：重置为未建
          if (t.state === "done") this.doneCount--;
          ch.build = 0;
          it.v++;
          t.state = "wait";
        }
      } else if (sp.type === "lineend") {
        const allBuilt = (it.chars || []).every((c) => c.build >= 1);
        if (below) {
          if (t.state === "done") this.doneCount--;
          releaseCursor(t);
          t.state = "wait";
          it.done = false;
          it.v++;
        } else if (allBuilt) {
          it.vis = true;
          it.done = true;
          it.v++;
          if (t.state !== "done") {
            releaseCursor(t);
            t.state = "done";
            t.doneAt = this.time;
            this.doneCount++;
          }
        }
      } else if (sp.type === "rect") {
        const done = !below;
        it.vis = done;
        it.styled = done;
        it.done = done;
        it.v++;
        if (done && t.state !== "done") {
          releaseCursor(t);
          t.state = "done";
          t.doneAt = this.time;
          this.doneCount++;
        } else if (!done && t.state === "done") {
          this.doneCount--;
          t.state = "wait";
        }
      }
    }
  }

  step(dt) {
    dt = Math.min(dt, 0.05);
    this.time += dt;
    const vp = (this.vp = this.view.vp);
    const sv = Math.abs(vp.sy - (this.lastScroll == null ? vp.sy : this.lastScroll)) / Math.max(dt, 0.001);
    this.lastScroll = vp.sy;
    this.vel = Math.max(this.vel * Math.exp(-dt * 1.2), this.vel * 0.7 + sv * 0.3);
    if (this.started) this.frontier = Math.max(this.frontier, this.viewBot);
    const avail = this.started ? this.available() : [];
    this.tempo = clamp(2.1 + this.vel / 900 + (avail.length / Math.max(1, this.cursors.length)) * 0.5, 2.1, 4.5) * this.speed;

    if (this.rulers.want > 0) this.rulers.lastNeed = this.time;
    const rt = this.time - this.rulers.lastNeed < 0.7 ? 1 : 0;
    this.rulers.t += (rt - this.rulers.t) * Math.min(1, dt * 10);
    if (Math.abs(rt - this.rulers.t) < 0.002) this.rulers.t = rt;

    for (const g of this.guides) {
      if (!g.vis) continue;
      if (g.flash > 0) g.flash = Math.max(0, g.flash - dt * 1.5);
      const deps = this.guideDeps.get(g) || [];
      if (g.shownAt == null) g.shownAt = this.time;
      if (!g.dragging && g.op > 0 && this.time - g.shownAt > 7 && !deps.some((t) => t.state === "active")) g.op = Math.max(0, g.op - dt * 1.2);
      else if (!g.dragging && deps.every((t) => t.state === "done")) {
        const last = Math.max(0, ...deps.map((t) => t.doneAt));
        if (this.time - last > 1.2 && g.op > 0) g.op = Math.max(0, g.op - dt * 1.2);
      }
    }

    // 全部已解锁任务完成：全体转入 flock（跟随当前句中心）
    const allSettled = this.tasks.every(
      (t) => t.state === "done" || (t.layer === "world" && t.gate > this.frontier) || (t.spec && t.spec.notBefore != null && this.songTime < t.spec.notBefore),
    );
    if (!this.flocking && this.started && this.waitCount === 0 && allSettled) {
      for (const c of this.cursors)
        if (!c.task && !c.follow) {
          c.follow = true;
          c.gen = null;
          c.leaving = false;
          c.ov = null;
          c.shape = "arrow";
        }
      if (this.cursors.every((c) => c.follow)) {
        this.flocking = true;
        this.endTime = this.time;
        if (this.onComplete) this.onComplete();
      }
    }
    if (this.flocking) {
      this.flock(dt);
      return;
    }
    if (!this.started) {
      const center = this.introCenter();
      if (this.follow(dt, this.cursors, center, 0.7) && this.ready) this.start();
      return;
    }
    if (this.cursors.some((c) => c.follow))
      this.follow(
        dt,
        this.cursors.filter((c) => c.follow),
      );

    // 鼠标交互：空闲（无任务、非离场）光标实时被鼠标吸引/回避——
    // 不占用它们的 idle 生成器，只做一次轻量速度修正，避免与 moveTo 抢坐标
    if (this.mouse && this.started && this.mouseFollow !== false) {
      const m = this.fromViewport(this.mouse.x, this.mouse.y);
      const R0 = 54;
      let idleCursors = 0;
      for (const c of this.cursors) {
        if (c.task || c.leaving || c.follow) continue;
        idleCursors++;
        const vx = c.x - m.x;
        const vy = c.y - m.y;
        const d = Math.hypot(vx, vy) || 0.01;
        if (d < R0) {
          // 太近：推开（与 flock 的鼠标回避同款）
          const nx = vx / d;
          const ny = vy / d;
          c.x = m.x + nx * R0;
          c.y = m.y + ny * R0;
          c.vx = nx * 320;
          c.vy = ny * 320;
          c.shape = "arrow";
        } else if (d < R0 * 5) {
          // 附近：轻微朝向鼠标漂（引力随距离衰减），保持环绕感
          const pull = (1 - d / (R0 * 5)) * 42;
          c.x += (vx / d) * -pull * dt;
          c.y += (vy / d) * -pull * dt;
        }
      }
      this._mouseNear = idleCursors;
    } else {
      this._mouseNear = 0;
    }

    this.spawnCooldown -= dt;
    // 积压感知：可见区内待建字越多（唱得越快），叫来的鼠标越多
    let visiblePending = 0;
    for (const t of this.tasks) {
      if (t.state !== "done" && t.layer === "world" && t.gate <= this.frontier && t.y >= this.viewTop - 120 && t.y <= this.viewBot + 120) visiblePending++;
    }
    // 装饰也算工作量：视口内待搭的装饰让光标数上浮（用户要「别一直等着」）
    const pendingLo = this.viewTop - this.vp.vh * 0.9;
    const pendingHi = this.viewBot + this.vp.vh * 0.9;
    let idlePending = 0;
    for (const t of this.tasks) {
      if (t.state === "wait" && t.spec && t.spec.idle && t.y >= pendingLo && t.y <= pendingHi) idlePending++;
    }
    const want = clamp(
      Math.round((MIN_AGENTS + Math.floor(visiblePending * 0.55) + Math.floor(idlePending * 0.18) + Math.floor(this.vel / 40)) * this.density),
      4,
      MAX_AGENTS,
    );
    const active = this.cursors.filter((c) => !c.leaving).length;
    const busy = this.cursors.filter((c) => c.task).length;
    if (active < want && avail.length > active - busy && this.spawnCooldown <= 0) {
      const left = Math.random() < 0.5;
      const p = this.fromViewport(left ? vp.ox - 40 : vp.ox + vp.vw + 40, vp.oy + rand(0.2, 0.8) * vp.vh);
      this.cursors.push(this.makeCursor(p.x, p.y));
      this.spawnCooldown = 0.035;
    }

    for (const c of this.cursors) {
      if (c.task || c.leaving || c.follow) continue;
      const t = this.pick(c, avail);
      if (!t) continue;
      avail.splice(avail.indexOf(t), 1);
      t.state = "active";
      this.waitCount--;
      c.task = t;
      c.worked = true;
      c.idleFor = 0;
      if (t.layer !== "world") {
        c.sticky = true;
        c.x += vp.ox - vp.sx;
        c.y += vp.oy - vp.sy;
      }
      c.gen = this.run(c, t);
    }

    // 安全网：active 任务若已无任何光标持有（被释放/离场带走），复位为 wait
    for (const t of this.tasks) {
      if (t.state !== "active") continue;
      if (!this.cursors.some((c) => c.task === t)) {
        t.state = "wait";
        this.waitCount++;
      }
    }

    for (const c of [...this.cursors]) {
      if (c.follow) continue;
      c.press = Math.max(0, c.press - dt * 6);
      if (c.angle !== 0) c.angle = Math.abs(c.angle) < 0.5 ? 0 : c.angle * (1 - Math.min(1, dt * 10));
      if (!c.task) {
        c.idleFor += dt;
        if (!c.leaving && c.idleFor > 2.5 && this.cursors.filter((m) => !m.leaving).length > MIN_AGENTS && !c.home) {
          c.leaving = true;
          c.gen = this.leave(c);
        }
        if (!c.gen) c.gen = this.idle(c);
      }
      if (c.gen.next(dt).done) {
        if (c.task) {
          const finished = c.task;
          finished.state = "done";
          finished.doneAt = this.time;
          this.doneCount++;
          // 空闲装饰完成 → 再生一个（装饰池无限，光标永远有活干）
          if (finished.spec && finished.spec.idle && this.onIdleDecorDone) {
            try { this.onIdleDecorDone(finished); } catch (e) { /* 钩子失败不影响主循环 */ }
          }
          c.task = null;
          c.ov = null;
          if (c.sticky) {
            c.sticky = false;
            c.x -= vp.ox - vp.sx;
            c.y -= vp.oy - vp.sy;
          }
          c.shape = "arrow";
        }
        c.gen = null;
        if (c.leaving) {
          if (c.worked) this.retired++;
          this.cursors.splice(this.cursors.indexOf(c), 1);
        }
      }
    }
  }

  // intro 阶段光标绕行中心：标题卡（由桥设置），默认视口中心
  introCenter() {
    return this.fromViewport(this.vp.ox + this.vp.vw / 2, this.vp.oy + this.vp.vh / 2);
  }

  flockTarget() {
    if (this.mouse) return this.fromViewport(this.mouse.x, this.mouse.y);
    if (this.currentLineCenter) return this.currentLineCenter;
    const t = this.time;
    const vp = this.vp;
    return this.fromViewport(vp.ox + vp.vw * (0.5 + 0.28 * Math.sin(t * 0.37)), vp.oy + vp.vh * (0.5 + 0.25 * Math.sin(t * 0.53 + 1)));
  }

  flock(dt) {
    this.spawnCooldown -= dt;
    if (this.cursors.length < FLOCK_TARGET(this.density) && this.spawnCooldown <= 0) {
      const vp = this.vp;
      const left = Math.random() < 0.5;
      const p = this.fromViewport(left ? vp.ox - 30 : vp.ox + vp.vw + 30, vp.oy + rand(0.1, 0.9) * vp.vh);
      const c = this.makeCursor(p.x, p.y);
      c.follow = true;
      this.cursors.push(c);
      this.spawnCooldown = 0.04;
    }
    this.follow(dt, this.cursors);
  }

  // Boids-ish orbit around a target, ported from the original.
  follow(dt, list, target, scale = 1) {
    const m = this.mouse ? this.fromViewport(this.mouse.x, this.mouse.y) : null;
    const o = target || this.flockTarget();
    const time = this.time;
    if (m && this.lastT && dt > 0) {
      const k = Math.min(1, dt * 18);
      this.tv.x += ((m.x - this.lastT.x) / dt - this.tv.x) * k;
      this.tv.y += ((m.y - this.lastT.y) / dt - this.tv.y) * k;
    }
    this.lastT = m;
    const R = 135 * scale * (1 + 0.18 * Math.sin(time * 0.55));
    const swirl = Math.tanh(Math.cos(time * 0.11) * 3);
    const want = [];
    for (const c of list) {
      const vx = c.x - o.x;
      const vy = c.y - o.y;
      const d = Math.hypot(vx, vy) || 0.01;
      const nx = vx / d;
      const ny = vy / d;
      const ang = Math.atan2(vy, vx);
      const off = (c.orbit - 120) * 0.55 * scale;
      const rr = R * (1 + 0.3 * Math.sin(3 * ang + time * 0.7)) + off;
      const tang = 300 * (0.7 + c.spin * 0.2) * swirl;
      const rad = clamp((rr - d) * 4, -2600, 1400);
      const far = Math.min(1, Math.max(0, (d - rr) / 600));
      want.push([-ny * tang + nx * rad - ny * c.curl * 400 * far, nx * tang + ny * rad + nx * c.curl * 400 * far]);
    }
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      let ax = 0;
      let ay = 0;
      let wsum = 0;
      for (let j = 0; j < list.length; j++) {
        if (j === i) continue;
        const q = list[j];
        const d = Math.hypot(q.x - c.x, q.y - c.y);
        if (d > 90) continue;
        const w = 1 - d / 90;
        ax += q.vx * w;
        ay += q.vy * w;
        wsum += w;
      }
      let [fx, fy] = want[i];
      if (wsum > 0) {
        fx = fx * 0.7 + (ax / wsum) * 0.3;
        fy = fy * 0.7 + (ay / wsum) * 0.3;
      }
      const dist = Math.max(0, Math.hypot(c.x - o.x, c.y - o.y) - 180 * scale);
      const maxV = c.speed * (1.3 + Math.min(3.2, dist / 90));
      const L = Math.hypot(fx, fy);
      if (L > maxV) {
        fx *= maxV / L;
        fy *= maxV / L;
      }
      let gx = (fx - c.vx) * 6;
      let gy = (fy - c.vy) * 6;
      const maxF = c.force * (1.4 + Math.min(5, dist / 50));
      const G = Math.hypot(gx, gy);
      if (G > maxF) {
        gx *= maxF / G;
        gy *= maxF / G;
      }
      c.vx += gx * dt;
      c.vy += gy * dt;
      c.x += c.vx * dt;
      c.y += c.vy * dt;
    }
    const R0 = 48;
    let touched = false;
    if (m)
      for (const c of list) {
        const vx = c.x - m.x;
        const vy = c.y - m.y;
        const d = Math.hypot(vx, vy) || 0.01;
        if (d >= R0) continue;
        touched = true;
        const nx = vx / d;
        const ny = vy / d;
        c.x = m.x + nx * R0;
        c.y = m.y + ny * R0;
        const rel = (c.vx - this.tv.x) * nx + (c.vy - this.tv.y) * ny;
        if (rel < 0) {
          c.vx -= nx * rel * 1.6;
          c.vy -= ny * rel * 1.6;
        }
        c.vx += nx * 260;
        c.vy += ny * 260;
      }
    for (const c of list) {
      if (Math.hypot(c.vx, c.vy) < 30) continue;
      const d = ((((Math.atan2(c.vy, c.vx) * 180) / Math.PI + 128 - c.angle + 540) % 360) + 360) % 360 - 180;
      c.angle += d * Math.min(1, dt * 8);
      c.press = Math.max(0, c.press - dt * 6);
    }
    return touched;
  }

  // ------------------------------------------------------------ primitives

  *wait(t) {
    let n = 0;
    while (n < t) n += (yield) * this.tempo;
  }

  *moveTo(c, target, o = {}) {
    const get = typeof target === "function" ? target : () => target;
    const x0 = c.x;
    const y0 = c.y;
    const p0 = get();
    const dist = Math.hypot(p0.x - x0, p0.y - y0);
    if (dist < 0.5) {
      c.x = p0.x;
      c.y = p0.y;
      if (o.onStep) o.onStep();
      return;
    }
    const dur = clamp(0.12 + Math.sqrt(dist) * 0.021, 0.14, 0.9) / (o.speed || 1);
    const bend = (o.bend != null ? o.bend : (Math.random() < 0.5 ? -1 : 1) * rand(0.04, 0.14)) * Math.min(dist, 600);
    let t = 0;
    while (t < dur) {
      t += (yield) * this.tempo;
      const k = Math.min(1, t / dur);
      const e = o.drag || k < 0.15 ? easeInOut(k) : easeOut(k);
      const p = get();
      const dx = p.x - x0;
      const dy = p.y - y0;
      const L = Math.hypot(dx, dy) || 1;
      const off = Math.sin(Math.PI * e) * bend;
      c.x = x0 + dx * e + (-dy / L) * off;
      c.y = y0 + dy * e + (dx / L) * off;
      if (o.onStep) o.onStep();
    }
    const p = get();
    c.x = p.x;
    c.y = p.y;
    if (o.onStep) o.onStep();
  }

  *click(c) {
    c.press = 1;
    if (this.sfx) this.sfx.press(this.scr(c).x, this.vp.vw);
    yield* this.wait(0.07);
  }

  shownAtTime(ct, time) {
    let lo = 0;
    let hi = ct.length;
    let n = 0;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ct[mid].start <= time) {
        n = mid + 1;
        lo = mid + 1;
      } else hi = mid;
    }
    return n;
  }

  *idle(c) {
    for (;;) {
      // 鼠标在场：空闲光标围着鼠标转（原版 Swarm 的招牌交互），保持回避半径不被压住
      if (this.mouse && this.mouseFollow !== false) {
        const m = this.fromViewport(this.mouse.x, this.mouse.y);
        const R = 70 + c.orbit * 0.75;
        const a = c.orbit + this.time * (0.35 + c.spin * 0.12);
        const p = { x: m.x + Math.cos(a) * R, y: m.y + Math.sin(a) * R * 0.72 };
        yield* this.moveTo(c, p, { speed: 0.55, bend: 0 });
        let w = rand(0.08, 0.22);
        while (w > 0) w -= yield;
        continue;
      }
      const vp = this.vp;
      const top = this.viewTop;
      const bot = this.viewBot;
      const p = { x: rand(vp.sx + vp.vw * 0.17, vp.sx + vp.vw * 0.83), y: rand(top + (bot - top) * 0.2, top + (bot - top) * 0.8) };
      yield* this.moveTo(c, p, { speed: 0.35 });
      let w = rand(0.4, 1.4);
      while (w > 0) {
        w -= yield;
        if (c.y < this.viewTop || c.y > this.viewBot) break;
      }
    }
  }

  *leave(c) {
    const right = c.x > this.vp.sx + this.vp.vw / 2;
    yield* this.moveTo(
      c,
      () => {
        const vp = this.vp;
        return this.fromViewport(right ? vp.ox + vp.vw + 60 : vp.ox - 60, c.y - this.viewTop + vp.oy);
      },
      { speed: 0.8 },
    );
  }

  run(c, t) {
    const s = t.spec;
    switch (s.type) {
      case "rect":
        return this.drawBox(c, s.it, false);
      case "text":
        return this.drawText(c, s.it, s.snap || null, !!s.grow);
      case "char":
        return this.drawChar(c, t);
      case "lineend":
        return this.lineEnd(c, t);
      case "guide":
        return this.dragGuide(c, s.g);
      case "line":
        return this.drawLine(c, s.it);
      case "decor":
        return this.drawDecor(c, s.it);
    }
    return this.wait(0.1);
  }

  // 给单个字打框并构建：crosshair 在字的矩形上拉一个小框 → 字 clip 扫过显现
  *drawChar(c, t) {
    const it = t.spec.it;
    const ch = t.spec.ch;
    const singAt = t.spec.singAt;
    // 到点前先去字位待命（arrow，不显示准星）
    const rectNow = () => this.view.charRect(it, ch) || { x: it.tb.x, y: it.tb.y, w: it.fs * 0.6, h: it.lh };
    let r = rectNow();
    c.shape = "arrow";
    yield* this.moveTo(c, { x: r.x + r.w / 2, y: r.y + r.h / 2 }, { speed: 1.6 });
    if (singAt != null) {
      while (this.songTime < singAt - 0.28) {
        yield 0.016;
        if (c.y < this.viewTop - 80 || c.y > this.viewBot + 80) return;
      }
    }
    // 字可能因排版/滚动变化，拉框前重测
    r = rectNow();
    if (!r.w || !r.h) {
      // 不可测（尚未布局）：直接置完成，避免卡死
      ch.build = 1;
      it.v++;
      return;
    }
    // 打框：从字的某个角随机起笔，四种对角 + 三种路径形态，避免千篇一律
    c.shape = "cross";
    const pad = Math.min(4, r.w * 0.06);
    const b = { x: r.x - pad, y: r.y - pad, w: r.w + pad * 2, h: r.h + pad * 2 };
    // 起角：0=左上 1=右上 2=左下 3=右下
    const from = Math.floor(rand(0, 4));
    const sx0 = from === 1 || from === 3 ? b.x + b.w : b.x;
    const sy0 = from === 2 || from === 3 ? b.y + b.h : b.y;
    const ex = from === 1 || from === 3 ? b.x : b.x + b.w;
    const ey = from === 2 || from === 3 ? b.y : b.y + b.h;
    const style = Math.floor(rand(0, 3)); // 0=对角直拉 1=先横后纵 2=先纵后横
    yield* this.click(c);
    const ghost = { x: sx0, y: sy0, w: 0, h: 0 };
    const growTo = () => {
      ghost.x = Math.min(sx0, c.x);
      ghost.y = Math.min(sy0, c.y);
      ghost.w = Math.abs(c.x - sx0);
      ghost.h = Math.abs(c.y - sy0);
    };
    c.ov = () => [{ t: "box", b: ghost, color: from % 2 ? "blue" : "red", handles: false }];
    if (style === 0) {
      // 对角直接拖
      yield* this.moveTo(c, { x: ex, y: ey }, { speed: rand(2.0, 3.0), drag: true, bend: 0, onStep: growTo });
    } else if (style === 1) {
      // 先拉横边，再拉竖边
      yield* this.moveTo(c, { x: ex, y: sy0 }, { speed: rand(2.2, 3.2), drag: true, bend: 0, onStep: growTo });
      yield* this.moveTo(c, { x: ex, y: ey }, { speed: rand(1.8, 2.6), drag: true, bend: 0, onStep: growTo });
    } else {
      // 先拉竖边，再拉横边
      yield* this.moveTo(c, { x: sx0, y: ey }, { speed: rand(2.2, 3.2), drag: true, bend: 0, onStep: growTo });
      yield* this.moveTo(c, { x: ex, y: ey }, { speed: rand(1.8, 2.6), drag: true, bend: 0, onStep: growTo });
    }
    ghost.x = b.x;
    ghost.y = b.y;
    ghost.w = b.w;
    ghost.h = b.h;
    c.ov = null;
    c.press = 0;
    c.shape = "arrow";
    // 构建：字 clip 自下而上扫过 + 模糊转清晰
    it.vis = true;
    const dur = 0.22;
    let k = Math.max(0, ch.build || 0);
    while (k < 1) {
      k = Math.min(1, k + (yield) / dur);
      ch.build = k;
      it.v++;
    }
    ch.build = 1;
    it.v++;
    // 建字火花：在字中心溅几粒同色小点（世界→屏幕）
    if (this.view.spawnSpark && ch.color) {
      const scr = this.scr(c);
      this.view.spawnSpark(scr.x, scr.y - 4, ch.color);
    }
    if (this.sfx && ch.ch) this.sfx.key(this.scr(c).x, this.vp.vw, c.id, 1, /\s/.test(ch.ch) ? 1 : 0);
    yield* this.wait(0.04);
  }

  // 行收尾（依赖全部字完成）：整行辉光脉冲 + 选择框高亮，标题行 step-up 放大
  *lineEnd(c, t) {
    const it = t.spec.it;
    it.vis = true;
    it.done = true;
    it.v++;
    // 行级色晕：以行主色打一层柔光，脉冲一亮一落（华丽感）
    const b = this.bounds(it);
    c.shape = "arrow";
    c.ov = () => [{ t: "box", b, color: "blue", handles: false }];
    const tint = it.rowTint || it.palette && it.palette[0] || "#0D99FF";
    it.halo = 0;
    it.haloColor = tint;
    let hk = 0;
    while (hk < 1) {
      hk = Math.min(1, hk + (yield) / 0.42);
      it.halo = Math.sin(Math.PI * hk) * 0.5; // 0→峰→0
      it.v++;
    }
    it.halo = 0;
    it.v++;
    c.ov = null;
    if (t.spec.grow) {
      const steps = [24, 32, 40, 48, 56, 64, 72, 88, 104].filter((s) => s < it.fs && s > 18);
      let gi = 0;
      for (const s of [...steps, it.fs]) {
        yield* this.wait(0.05);
        it.scale = s / it.fs;
        it.v++;
        if (this.sfx) this.sfx.grow(gi++, this.scr(c).x, this.vp.vw);
      }
      it.scale = 1;
      it.v++;
    }
    this.sfxPlace("text", it);
  }

  // pen 工具画装饰线（句间花纹）：锚点逐个 click，橡皮筋跟随
  *drawLine(c, it) {
    c.shape = "pen-add";
    yield* this.moveTo(c, it.pts[0]);
    yield* this.click(c);
    it.vis = true;
    it.edit = true;
    it.placed = 1;
    it.owner = c;
    bump(it);
    this.editLines.add(it);
    c.shape = "pen";
    for (let i = 1; i < it.pts.length; i++) {
      yield* this.moveTo(c, it.pts[i], { bend: rand(-0.03, 0.03) });
      yield* this.click(c);
      it.placed = i + 1;
      bump(it);
      yield* this.wait(rand(0.04, 0.12));
    }
    it.owner = null;
    bump(it);
    yield* this.moveTo(c, { x: c.x + rand(14, 30), y: c.y + rand(10, 24) }, { speed: 1.4 });
    yield* this.wait(0.3);
    it.edit = false;
    this.editLines.delete(it);
    it.done = true;
    bump(it);
    this.sfxPlace("line", it);
  }

  // 装饰多图元构建（v2.0）：pen 光标依次飞过每个图元的关键锚点，
  // 每飞一段就把 placed 推进一格，最后一段用 grow 做 dashoffset 生长。
  *drawDecor(c, it) {
    const parts = it.parts || [];
    if (!parts.length) return;
    // 每个 part 取一个代表锚点（屏幕坐标由 item 偏移折算）
    const anchors = parts.map((p) => this.anchorOf(it, p)).filter(Boolean);
    if (!anchors.length) return;
    c.shape = "pen-add";
    yield* this.moveTo(c, anchors[0], { speed: 1.8 });
    yield* this.click(c);
    it.vis = true;
    it.placed = 1;
    bump(it);
    c.shape = "pen";
    for (let i = 1; i < anchors.length; i++) {
      yield* this.moveTo(c, anchors[i], { bend: rand(-0.02, 0.02), speed: 2.1 });
      it.placed = i + 1;
      bump(it);
      if (Math.random() < 0.5) yield* this.click(c);
      yield* this.wait(rand(0.03, 0.08));
    }
    // 最后一段生长（dashoffset 0→1）
    c.shape = "arrow";
    it.grow = 0;
    let k = 0;
    const dur = 0.32;
    while (k < 1) {
      k = Math.min(1, k + (yield) / dur);
      it.grow = easeOut(k);
      bump(it);
    }
    it.grow = 1;
    it.done = true;
    bump(it);
    yield* this.moveTo(c, { x: c.x + rand(14, 28), y: c.y + rand(8, 20) }, { speed: 1.6 });
    if (this.sfx) this.sfx.place("guide", this.scr(c).x, this.scr(c).y, 1, 1, this.vp.vw, this.vp.vh, 0);
  }

  // 图元的代表锚点（世界坐标）
  anchorOf(it, p) {
    const ox = it.x + it.dx;
    const oy = it.y + it.dy;
    if (p.kind === "path" && p.pts && p.pts.length) {
      const mid = p.pts[Math.floor(p.pts.length / 2)];
      return { x: ox + mid.x, y: oy + mid.y };
    }
    if (p.kind === "circle") return { x: ox + p.cx, y: oy + p.cy };
    if (p.kind === "rect") return { x: ox + p.x + p.w / 2, y: oy + p.y + p.h / 2 };
    if (p.kind === "line") return { x: ox + (p.x1 + p.x2) / 2, y: oy + (p.y1 + p.y2) / 2 };
    if (p.kind === "arc") return { x: ox + p.cx + Math.cos((p.a0 + p.a1) / 2) * p.r, y: oy + p.cy + Math.sin((p.a0 + p.a1) / 2) * p.r };
    if (p.kind === "text") return { x: ox + p.x, y: oy + p.y };
    if (p.kind === "dots" && p.pts && p.pts.length) return { x: ox + p.pts[0].x, y: oy + p.pts[0].y };
    return null;
  }

  // 拉框结束点：大框不把光标拖出屏幕
  dragEnd(c, it) {
    const vp = this.vp;
    const right = vp.sx + vp.vw;
    const bot = this.viewBot;
    const x = it.x + it.w > right - 16 ? Math.max(it.x + Math.min(it.w, 40), right - 30) : it.x + it.w;
    const y = it.y + it.h > bot - 16 ? Math.max(it.y + Math.min(it.h, 40), bot - 40) : it.y + it.h;
    return { x: Math.min(x, it.x + it.w), y: Math.min(y, it.y + it.h) };
  }

  *drawBox(c, it, isImg) {
    c.shape = "cross";
    yield* this.moveTo(c, { x: it.x, y: it.y });
    c.press = 1;
    it.vis = true;
    it.draw = { w: 0, h: 0 };
    bump(it);
    c.ov = () => [this.selection(it)];
    const end = this.dragEnd(c, it);
    yield* this.moveTo(c, end, {
      speed: 0.75,
      drag: true,
      bend: 0,
      onStep: () => {
        it.draw = { w: Math.max(0, c.x - it.x), h: Math.max(0, c.y - it.y) };
        bump(it);
      },
    });
    if (end.x < it.x + it.w - 0.5 || end.y < it.y + it.h - 0.5) {
      const w0 = it.draw.w;
      const h0 = it.draw.h;
      let k = 0;
      while (k < 1) {
        k = Math.min(1, k + ((yield) * this.tempo) / 0.5);
        const e = easeOut(k);
        it.draw = { w: w0 + (it.w - w0) * e, h: h0 + (it.h - h0) * e };
        bump(it);
      }
    }
    it.draw = null;
    bump(it);
    c.shape = "arrow";
    yield* this.wait(rand(0.18, 0.3));
    it.styled = true;
    bump(it);
    this.sfxPlace(isImg ? "image" : "rect", it);
    yield* this.wait(isImg ? 0.5 : 0.35);
    c.ov = null;
    it.done = true;
    bump(it);
  }

  *drawText(c, it, guide, grow) {
    if (grow) it.scale = Math.min(1, 18 / it.fs);
    const b0 = this.bounds(it);
    // 拉框前光标先到行位（arrow 待命，不显示十字准星）
    c.shape = "arrow";
    yield* this.moveTo(c, { x: b0.x, y: b0.y });
    const singAt = it.task && it.task.spec && it.task.spec.singAt != null ? it.task.spec.singAt : null;
    if (singAt != null) {
      // 拉框提前 0.5s 开始（之前 arrow 静候）；期间让出帧
      while (this.songTime < singAt - 0.5) {
        yield 0.016;
        if (c.y < this.viewTop - 80 || c.y > this.viewBot + 80) return; // 滚走了：放弃任务
      }
    }
    // crosshair 拉框：从左上角拖到右下角
    const lineH = Math.min(b0.h, it.lh * it.scale);
    c.shape = "cross";
    yield* this.click(c);
    c.press = 1;
    const ghost = { x: b0.x, y: b0.y, w: 0, h: 0 };
    c.ov = () => [this.selection(it, { b: ghost, badge: `${Math.round(ghost.w)} × ${Math.round(ghost.h)}` })];
    yield* this.moveTo(
      c,
      { x: b0.x + b0.w, y: b0.y + lineH },
      {
        speed: 0.85,
        drag: true,
        bend: 0,
        onStep: () => {
          ghost.w = Math.max(0, c.x - b0.x);
          ghost.h = Math.max(0, c.y - b0.y);
        },
      },
    );
    // 框成：文字整体「构建」出来（clip 向上扫过 + 模糊转清晰）
    it.vis = true;
    it.editing = false;
    it.reveal = 0;
    it.shown = it.total;
    bump(it);
    c.press = 0;
    c.shape = "arrow";
    c.ov = () => [this.selection(it)];
    const buildDur = clamp(0.3 + it.total * 0.014, 0.4, 1.0) / Math.max(1, this.speed);
    let k = 0;
    while (k < 1) {
      k = Math.min(1, k + (yield) / buildDur);
      it.reveal = easeOut(k);
      bump(it);
    }
    it.reveal = 1;
    bump(it);
    this.sfxPlace("text", it);
    yield* this.wait(0.08);
    // 标题行构建完再 step-up 放大
    if (grow) {
      const steps = [24, 32, 40, 48, 56, 64, 72, 88, 104].filter((s) => s < it.fs && s > 18);
      let gi = 0;
      for (const s of [...steps, it.fs]) {
        yield* this.wait(0.06);
        it.scale = s / it.fs;
        bump(it);
        if (this.sfx) this.sfx.grow(gi++, this.scr(c).x, this.vp.vw);
      }
      it.scale = 1;
      bump(it);
      yield* this.wait(0.12);
    }
    if (guide) {
      // 给参考线一点落地时间；绝不阻塞光标
      let waited = 0;
      while (guide.task.state !== "done" && waited < 1.6) waited += (yield) * this.tempo;
      if (guide.task.state !== "done") guide = null;
    }
    if (guide) {
      const u = this.bounds(it);
      const a = { x: u.x + Math.min(u.w * 0.4, 60) + rand(-6, 6), y: u.y + Math.min(u.h * 0.5, 22) };
      yield* this.moveTo(c, a);
      c.press = 1;
      const p = { x: a.x - it.dx, y: a.y - it.dy };
      const m = {
        x: p.x + (guide.axis === "x" ? -rand(2, 5) : rand(-6, 6)),
        y: p.y + (guide.axis === "y" ? -rand(2, 5) : rand(-3, 3)),
      };
      const drag = () => {
        let h = c.x - p.x;
        let v = c.y - p.y;
        if (guide.axis === "x" && Math.abs(h) < 9) {
          if (h !== 0 && it.dx !== 0) {
            if (guide.flash < 0.5 && this.sfx) this.sfx.snap(this.scr(c).x, this.vp.vw);
            guide.flash = 1;
          }
          h = 0;
        }
        if (guide.axis === "y" && Math.abs(v) < 9) {
          if (v !== 0 && it.dy !== 0) {
            if (guide.flash < 0.5 && this.sfx) this.sfx.snap(this.scr(c).x, this.vp.vw);
            guide.flash = 1;
          }
          v = 0;
        }
        it.dx = h;
        it.dy = v;
        bump(it);
      };
      yield* this.moveTo(c, m, { speed: 0.6, drag: true, onStep: drag });
      yield* this.wait(0.1);
      yield* this.moveTo(c, p, { speed: 2, onStep: drag });
      it.dx = 0;
      it.dy = 0;
      bump(it);
      yield* this.wait(0.25);
    } else if (it.dx || it.dy) {
      const dx0 = it.dx;
      const dy0 = it.dy;
      let gk = 0;
      while (gk < 1) {
        gk = Math.min(1, gk + ((yield) * this.tempo) / 0.3);
        const e = easeInOut(gk);
        it.dx = dx0 * (1 - e);
        it.dy = dy0 * (1 - e);
        bump(it);
      }
      yield* this.wait(0.15);
    } else yield* this.wait(0.2);
    c.ov = null;
    it.done = true;
    bump(it);
  }

  *dragGuide(c, g) {
    this.rulers.want++;
    try {
      const r = rand(-0.15, 0.15);
      const from = () => {
        const vp = this.vp;
        return g.axis === "x"
          ? this.fromViewport(vp.ox + 10, vp.oy + vp.vh * (0.45 + r))
          : this.fromViewport(vp.ox + vp.vw * 0.3 + r * 200, vp.oy + 10);
      };
      c.shape = "arrow";
      yield* this.moveTo(c, from);
      while (this.rulers.t < 0.95) yield;
      yield* this.moveTo(c, from, { speed: 3 });
      c.press = 1;
      c.shape = g.axis === "x" ? "ew" : "ns";
      g.vis = true;
      g.dragging = true;
      g.op = 1;
      const upd = () => {
        g.cur = g.axis === "x" ? c.x : c.y;
      };
      upd();
      const to = () => {
        const s = from();
        return g.axis === "x" ? { x: g.pos, y: s.y + 40 } : { x: s.x + 30, y: g.pos };
      };
      yield* this.moveTo(c, to, { speed: 0.55, drag: true, onStep: upd });
      g.cur = g.pos;
      g.dragging = false;
      if (this.sfx) {
        const p = this.scr(c);
        this.sfx.place("guide", p.x, p.y, 1, 1, this.vp.vw, this.vp.vh, 0);
      }
      c.shape = "arrow";
      yield* this.wait(0.25);
    } finally {
      this.rulers.want--;
    }
  }
}

// flock 期目标光标数（密度倍率作用）
function FLOCK_TARGET(density) {
  return clamp(Math.round(36 * density), 10, 48);
}
