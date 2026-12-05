// swarm/engine.mjs — 从 swarm-cursors swarm.js 移植的集群引擎（歌词场景改造版）。
// 保留：光标物理 follow（Boids-ish orbit）、任务调度 available/pick/step、
//       generator 原语 wait/moveTo/click/type/idle/leave、编排 drawText/drawBox/dragGuide。
// 改造：单屏无滚动（vp 固定）、任务解锁由滚动 frontier 改为播放时间 gate（unlockTime）、
//       seekTo(time) 按播放进度直接校准各行状态、spawn 数量乘密度倍率、
//       flock 目标无鼠标时绕当前歌词行。
// 删除：duplicate/editText/restyle（歌词无重复组件场景）、滚动/截图依赖。
// 原作：Swarm by Joel Califa；移植底本 swarm-rebuild。

import { MIN_AGENTS, MAX_AGENTS, INTRO_AGENTS, NAMES, COLORS, rand, clamp, easeInOut, easeOut, bump } from "./util.mjs";

export class Engine {
  constructor(view, opts = {}) {
    this.view = view;
    this.vp = view.vp;
    this.density = opts.density || 1;
    this.items = null;
    this.tasks = [];
    this.guides = [];
    this.cursors = [];
    this.started = false;
    this.ready = false;
    this.vel = 0;
    this.tempo = 1;
    this.speed = 1;
    this.time = 0;
    this.songTime = 0; // 由桥每帧写入的歌词时钟（秒）
    this.currentLineCenter = null; // 由桥更新的当前行中心（flock 目标）
    this.rulers = { want: 0, t: 0, lastNeed: -10 };
    this.nextId = 0;
    this.spawnCooldown = 0;
    this.flocking = false;
    this.lastT = null;
    this.tv = { x: 0, y: 0 };
    this.mouse = null;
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
      idleFor: 0, leaving: false, worked: false, sticky: true,
      vx: 0, vy: 0, angle: 0,
      speed: fast ? rand(1000, 1500) : rand(300, 750),
      force: fast ? rand(3500, 6000) : rand(700, 1800),
      spin: fast ? rand(2.2, 3.4) : rand(0.8, 1.8),
      curl: rand(-1, 1), orbit: rand(70, 170), follow: false,
    };
  }

  get viewTop() {
    return 0;
  }
  get viewBot() {
    return this.vp.vh;
  }
  fromViewport(x, y) {
    // 单屏：视口坐标即世界坐标
    return { x, y };
  }
  taskY(t) {
    return t.y;
  }

  // 光标/item 的屏幕位置（音效声像用）
  scr(c) {
    return { x: c.x, y: c.y };
  }

  sfxPlace(kind, it, b) {
    if (!this.sfx) return;
    const vp = this.vp;
    b = b || this.bounds(it);
    this.sfx.place(kind, b.x + b.w / 2, b.y + b.h / 2, b.w, b.h, vp.vw, vp.vh, (it && it.fs) || 0);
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

  // 可领任务：等待态 + 播放时间已到解锁点
  available() {
    const out = [];
    for (const t of this.tasks) {
      if (t.state !== "wait") continue;
      if (t.unlockTime > this.songTime) continue;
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
    const cy = c.y;
    for (const t of list) {
      const y = this.taskY(t);
      const u = y >= 0 && y <= this.viewBot ? 0 : y < 0 ? 1 : 2;
      const s = u * 1e6 + Math.abs(y - cy) * 0.4 - (t.spec.type === "guide" ? 5e5 : 0);
      if (s < bestS) {
        bestS = s;
        best = t;
      }
    }
    return best;
  }

  backlog() {
    let n = 0;
    for (const t of this.tasks) if (t.state !== "done" && t.unlockTime <= this.songTime) n++;
    return n;
  }

  // seek 校准：按播放时间直接落位各任务（跳过的补完成，倒退的重置）
  seekTo(time) {
    if (!this.ready) return;
    this.songTime = time;
    for (const t of this.tasks) {
      const spec = t.spec;
      if (spec.type !== "text" && spec.type !== "rect") continue;
      const it = spec.it;
      const end = t.unlockTime + (t.dur || 2);
      const releaseCursor = () => {
        if (t.state === "active")
          for (const c of this.cursors)
            if (c.task === t) {
              c.task = null;
              c.gen = null;
              c.ov = null;
              c.shape = "arrow";
            }
      };
      if (time >= end && t.state !== "done") {
        // 已唱过：直接补完成
        if (it.kind === "text") {
          it.shown = it.total;
          it.editing = false;
          it.scale = 1;
        }
        it.vis = true;
        it.styled = true;
        it.done = true;
        bump(it);
        releaseCursor();
        t.state = "done";
        t.doneAt = this.time;
        this.doneCount++;
      } else if (time < t.unlockTime && (t.state === "done" || t.state === "active")) {
        // 倒退回未唱区：重置
        releaseCursor();
        if (t.state === "done") this.doneCount--;
        t.state = "wait";
        if (it.kind === "text") {
          it.shown = 0;
          it.editing = false;
          it.vis = false;
          it.done = false;
          it.styled = false;
          it.scale = 1;
          bump(it);
        } else {
          it.vis = false;
          it.done = false;
          it.styled = false;
          it.draw = null;
          bump(it);
        }
      }
    }
    // seek 后若有积压，tempo 自然抬升消化
  }

  step(dt) {
    dt = Math.min(dt, 0.05);
    this.time += dt;
    const vp = (this.vp = this.view.vp);
    const avail = this.started ? this.available() : [];
    this.tempo = clamp(2.1 + (avail.length / Math.max(1, this.cursors.length)) * 0.5, 2.1, 3.2) * this.speed;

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

    // 全部任务完成且解锁区已尽：全体转入 flock
    const allSettled = this.tasks.every((t) => t.state === "done" || t.unlockTime > this.songTime);
    if (!this.flocking && this.started && this.waitCount === 0 && allSettled && this.cursors.every((c) => c.worked || c.home)) {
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

    this.spawnCooldown -= dt;
    const want = clamp(Math.round((MIN_AGENTS + Math.floor(avail.length / 2)) * this.density), 4, MAX_AGENTS);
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
      c.gen = this.run(c, t);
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
          c.task.state = "done";
          c.task.doneAt = this.time;
          this.doneCount++;
          c.task = null;
          c.ov = null;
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

  // intro 阶段光标绕行中心：封面/歌名（由桥设置），默认视口中心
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

  *type(it, c) {
    const N = it.total;
    const k = clamp(70 / Math.max(1, N), 0.06, 1);
    let budget = 0;
    let i = it.shown;
    while (i < N) {
      budget += (yield) * this.tempo;
      while (i < N && budget > 0) {
        const ch = it.seq[i];
        let d = rand(0.012, 0.04);
        if (ch === " ") d += rand(0, 0.03);
        if (ch === "\n") d += 0.1;
        if (Math.random() < 0.025) d += rand(0.08, 0.2);
        budget -= d * k;
        i++;
      }
      if (c && this.sfx && i > it.shown) this.sfx.key(this.scr(c).x, this.vp.vw, c.id, i - it.shown, /\s/.test(it.seq.slice(it.shown, i)) ? 1 : 0);
      it.shown = i;
      bump(it);
    }
  }

  *idle(c) {
    for (;;) {
      const vp = this.vp;
      const p = { x: rand(vp.sx + vp.vw * 0.17, vp.sx + vp.vw * 0.83), y: rand(vp.sy + vp.vh * 0.2, vp.sy + vp.vh * 0.8) };
      yield* this.moveTo(c, p, { speed: 0.35 });
      let w = rand(0.4, 1.4);
      while (w > 0) {
        w -= yield;
      }
    }
  }

  *leave(c) {
    const right = c.x > this.vp.sx + this.vp.vw / 2;
    yield* this.moveTo(
      c,
      () => this.fromViewport(right ? this.vp.ox + this.vp.vw + 60 : this.vp.ox - 60, c.y),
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
      case "guide":
        return this.dragGuide(c, s.g);
    }
    return this.wait(0.1);
  }

  // 拉框结束点：大框不把光标拖出屏幕
  dragEnd(c, it) {
    const vp = this.vp;
    const right = vp.ox + vp.vw;
    const bot = vp.oy + vp.vh;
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
    if (guide) {
      if (guide.axis === "x") {
        it.dx = rand(28, 64);
        it.dy = rand(-8, 8);
      } else {
        it.dx = rand(-8, 8);
        it.dy = rand(18, 34) * (Math.random() < 0.5 ? -1 : 1);
      }
    }
    if (grow) it.scale = Math.min(1, 18 / it.fs);
    const b0 = this.bounds(it);
    c.shape = "cross";
    yield* this.moveTo(c, { x: b0.x, y: b0.y });
    const lineH = Math.min(b0.h, it.lh * it.scale);
    if (b0.w < 140 && it.tb.h < it.lh * 1.6) {
      yield* this.click(c);
    } else {
      c.press = 1;
      const ghost = { x: b0.x, y: b0.y, w: 0, h: 0 };
      c.ov = () => [{ t: "box", b: ghost, handles: true, badge: `${Math.round(ghost.w)} × ${Math.round(ghost.h)}`, rulerLines: true }];
      yield* this.moveTo(
        c,
        { x: b0.x + b0.w, y: b0.y + lineH },
        {
          speed: 0.9,
          drag: true,
          bend: 0,
          onStep: () => {
            ghost.w = Math.max(0, c.x - b0.x);
            ghost.h = Math.max(0, c.y - b0.y);
          },
        },
      );
    }
    it.vis = true;
    it.editing = true;
    it.shown = 0;
    bump(it);
    c.shape = "ibeam";
    c.ov = () => [{ t: "box", b: this.bounds(it) }];
    yield* this.moveTo(c, { x: c.x + rand(-30, 10), y: c.y + rand(10, 30) }, { speed: 1.5 });
    yield* this.type(it, c);
    yield* this.wait(0.12);
    it.editing = false;
    bump(it);
    this.sfxPlace("text", it);
    c.shape = "arrow";
    c.ov = () => [this.selection(it)];
    if (grow) {
      const steps = [24, 32, 40, 48, 56, 64, 72, 88, 104].filter((s) => s < it.fs && s > 18);
      let k = 0;
      for (const s of [...steps, it.fs]) {
        yield* this.wait(0.06);
        it.scale = s / it.fs;
        bump(it);
        if (this.sfx) this.sfx.grow(k++, this.scr(c).x, this.vp.vw);
      }
      it.scale = 1;
      bump(it);
      yield* this.wait(0.15);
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
      let k = 0;
      while (k < 1) {
        k = Math.min(1, k + ((yield) * this.tempo) / 0.3);
        const e = easeInOut(k);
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
