# Swarm 光标集群（folia-mod-swarm-lyrics）

一群设计工具光标（Figma 风 arrow / crosshair / I-beam / pen / 标尺参考线）把歌词现场「重建」出来的 Folia 歌词动画模组：光标集群绕行、随播放进度逐行拉框打字，唱过的行沉淀变暗，句间 flock 绕当前句飞行，片头先在标题卡上集合再散开开工。

![preview](preview.jpg)

## 功能

- **光标重建歌词**：每行歌词由 crosshair 光标拉出文本框、I-beam 光标逐字打出；标题行 18px 起步逐级放大（grow 步进）；≥3 行横向对齐时拉出 Figma 式红色参考线并把行吸附上去；Figma 式顶部/左侧标尺随任务滑入。
- **时间驱动**：任务按歌词时间戳提前 0.8s 解锁（拉框先行）；歌词按 ~24s 时间窗分幕，幕间旧内容让位新内容；seek 倒退/快进自动补建或重置，行内打字进度校准。
- **集群物理**：Boids-ish orbit（速度对齐 + 轨道半径 + swirl + 鼠标回避，35 只上限随密度调节），intro 绕封面/标题、完成后绕当前句、空闲时鼠标跟随。
- **HUD**：底部胶囊显示在场光标头像、已构建行数与进度条。
- **可选音效**：Web Audio 实时合成的机械键盘打字声与「玻璃钢琴」（E 大调五声音阶、量化到 16 分音符网格、按光标位置声像），默认关闭。

## 安装

把模组文件夹 `swarm-lyrics`（`mod.json` 所在的那一层）整个放进 Folia 的用户模组目录 `mods/`（Windows：`%APPDATA%\Folia\mods\`）。重载后在「设置 → 模组」里启用，再到歌词样式里选择「光标集群」。

## 设置

| 设置 | 说明 |
| --- | --- |
| 光标密度 | 同屏光标数量倍率（0.4~1.5） |
| 构建速度 | 1× 悠闲 / 2× 利落 / 3× 疾速 |
| 歌词颜色 | 默认 `#f4f4f5`，可跟随/覆盖主题 |
| 强调色 | 标题行、标题卡与选择框颜色（默认 `#0D99FF`） |
| 合成音效 | 打字机 + 玻璃钢琴，默认关 |

## 来源与许可

本模组是 **[Swarm](https://califa.github.io/swarm-site/)**（作者 **[Joel Califa](https://joelcalifa.com)**，[@califa](https://github.com/califa)）的致敬移植。动效设计——光标集、集群物理、构建编排（拉框 / 打字 / 参考线 / grow）、标尺与合成音效——来自他的站点；移植底本为 swarm-cursors 项目（Chrome 扩展，`swarm.js` 引擎）。原版 Swarm 站与 swarm-cursors 均未声明开源许可证，本模组**仅供学习与个人使用**，不随模组再授权、不用于商业用途；如需复用其中移植的代码，请先联系 Joel Califa。

仅取用了集群引擎（物理 / 调度 / 编排 / 音效）；页面 DOM 快照（blueprint capture）部分未使用，歌词蓝图与 Folium 桥接为本模组新写。

## 技术

- Folium 契约 2（`folium: 2`），无权限（纯渲染端，不联网、不读写宿主数据）。
- `client.mjs` 注册 `registries.visualizers`，hostLayers `{background:true, subtitles:true}`；歌词蓝图按时间窗分幕（`swarm/lyricsTasks.mjs`），渲染层 closed shadow DOM + 内联样式（`swarm/view.mjs`、`swarm/style.mjs`），集群引擎（`swarm/engine.mjs`）与合成音效（`swarm/sound.mjs`）移植自 swarm.js。
- 兼容 Folia `>=0.8.0`。

## 测试

```
node scripts/test-swarm-lyrics.mjs   # 39 项：幕划分/蓝图布局/seekTo 状态校准/时间 gate
node scripts/preview-harness.html    # 浏览器打开可直接看效果（stub ctx 演示）
```
