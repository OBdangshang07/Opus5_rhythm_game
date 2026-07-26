# NeonBeat — 全栈音乐节奏游戏

[![CI](https://github.com/OBdangshang07/Opus5_rhythm_game/actions/workflows/ci.yml/badge.svg)](https://github.com/OBdangshang07/Opus5_rhythm_game/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-45e0ff.svg)](LICENSE)
![Node](https://img.shields.io/badge/node-%E2%89%A520.10-5ef2b0.svg)

Web Audio 驱动的下落式音游。支持 4K / 6K / 8K，单点 / 长按 / 跨轨滑键，任意音频自动生成谱面，
内置可视化谱面编辑器，判定 / 计分 / Mods / 回放 / 排行榜 / 好友 / 实时双人对战一应俱全。

<details>
<summary><b>English summary</b></summary>

A complete, self-contained downscroll rhythm game — engine, editor, backend and all.

- **2.5D perspective playfield.** Lanes converge on a vanishing point via a real
  perspective divide; notes are depth-scaled slabs. Presentation only — judgement is
  provably unaffected (the same run scores identically at 0% and 62% perspective).
- **Millisecond timing.** The judgement clock comes from `AudioContext.currentTime`,
  smoothed against `performance.now()`; input is judged from the event's own
  `timeStamp`, removing a frame of quantisation. Independent audio/visual offset
  calibration with interactive measurement.
- **4K / 6K / 8K**, with tap, hold and cross-lane slide notes. Five-tier judgement
  (Perfect ±16 ms … Miss) with OD-scaled windows; Hidden / Mirror / 0.5×–2× rate mods.
- **Automatic chart generation from any audio** — log-magnitude spectral flux onset
  detection, autocorrelation tempo estimation, spectral-centroid lane mapping, with
  playability constraints enforced. Plus a visual editor (waveform, beat grid, snapping).
- **Exact replays** — the recorded input stream is re-fed to the same judging code,
  so a replay reproduces the original score bit-for-bit.
- **Backend**: JWT auth, server-validated score submission, mod-bucketed leaderboards,
  friends, and 1v1 realtime rooms synchronised by an absolute server timestamp.
- **Zero binary assets.** All six built-in tracks are synthesised offline with Web Audio
  and cached in IndexedDB; even the cover art is generated from a hash of the chart id.
- **90 tests** covering judgement, scoring, replay determinism, onset detection, the
  tutorial charts, and the full HTTP/WebSocket surface.

```bash
npm install && npm run dev
```

Everything below is in Chinese — the architecture notes, the timing model, the
scoring formulas and the API reference. Machine translation handles it well.

</details>

```bash
npm install
npm run dev
```

打开 <http://localhost:5173>（若端口被占用，Vite 会自动顺延，以终端输出为准）。
**无需任何音频素材即可开始游玩** —— 内置 6 首曲子全部由 Web Audio 离线合成。
零基础请从首页的 **新手教程** 开始：7 节互动课程，全部由真实游戏引擎驱动。

---

## 目录

- [技术选型](#技术选型)
- [启动与命令](#启动与命令)
- [项目结构](#项目结构)
- [核心设计](#核心设计)
  - [时钟与毫秒同步](#1-时钟与毫秒同步)
  - [判定系统与 OD](#2-判定系统与-od)
  - [计分与评级](#3-计分与评级)
  - [Mods](#4-mods)
  - [自动谱面生成](#5-自动谱面生成)
  - [回放](#6-回放)
  - [延迟校准](#7-延迟校准)
  - [渲染管线与 2.5D 视觉](#8-渲染管线与-25d-视觉)
  - [后端与实时对战](#9-后端与实时对战)
  - [新手教程](#10-新手教程)
- [内置曲目与难度](#内置曲目与难度)
- [界面设计系统](#界面设计系统)
- [操作说明](#操作说明)
- [API 一览](#api-一览)
- [测试](#测试)
- [生产部署](#生产部署)

---

## 技术选型

| 层 | 选择 | 理由 |
| --- | --- | --- |
| 前端框架 | **Vue 3 + TypeScript + Vite** | Vue 只负责 UI 外壳（选曲、编辑器面板、设置、结算）。**游戏引擎是零框架依赖的纯 TS 模块**（`client/src/core/`），完全不进入响应式系统 —— 音游主循环每帧要处理上千个对象，任何 Proxy 拦截都是纯粹的浪费。Vite 的 ESM dev server 让改一行渲染代码即时生效。 |
| 游戏渲染 | **Canvas2D 场景（含 2.5D 透视）+ WebGL2 后处理** | 轨道用一次真正的透视除法投影成向消失点收拢的跑道，音符是随距离缩放的立体板块 —— 但**只作用于呈现**，判定时间轴分毫不动。整个场景用 Canvas2D 画到离屏画布（表达力强、开发快），再作为纹理送进 WebGL 做**亮度提取 → 两级高斯模糊 → 合成时径向色差**。纯 Canvas2D 做不出全屏 Bloom，纯 WebGL 写 UI 文字又太痛苦，这个分工两头的优点都拿到了。无 WebGL 时自动退回直接 blit，游戏照常可玩。 |
| 音频 | **Web Audio API（原生，无库）** | 判定时钟必须取自 `AudioContext.currentTime` —— 它是浏览器里唯一与实际听到的声音同源的时钟。任何封装库都会挡在中间。`AnalyserNode` 提供实时 FFT 驱动背景律动，`OfflineAudioContext` 用来合成内置曲目。 |
| 状态管理 | **Pinia** | 只存会话、配置、选曲、结算这些真正跨页面的东西。 |
| 后端 | **Node 20+ / Express 4 / TypeScript** | Express 生态稳定、中间件模型直白；`tsx` 提供热重载，`tsc` 产出可直接 `node dist/index.js` 的 ESM。 |
| 实时通信 | **`ws`（裸 WebSocket）** | 对战只需要「两人房间 + 每 250ms 同步比分」，Socket.IO 的房间/回退/重连机制在这里是多余重量。协议自己定，40 行搞定。 |
| 认证 | **JWT（`jsonwebtoken`）+ `bcryptjs`** | 无状态 token 让 REST 与 WebSocket 共用一套鉴权（WS 通过 `?token=` 传递，因为浏览器无法为 WebSocket 设置请求头）。`bcryptjs` 是纯 JS 实现，**没有原生编译步骤**。 |
| 校验 | **Zod** | 请求体 schema 即类型，校验失败直接返回逐字段错误。 |
| 持久化 | **内嵌 JSON 文档存储（自实现，约 150 行）** | **刻意不用 SQLite。** 本项目的首要目标是 `npm install && npm run dev` 在任何机器上都能跑通，包括没有 C++ 工具链的 Windows —— `better-sqlite3` 等原生模块在这一点上是最大的失败源。写入采用防抖 + 原子替换（临时文件 + rename），对排行榜这种量级完全够用。所有访问都收敛在 `server/src/db/store.ts` 的 `Collection` 接口后面，换成真正的数据库只需重写这一个文件。 |

**整个项目零二进制资源**：6 首内置曲目由 `OfflineAudioContext` 程序化合成（见 `client/src/core/audio/synth.ts`），
连歌曲封面都是按 chart id 哈希在 canvas 上程序化生成的。首次合成结果会写入 IndexedDB，之后加载约 **90ms**。

---

## 启动与命令

| 命令 | 说明 |
| --- | --- |
| `npm run dev` | 同时启动后端（:8787）与前端（:5173）。Vite 已配置 `/api`、`/uploads`、`/ws` 反向代理，前端页面直接同源访问后端。 |
| `npm run dev:server` / `npm run dev:client` | 单独启动某一侧。 |
| `npm run build` | 编译后端到 `server/dist`，打包前端到 `client/dist`。 |
| `npm start` | 生产模式运行。若 `client/dist` 存在，后端会直接托管前端 SPA（单端口部署）。 |
| `npm run typecheck` | 前后端全量类型检查。 |
| `npm test --workspace client` | 引擎单元测试（49 项）。 |
| `npm test --workspace server` | API + WebSocket 端到端测试（41 项，会在 :8799 上起一个隔离实例）。 |

环境变量（均可选）：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `PORT` / `HOST` | `8787` / `0.0.0.0` | 后端监听地址 |
| `NEONBEAT_JWT_SECRET` | 开发用固定值 | **生产必须覆盖** |
| `NEONBEAT_DATA_DIR` | `server/data` | 数据库与上传文件目录 |
| `MAX_AUDIO_MB` | `30` | 单个音频上传上限 |
| `CORS_ORIGINS` | `localhost:5173` 系列 | 允许的跨域来源，`*` 表示全部 |

---

## 项目结构

```
rhythm_game/
├── server/                          后端
│   ├── src/
│   │   ├── index.ts                 Express + WebSocket 装配、SPA 托管
│   │   ├── config.ts                环境配置与数据目录
│   │   ├── db/
│   │   │   ├── schema.ts            所有持久化类型
│   │   │   ├── store.ts             JSON 文档存储（防抖 + 原子写）
│   │   │   └── seed.ts              内置谱面生成（确定性 PRNG）
│   │   ├── game/scoring.ts          服务端计分镜像 —— 成绩校验的权威实现
│   │   ├── middleware/              JWT 鉴权、统一错误处理
│   │   ├── routes/                  auth / charts / scores / replays / friends
│   │   └── realtime/                在线状态与 1v1 房间协议
│   └── tests/api.spec.ts            端到端测试
│
└── client/                          前端
    ├── src/
    │   ├── core/                    ★ 游戏引擎（不含任何 Vue）
    │   │   ├── types.ts             谱面 / 音符 / 判定的公共词汇
    │   │   ├── audio/
    │   │   │   ├── AudioEngine.ts   AudioContext 所有者 + AudioClock
    │   │   │   ├── fft.ts           迭代式 radix-2 FFT
    │   │   │   └── synth.ts         内置曲目离线合成 + IndexedDB 缓存
    │   │   ├── chart/
    │   │   │   ├── analysis.ts      onset 检测、BPM 估计、波形峰值
    │   │   │   └── autogen.ts       onset → 可玩谱面
    │   │   ├── game/
    │   │   │   ├── GameEngine.ts    ★ 主状态机：时钟、音符、判定、计分
    │   │   │   ├── Judge.ts         判定窗口与 OD
    │   │   │   ├── Scoring.ts       加权分数 / 准确率 / 评级
    │   │   │   ├── Mods.ts          Mods 定义与倍率
    │   │   │   ├── InputManager.ts  键盘 / 触屏 → 轨道事件
    │   │   │   └── Replay.ts        输入流编解码
    │   │   ├── tutorial/
    │   │   │   └── lessons.ts       新手教程课程表（手写谱面 + 通过条件）
    │   │   └── render/
    │   │       ├── Layout.ts        ★ 2.5D 透视投影
    │   │       ├── Renderer.ts      ★ 管线编排 + 连击演出导演
    │   │       ├── PlayfieldLayer.ts 透视跑道、立体音符、拖尾、判定光带、HUD
    │   │       ├── BackgroundLayer.ts 多层视差星空 / 几何网格 / FFT 频谱环
    │   │       ├── ParticleSystem.ts SoA 粒子池
    │   │       └── PostProcess.ts   WebGL Bloom + 色差
    │   ├── views/                   10 个页面（含新手教程）
    │   ├── styles/global.css        设计系统 token + 基础组件
    │   ├── components/              氛围背景 / 程序化封面 / Mod 选择 / 结算庆祝 / 评级粒子聚合
    │   ├── stores/                  session / game / realtime
    │   └── api/client.ts            带类型的 REST 客户端
    └── tests/engine.spec.ts         引擎测试
```

---

## 核心设计

### 1. 时钟与毫秒同步

音游的一切都建立在「现在到底是第几毫秒」上。三层处理：

1. **权威时钟 = `AudioContext.currentTime`。** 它是浏览器里唯一与实际输出的声音同源的时钟；
   `Date.now()` 与音频硬件之间会持续漂移。
2. **`AudioClock` 抹平抖动。** `currentTime` 每个渲染量子（48kHz 下约 2.7ms）才跳一次，
   直接读会让音符肉眼可见地一顿一顿。所以用 `performance.now()` 在两次更新之间做积分，
   同时持续向音频时钟软拉回（每帧 10%），漂移超过 60ms（切后台、缓冲欠载、seek）则硬重同步。
3. **按键使用事件原始时间戳。** `KeyboardEvent.timeStamp` 记录的是操作系统投递事件的时刻，
   与 `performance.now()` 同基准。用它而不是「当前帧时间」，每次判定就少了最多一整帧（16ms）
   的量化误差 —— 这比整个 PERFECT 窗口还大。

```
判定时间轴  time       = songTime - audioOffset
显示时间轴  renderTime = time + visualOffset
```

### 2. 判定系统与 OD

| 判定 | OD 5 基准窗口 |
| --- | --- |
| PERFECT | ±16 ms |
| GREAT | ±33 ms |
| GOOD | ±66 ms |
| BAD | ±100 ms |
| MISS | 超出 BAD |

OD 线性缩放：`scale = clamp(1 + (5 - OD) × 0.06, 0.7, 1.3)`。OD 0 放宽 30%，OD 10 收紧 30%。
**窗口定义在谱面时间轴上**，所以 2× 速率会让真实时间窗口减半 —— 这正是加速应该变难的原因。

- **长按**：头判同单点；尾判窗口 ×1.5（松手无法「瞄准」）。
  **提前松手（早于 `尾时刻 − 1.5×BAD`）直接判 MISS 并断连击**；一直按到底记 GREAT。
- **滑键**：先在起始轨命中头判，随后必须在 `[起始, 结束 + 尾窗口]` 内按下目标轨；
  未到达则尾判 MISS。触屏横向拖动会自动产生「松开旧轨 + 按下新轨」，天然支持滑键。
- 空轨误触不扣分，只有轨道闪光。

### 3. 计分与评级

```
accPart   = 700 000 × Σw(j) / N
comboPart = 300 000 × Σcombo(i) / (N(N+1)/2)
score     = (accPart + comboPart) × modMultiplier
```

权重：PERFECT 1.0 / GREAT 0.9 / GOOD 0.65 / BAD 0.3 / MISS 0。
连击项累加「每次判定后的当前连击数」，最大值即三角数，因此**越靠后的连击权重越高**；
断在中段的代价高于断在开头或结尾（这条性质有单测覆盖）。只有 MISS 断连击，BAD 不断。

评级：SS（≥99% 且 0 MISS）/ S ≥95% / A ≥90% / B ≥80% / C ≥70% / D。

### 4. Mods

| Mod | 效果 | 倍率 |
| --- | --- | --- |
| 1.5× (DT) | 音频与谱面加速 | ×1.12 |
| 2.0× (NC) | 双倍速 | ×1.24 |
| 0.5× (HT) | 半速练习 | ×0.50 |
| HD | 音符接近判定线时淡出（上半屏可见，到线前完全消失） | ×1.06 |
| MR | 左右镜像（滑键终点同步翻转） | ×1.00 |

速率类互斥。排行榜按 **谱面 × Mod 组合** 分桶，`modKey` 由服务端从提交的 mods 重新计算，
客户端无法伪造分桶。

### 5. 自动谱面生成

对任意上传音频（MP3 / WAV / OGG / M4A / FLAC）离线运行：

1. **STFT** —— 1024 点窗、256 点跳（≈5.8ms 分辨率），自实现迭代式 radix-2 FFT。
2. **对数幅度谱通量**：`Σ max(0, log(1+λ|X|ₜ) − log(1+λ|X|ₜ₋₁))`。
   压缩谱是关键 —— 面对已经过度压限的商业母带，线性谱通量只会跟着整体响度走，
   对数谱才对打击瞬态有反应。同时保留低 / 中 / 高三段的分频通量与频谱质心。
3. **自适应阈值峰值拾取**：局部均值（±90ms）× 倍率 + 下限，配合最小间隔去重。
4. **BPM 估计**：novelty 曲线自相关，候选按 2×/4× 谐波一致性加权，并用以 135 BPM 为中心的
   偏好曲线消解八度歧义（避免把 174 BPM 报成 87）。相位搜索给出首拍偏移。
5. **音符生成**：
   - 按 NPS 预算「强度优先」贪心抽稀，保证响的瞬态一定留下；
   - **频谱质心分位数 → 轨道**，低频偏外侧、高频偏内侧，鼓与镲自然分开；
   - 密集段自动交替左右手，避免同轨连击（jack）；
   - 同一轨道两次按键间隔强制 ≥ 78ms（物理可弹性，有单测断言）；
   - RMS 持续高位 + 后续留白 → 长按；两个间隔极近且音色跳变大的 onset → 跨轨滑键；
   - 强瞬态按概率加同时按（和弦）。
6. 结果确定性：相同输入必然产出相同谱面。

生成后直接进入编辑器，可任意微调。5 档难度预设（Easy → Extra）通过 NPS 预算与各类音符比例控制。

### 6. 回放

每局记录完整输入流，编码为扁平数组 `[t×10, lane, down]`，保留 0.1ms 精度
（一万次输入约 90KB JSON）。**回放不是录像，而是把原始时间戳重新喂进同一套判定代码**，
因此逐帧复现原始分数 —— 单测断言「回放分数与原始分数逐位相同」。回放时判定线上方
显示幽灵按键指示（虚线外框）。

### 7. 延迟校准

两条独立滑块，各 ±300ms，另附交互式测量：

- **听声校准 → 音频偏移**：Web Audio 精确调度节拍器，玩家跟着听到的声音敲空格。
  把敲击时刻换算回 AudioContext 时间轴后与调度时刻求差，均值即音频输出延迟。
- **看图校准 → 视觉偏移**：静音节拍器，玩家跟着光带撞线敲击。
  建议值 = 视觉延迟 − 音频延迟（扣掉已由音频偏移补偿的部分）。

界面实时显示敲击散点、平均值与标准差。校准数据存入用户配置，登录后跨设备同步；
未登录时保存在 localStorage。结算界面若检测到平均偏差 > 12ms，会直接给出建议偏移值。

### 8. 渲染管线与 2.5D 视觉

```
背景层 (Canvas2D) ─┐
跑道层 (Canvas2D) ─┼─→ 离屏 scene 画布 ─→ WebGL: 亮度提取 → 两级高斯模糊 → 合成(色差/暗角/颗粒/闪白) ─→ 屏幕
粒子层 (Canvas2D) ─┘
```

**2.5D 透视跑道。** 轨道不是竖直的平面滚动条，而是一块向后倾斜的平面：

```ts
z = 1 + depth × (1 - p)        // p: 0 = 刚出现（最远），1 = 抵达判定线
scale = 1 / z                  // 透视除法
u = (scale - farScale) / (1 - farScale)   // 归一化，保证两端精确落在出生点与判定线
y = lerp(spawnY, judgeY, u)
x = vanishX + (x_near - vanishX) × scale
```

于是轨道向消失点收拢（实测近端 128px 宽、远端 48px）、音符随距离缩放并加速逼近、
拍线像跑道横杠一样朝观众推进 —— 而 `depth → 0` 时 `u → p`，退化成精确的线性平面滚动。

**关键性质：透视只是同一个 0..1 行进参数的单调重映射，因此判定、计分完全不受影响。**
测试里用同一局分别以 0% 和 62% 透视渲染，判定数与 Miss 数逐位相同，而画面横向跨度
从「957 → 769 → 907」（平面，基本等宽）变成「178 → 583 → 827」（收拢的跑道）。
可在设置中 0–100% 无级调节，调到 0 即传统平面下落式。

音符本身是有厚度的板块：画一个顶面四边形（俯视倾斜平面所见）+ 一个正面矩形（厚度）+ 一条高光前缘；
长按体按 10 段细分沿透视曲线收窄，滑键是 12 段的跨轨飘带 —— 都不是简单的斜切贴图。
远近排序采用画家算法（先远后近），horizon 处还有一层雾化让音符淡入而非突现。

- **判定线**：动态光带，随 BPM 呼吸式脉动（每拍锐起缓落）并叠加 FFT 低频能量；
  命中时向两侧迸发光线 + 本轨垂直光柱，颜色随判定等级。
- **音符拖尾**：7 段残影沿运动方向堆叠，长度 ∝ 下落速度 —— 速度越快拖尾越长。
- **粒子系统**：SoA（`Float32Array`）对象池，死亡粒子与末位交换，**全程零分配**，
  避免一次 GC 暂停就吃掉一个音符。
  PERFECT 金色爆裂 + 环形冲击波扩散；GREAT 蓝色碎片飞溅；GOOD 白色微光消散；MISS 灰色碎裂下坠。
- **长按**：按住时持续喷射粒子流，轨道两侧绘制程序化电弧闪烁。
- **连击里程碑**：50 连屏幕边缘泛光；100 连背景色相偏移 + 粒子密度翻倍；
  300 连全屏白闪 + 放射状光线爆发 + 屏幕震动。
- **背景**：多层视差星空（3 个景深）+ 透视几何网格 + 环形 FFT 频谱，
  低频段驱动缩放脉动、高频段驱动闪烁与网格亮度，色相随连击推移。
- **后处理**：Bloom 强度与色差强度均随连击递增；无 WebGL 时自动降级。
- **结算**：分数 easeOutExpo 滚动递增；**评级字母把字形栅格化成坐标，
  再让粒子从环形四散位置飞入聚合成型**，落位后清晰字形淡入；SS/S 触发烟花与光柱。

实测 1920×1080 全管线（含 WebGL 后处理）**单帧中位数 2.0ms / p95 3.8ms**。
画面效果可在设置中逐项关闭。

### 9. 后端与实时对战

- **用户系统**：注册 / 登录 / JWT（30 天）/ bcrypt 哈希；配置随账号同步。
- **成绩校验**：服务端持有计分模型镜像（`server/src/game/scoring.ts`），提交时校验
  判定总数与谱面一致、准确率与判定数自洽、最大连击不超上限、分数不超过该判定分布的理论上限。
  越界一律 400。
- **排行榜**：按 `谱面 × Mod 组合` 分桶，每人每桶只取最佳；另有全球总榜（各桶最佳之和）。
- **谱面 CRUD + 文件存储**：音频经 `multer` 落盘（uuid 文件名），删除谱面时若无其他谱面引用则一并清理。
  写入时自动排序音符、剔除越界轨道。
- **好友系统**：请求 / 接受 / 拒绝 / 删除；对方若已建立 WebSocket 连接则显示在线。
- **实时对战**：5 位房间码，房主选曲 + 选 Mod，客人准备后开始。
  **开始时刻由服务端下发绝对时间戳**，客户端用 ping/pong 估计出的时钟偏移换算到本地
  `AudioContext` 时间轴后同时起跑 —— 两端音频真正同一瞬间开始，而不是「各自加载完就开」。
  比分每 250ms 同步，游戏内顶部显示双方分数条与分差。中途退出会让对局回到大厅而不是卡死。

### 10. 新手教程

`/tutorial` 是一套 7 节的互动课程，**全部由真实的 `GameEngine` 驱动**，没有任何模拟：

| 课 | 教什么 |
| --- | --- |
| 1 | 看懂轨道与判定线（自动演示，只需观看） |
| 2 | 单点：每 2 拍一个，目标漏 ≤ 1 |
| 3 | 交替与连打：建立连击概念，左右手轮换 |
| 4 | 长按：按住到尾判，讲清「提前松手 = Miss」 |
| 5 | 滑键：先起点后终点，两次判定 |
| 6 | 判定精度：五档窗口与偏差刻度尺，准确率 ≥ 80% |
| 7 | 综合实战：密度接近正式 Easy 谱面，准确率 ≥ 75% |

所有课程共用同一首 96 BPM 的内置曲（音频只解码一次），早期课程用更慢的下落速度留出读谱时间，
每节课都有独立的通过条件、可无限重练、进度存 localStorage。
结算时若检测到平均偏差 > 18ms，会直接建议去做延迟校准。

课程谱面是手写的，因此有专门的测试守着它们：轨道合法性、同轨最小间隔 60ms、
滑键不得落进正被长按的轨道、AUTO 必须能全 PERFECT 通关、且满分必须能通过该课自己的判定条件。

---

## 内置曲目与难度

6 首程序合成的曲子，覆盖 96–192 BPM 六种风格；共 **21 张谱面**，难度从 Lv1 到 Lv13：

| 曲目 | BPM | 风格 | 谱面 |
| --- | --- | --- | --- |
| First Steps | 96 | 教学（每拍一次底鼓，绝不抢拍） | Beginner 4K · Easy 4K · Normal 4K |
| Crystal Rain | 112 | Chill（软两步底鼓 + 疏落琶音） | Beginner 4K · Easy 4K · Normal 4K · Hard 6K |
| Neon Pulse | 128 | House（四踩底鼓 + 反拍开镲） | Easy 4K · Normal 4K · Hard 6K · Insane 8K |
| Midnight Drive | 140 | Synthwave（门限军鼓 + 八分贝斯） | Easy 4K · Normal 4K · Hard 6K · Insane 8K |
| Hyper Circuit | 174 | Drum & Bass | Normal 4K · Hard 6K · Insane 8K |
| Void Runner | 192 | Hardcore（十六分踩镲 + 军鼓滚奏） | Hard 6K · Insane 8K · Extra 8K |

难度档位的主控参数是**网格步长**而非密度：Beginner 只在整拍上放音符（`step = 1`），
所以拍与拍之间根本没有东西要读；Easy/Normal 放到半拍；Hard 及以上才用到四分之一拍。
内置谱面带版本号，生成器一改动服务端就会自动重新生成并淘汰旧谱面。

---

## 界面设计系统

`client/src/styles/global.css` 里是一套完整的 token 体系，没有任何一个视图自己发明阴影、圆角或缓动：

- **表面阶梯**：`--surface-1..3` + 三级立面阴影 `--e1..3`（环境光 + 主光 + 顶部内高光）
- **渐变发丝描边**：面板边框用 `padding-box / border-box` 双层背景做出 1px 渐变描边，而不是平涂色
- **动效**：统一 `--ease: cubic-bezier(.16,1,.3,1)`，列表用 `--i` 做入场错峰
- **氛围背景**：4 个大面积模糊色团在超长关键帧上漂移 + 透视点阵 + 内联 SVG 噪点，纯 CSS 零 rAF 开销
- **程序化封面**：每张谱面按 id 哈希生成专属封面（4 种构图：声波带 / 同心弧 / 棱镜 / 放射频谱）
- 同时尊重 `prefers-reduced-motion`

---

## 操作说明

| 键 | 作用 |
| --- | --- |
| 4K | `D` `F` `J` `K` |
| 6K | `S` `D` `F` `J` `K` `L` |
| 8K | `A` `S` `D` `F` `J` `K` `L` `;` |
| `Esc` | 暂停（暂停会中断进行中的长按，不是免费退路） |
| `` ` `` | 重新开始 |
| `Space` | 跳过前奏 |

键位可在设置页逐键重绑。触屏直接点击轨道，**横向拖动即为滑键**。

编辑器：`1`/`2`/`3`/`4` 切换单点 / 长按 / 滑键 / 删除，`Space` 播放，
`Delete` 删除选中，方向键按拍移动播放头，`Ctrl+滚轮` 缩放，滚轮横向滚动，
拖动音符移动、拖右端改长度或滑键终点、`Shift` 或右键删除。

---

## API 一览

```
GET    /api/health                        服务状态
POST   /api/register | /api/login         注册 / 登录 → { token, user }
GET    /api/me                            当前用户
PUT    /api/me/config                     保存校准与偏好

GET    /api/charts?q&keyMode&source&mine  谱面列表（不含音符）
GET    /api/charts/:id                    单个谱面（含音符）
POST   /api/charts                        创建谱面
PUT    /api/charts/:id                    更新（仅作者）
DELETE /api/charts/:id                    删除（仅作者，连带清理成绩/回放/音频）
POST   /api/charts/audio                  上传音频（multipart，字段名 audio）

POST   /api/scores                        提交成绩（含服务端校验，可附带回放）
GET    /api/leaderboard?chartId&modKey    分桶排行榜；省略 chartId 则为全球总榜
GET    /api/scores/me                     我的成绩历史

GET    /api/replays?chartId&userId        回放列表
GET    /api/replays/:id                   回放数据

GET    /api/friends                       好友 / 收到的请求 / 已发送
POST   /api/friends/request               按用户名添加
POST   /api/friends/:id/respond           接受或拒绝
DELETE /api/friends/:id                   删除

WS     /ws?token=<jwt>
       ← hello / room:joined / room:state / room:start / opponent:progress
         / opponent:finished / room:result / invite / error / pong
       → ping / room:create / room:join / room:leave / room:chart / room:ready
         / room:start / room:progress / room:finish / room:rematch / invite
```

---

## 测试

```bash
npm test --workspace client   # 49 项：判定窗口、计分、Mods、引擎状态机、回放、onset/谱面生成、教程课程
npm test --workspace server   # 41 项：认证、谱面 CRUD、成绩反作弊、排行榜分桶、好友、WebSocket 房间
```

引擎测试通过打桩 `performance.now()` 与一个复刻真实 transport 语义的假 AudioEngine，
让 `AudioClock` 的漂移恒为 0，因此**每一次判定都精确到毫秒可复现**。覆盖的关键不变量包括：

- OD 缩放与五级判定边界；
- 满分局恰好 1,000,000；断连击位置对分数的影响方向；
- 长按提前松手 → MISS、窗口内松手 → 按释放时刻评级、按到底 → GREAT；
- 滑键必须到达目标轨；空轨误触零代价；
- 音频偏移移动判定时间轴、视觉偏移**不**影响判定；
- 回放复现原始分数逐位相同；
- 长按尾判与同轨下一个音符头判重合时仍被正常判定（不会被静默孤立）；
- 滑键经过正在长按的轨道不会打断长按；同轨「一指一键」不变量；
- 自动生成谱面的轨道合法性、时间有序、同轨最小间隔、NPS 预算、确定性，
  且 AUTO 可以全 PERFECT 通关；
- 前后端计分常量一致（`modKey` / 倍率 / 速率 / 准确率 / 评级逐项比对）。

内置的 21 张谱面（× 多种 Mod 组合）与 7 节教程课程，AUTO 全流程均为满分 0 MISS，
可作为「引擎 + 谱面生成器 + 教程」联合正确性的端到端回归基准。
2.5D 投影也有对应断言：单调性、两端精确落点、`depth → 0` 时精确退化为线性。

服务端测试会在 `:8799` 上以独立数据目录启动真实进程，跑完自动清理。

---

## 生产部署

```bash
npm run build
NEONBEAT_JWT_SECRET=<随机长字符串> NEONBEAT_DATA_DIR=/var/lib/neonbeat PORT=8080 npm start
```

`npm start` 会在 `client/dist` 存在时直接托管前端，单端口即可对外服务（API、上传文件、
WebSocket、SPA 路由全部走同一端口）。反向代理需放行 `/ws` 的 Upgrade 头。

已知限制：JSON 文档存储为单进程内存态 + 防抖落盘，因此**不能横向扩多实例**；
需要多副本时替换 `server/src/db/store.ts` 为真实数据库即可，上层代码无需改动。

---

## 参与与许可

**许可证：[MIT](LICENSE)** —— 可自由使用、修改、再发布，包括商用，只需保留版权声明。

欢迎 issue 和 PR。提 PR 前请确保本地这三条都过（CI 会跑同样的检查，Node 20 与 22 各一遍）：

```bash
npm run typecheck
npm test --workspace client
npm test --workspace server
```

改动如果涉及判定、计分、谱面生成或 2.5D 投影，请连带补上或更新对应的测试 ——
这几块的正确性完全靠测试守着，`client/tests/engine.spec.ts` 里有现成的范式可以参考。

内置曲目与谱面是程序生成的：`client/src/core/audio/synth.ts`（音频）与
`server/src/db/seed.ts`（谱面）里的 **BPM 与小节数必须保持一致**，否则该曲所有谱面会静默偏拍；
改动生成器后记得递增 `seed.ts` 里的 `BUILTIN_REVISION`，服务端会据此自动重新生成。
