# 声纹守卫 VoiceGuard · 前端

可解释的 AI 语音克隆检测前端。纯原生 ES module + 少量 CSS 动效，零运行时第三方依赖（仅构建用 Vite）；所有检测请求都发往真实后端 `code/server`，**没有演示/模拟模式**。

## 运行

需要 Node.js 18+，并先启动后端（`code/server`，默认 `http://localhost:8000`）。

```bash
npm install
npm run dev        # 开发服务器 http://localhost:5173
```

或构建后用任意静态服务器托管 `dist/`：

```bash
npm run build      # 产物在 dist/
npm run preview    # 预览构建产物
```

因为使用 ES module，`dist/index.html` 不能直接 `file://` 双击打开，需要 HTTP 服务（`npx serve dist`、`python -m http.server -d dist` 等均可），`dist/` 也可放到任意子目录（`base: './'`）。

## 页面结构

单页应用，hash 路由切换四个页面，不再把所有内容挤在一页：

| 路由 | 页面 | 内容 |
| --- | --- | --- |
| `#/home` | 首页（两屏） | 第一屏：放大标题「这声音，真的是TA吗？」（无 eyebrow 小标签）+ 可信声明、三卡透视自动轮播（逐窗评分 / 隐私与记录 / 举证报告；宽主卡 + 两侧细长倾斜侧卡，卡片内无左下角 metric 标签；第 2 张原「阈值来源」改为「隐私与记录」——无需注册、记录存本机浏览器、可逐条删除/清除、示例语音不写记录）与无下划线的开始检测 CTA；第二屏：整屏垂直居中的「四层检测」流程卡片 + 跳转能力边界的提示条 + 底部声明条（「声纹守卫 VoiceGuard」/「检测结果仅作辅助判断 · 涉及真实场景请务必核实」）。所有尺寸均按两屏处理：桌面滚轮/触控板整屏翻页、触屏纵向滑动整屏翻页（`bindHomePager`，只在首屏 ↔ 第二屏间切换），翻到第二屏时首屏内容完全离屏、不与其同屏显示；底部声明与「四层检测」同屏，首页不再有页脚第三屏 |
| `#/detect` | 检测流程（结果四屏） | 四屏整屏分页（与首页/能力边界一致，滚轮/触屏整屏切换；内容放不下时退化普通滚动）：**第一屏**页头 + 上传音频卡片（2×2 实测样本按钮、选中文件后显示文件名+检测中…并禁用重复提交、完成后恢复上传样式）+ 怎么跑；**第二屏**（结果后）综合风险判断卡 + 证据时间轴（缩放/拖拽/回放）；**第三屏**判定依据（权重拆解与代入算式 + 阈值来源、逐窗评分条形、结果稳定性 · 逐窗分布）；**第四屏**为什么这么判（模型逐窗线索 + 声学线索区**默认展开、无折叠/展开键**，点击线索卡定位回放）+ 举证报告导出栏 + 底部声明。示例语音仅体验流程不写记录、本地上传照常保存；模型卡仅在能力边界页第二屏展示 |
| `#/limits` | 能力边界（两屏） | 第一屏：页头 + 8 张边界卡片（不再带黄色“!”图标）；第二屏：阈值来源表（列：项目 / 取值 / 来源 / 备注；模型 0.50 默认边界 / 风险档位 0.70、0.40 经验值 / 声学判定线手写规则，备注均标"未校准"）+ 模型卡（Pellav3、XLS-R 1B + w2v-BERT 2.0、融合公式、权重哈希与 MIT 声明）+ 底部声明条（同首页）。与首页一致的两屏整屏分页：内容放得下时桌面滚轮/触控板与触屏滑动整屏翻页（`bindHomePager` 同时服务 `#/home` 与 `#/limits`），第二屏即底部、无页脚第三屏（`html.route-limits` 隐藏全局 `.site-footer` 且 body 底部留白 0）；手机窄屏放不下时退化为普通滚动 |
| `#/history` | 检测记录 | localStorage 中的历史记录卡片（不含音频文件本身），点击后原位展开摘要弹窗（模型高分窗 / 最高分滑窗 / 声学辅助线索条数），可进一步「查看完整报告」把该次检测的证据时间轴、模型逐窗线索、判定依据还原到检测页；「清除记录」位于「本机检测记录」标题同高右侧（无记录时隐藏），点击弹出 `#clearHistoryModal` 警告“是否清除全部检测记录”，必须完整输入“清除”二字且校验通过后“确认清除”才可用；每张卡片左下角有「删除」按钮，弹窗警告“是否删除该记录”，必须输入“删除”二字且校验通过后“确认删除”才可用（`#delHistoryModal`） |

页面切换方式按视口互斥，不会同时出现：大尺寸横屏（`min-width:961px` 且 `orientation:landscape`）用右上角胶囊导航 `.site-nav` + 「总览」按钮 `#overviewBtnTop`，底部 `#dock` 隐藏；中小尺寸（`max-width:960px`）或竖屏（`orientation:portrait`）改为底部玻璃停靠栏 `#dock`（含 4 个路由 + 「总览」按钮 `#overviewBtn`），右上角导航隐藏。两者共享 `[data-route]` 高亮，`#/history`、`#/home` 的 `aria-current` 同步。

顶部栏 `.site-header` 为 `position:fixed` 固定贴顶（毛玻璃背景 + 底部分隔线），内容左右边距用 `--container` 变量与版心对齐；`syncHeaderOffset()` 把实际高度写入 `--header-h`，`body` 顶部留出等量内边距、`html` 设置 `scroll-padding-top`，其他页面滚动或定位都不会被顶栏遮挡。首页 `#view-home` 去掉 `.page-view` 的上下内边距，两屏的 `min-height` 均为 `calc(100dvh - var(--header-h))`；显示底部 dock 的视口（`≤960px` 或竖屏）会设置 `--dock-clear: 84px`，两屏的上下内边距包含该变量，居中内容不会被 dock 遮住。底部声明 `.home-declare` 并入首页第二屏 `.home-overview`、能力边界第二屏 `.limits-screen-b` 与检测流程第四屏 `.detect-screen-4` 内；全局 `.site-footer` 在这三页隐藏（`html.route-home .site-footer,html.route-limits .site-footer,html.route-detect .site-footer{display:none}`），同时三页 `body{padding-bottom:0}` 去掉底部留白，滚动高度恰为各屏之和、滚到底就是最后一屏。能力边界页两屏：`.limits-screen-a`（页头 + 8 张边界卡）/ `.limits-screen-b`（阈值来源 + 模型卡 + 声明）；检测流程页四屏：`.detect-screen-1`（页头 + 上传/怎么跑）/ `.detect-screen-2`（综合风险 + 时间轴）/ `.detect-screen-3`（判定依据）/ `.detect-screen-4`（为什么这么判 + 举证报告 + 声明），各屏 `min-height:calc(100dvh - var(--header-h))` 且垂直居中；`#/limits`、`#/detect` 的 `.page-view` 上下内边距为 0。

检测流程页四屏响应式（`homeOverviewStop()` 同时识别 `#/detect`：`result` 可见且非检测中时取 `.detect-screen-1` + `result` 内 `.detect-screen-2/3/4` 共四屏；全部屏内容 ≤ 视口高度才接管滚轮/触屏翻页，否则退化普通滚动；`showResult()` 完成/历史还原后用 `scrollToDetectScreen(2)` 平滑落到第二屏；`resetBtn` 回到顶部第一屏）：

- 第三/四屏与第二屏等高（`syncDetectScreenHeights()` + `watchDetectScreens()`）：桌面 `≥961px` 展示结果后，按第二屏「综合风险判断 + 证据时间轴」（含历史回看提示条）实际内容高度写入 `#result` 的 `--detect-sync-h` / `--detect-ev-h`；第三屏 `.basis-panel` 以 `min-height: var(--detect-sync-h)` 拉伸（三栏 `basis-grid` 撑满、左栏阈值来源与中栏说明贴底），第四屏 `.report-bar` 与 `.home-declare` 高度固定，`.evidence-panel` 以 `min-height: var(--detect-ev-h)` 补足，使「为什么这么判 + 举证报告 + 声明」总高与第二屏一致；`ResizeObserver`（监听第二屏两块面板、回看提示条、报告栏与声明）+ `resize` + 字体就绪时重算；`≤960px` 移除变量、不做拉伸（普通滚动）。
- `≥961px` 桌面基础紧凑档：第一屏页头收紧、样本按钮 2×2、上传区/流程说明压缩；第四屏模型线索 3 列、声学线索 4 列，卡片/提示条/报告栏收紧，使 1440×900、1536×864、1600×900、1920×1080、2560×1440 等四屏各自一屏。
- 大尺寸横屏且 `max-height:820px`（1366×768、1280×720、1440×800 等）：四屏留白、上传卡片、风险/时间轴内边距、证据卡片与报告栏再收紧一档，仍整屏容纳。
- `961–1100px` 较窄桌面：判定依据三栏进一步收紧（1024×768 四屏可翻页）。
- 更矮或更窄窗口（如 1024×600、820×600、平板/手机）四屏内容放不进视口时不拦截，退化为普通滚动；手机端样本按钮仍上下单列、证据卡片单列。

能力边界页两屏响应式（`homeOverviewStop()` 同时识别 `#/home` 的 `.home-hero/.home-overview`、`#/limits` 的 `.limits-screen` 与 `#/detect` 的四屏，各页全部屏幕内容都 ≤ 视口高度时才接管滚轮/触屏翻页）：

- 大尺寸横屏（`≥961px` 且 landscape）：两屏整屏居中，`limits-grid` 固定四列（`>960px`）；基准收紧面板内边距、表格行距（`.limits-screen-b .tt-row{padding:10px 14px;line-height:1.55}`）以适配 1440×900。
- 大尺寸横屏但窗口较矮（`min-width:961px` 且 landscape 且 `max-height:860px`，如 1280×720 / 1366×768 / 1024×600）：进一步压缩两屏留白、边界卡字号与内边距、面板内边距与表格/模型卡行距，第二屏仍整屏容纳。
- 平板竖屏等 `641–960px`：边界卡为 2 列，收紧两屏留白、面板与表格行距（768×1024 两屏各一屏）。
- 中小尺寸横屏且窗口较矮（`641–960px` 且 landscape 且 `max-height:640px`，如 820×600）：边界卡改 4 列紧凑卡片，面板、阈值表与模型卡再收一档，计入 `--dock-clear` 后两屏仍各自一屏。
- 手机窄屏（`≤640px`）：仍保持可读字号与单列边界卡，两屏内容超出视口时不拦截，退化为普通滚动；底部声明在第二屏末尾且预留 dock 空间。

首页两屏响应式（`--dock-clear` 在显示 dock 时预留底部停靠栏高度；轮播几何由 `.carousel` 上的 `--car-w / --car-h`（主卡宽高，rem）+ `--car-spread`（侧卡水平外移倍数）/ `--car-rot`（侧卡 Y 轴旋转角）/ `--car-side`（侧卡缩放）控制，舞台高度为 `calc(var(--car-h) * 1.08 + 10px)`；主卡 `.active` 放大 `scale(1.08)`，侧卡 `rotate: y ∓34deg` 向内倾斜并以 `mask-image` 从 50% 处向内渐隐）：

- 大尺寸横屏（`≥961px` 且 landscape）：首屏保留左右两栏，轮播容器向两侧各外扩 `3.5rem`（`width:calc(100% + 7rem);margin-left:-3.5rem`）让三卡完整铺开；卡片基准 `--car-w: 18.3rem / --car-h: 13.7rem`、`--car-spread: .8 / --car-rot: 34deg / --car-side: .5`（宽主卡 1:0.75，主卡放大 1.08 后视觉约 356×266@1440，侧卡约为主卡一半大小；侧卡与主卡盒间距约 10px，可见的外侧一半逐渐向内淡出）；窗口较矮（`max-height: 660px`）时收紧两屏留白与第二屏间距。偏窄的横屏大尺寸窗口（`961–1180px`）外扩收紧为 `3rem / -1.5rem`，卡片 `--car-w: clamp(14.4rem, 24vw, 17.5rem)`、`--car-h: calc(var(--car-w) * .8)`、`--car-spread: .785`，隐藏卡片序号、文字降一档。
- 中小尺寸横屏（`641–960px` 且 landscape）：首屏同样保留紧凑左右两栏，轮播外扩 `2.5rem`，卡片 `--car-w: clamp(11.5rem, 24.5vw, 13rem)`、`--car-h: calc(var(--car-w) * .94)`、`--car-spread: .77`（隐藏序号、字号与内边距收紧）；第二屏为 2×2 步骤卡 + 横向能力边界提示条；`max-height: 640px` 时卡片收为 `clamp(11.2rem, 24.5vw, 12.8rem)`、高宽比 `.92`、`--car-spread: .72`，内边距与正文字号再收一档（侧卡内缘略收进主卡下方，因内半已渐隐不可见），第二屏与声明条同步收紧。
- 手机竖屏 / `≤640px` 单栏：首屏标题在窄屏保持单行，卡片 `--car-w: min(19rem, 64vw)`、`--car-h: calc(var(--car-w) * .76)`、`--car-spread: .8 / --car-side: .55`（宽主卡居中放大，两侧倾斜侧卡只从屏幕左右各露一小截并压暗渐隐）；隐藏卡片序号，底部声明改为两行居中；第二屏统一紧凑排版（隐藏 `section-sub` 与提示条正文、标题 1.6rem、步骤正文 0.78125rem），390×844 / 375×667 / 360×640 均能一屏容纳。`max-height: 720px` 时隐藏首屏 eyebrow 与 trust-row、卡片收为 `min(18rem, 62vw)`、`--car-h` 比例 `.72`，第二屏隐藏两个 section-kicker、标题 1.55rem 并收紧间距；`max-height: 660px` 时卡片 `min(16.5rem, 60vw)`、高宽比 `.86`、`--car-spread: .77`，第二屏标题 1.45rem 与字号再紧一档。`320×568` 极端小窗第二屏放不下时自动退化为普通滚动。

检测流程页在大屏两栏时（`.detect-grid` `align-items:stretch`），「上传音频」与「怎么跑」两张卡片保持同一高度；「怎么跑」的四步列表按纵向 timeline 均匀撑满卡片、首尾圆点居中，底部提示条贴底对齐（`margin-top:auto`），≤960px 单列时恢复自然高度。

### 实测样本

`public/examples/` 放入了 4 条实测音频（`real-cn.mp3`、`clone-cn.wav`、`real-en.mp3`、`clone-en.wav`，与 `test_audio/` 同源）。检测页的 4 个"实测样本"按钮会 `fetch` 这些文件、包成 `File` 后走与手动上传完全相同的真实上传流程。

### 历史记录回看（v2 快照 + 后端还原）

- 每次检测完成后 `saveHistory()` 在 localStorage（`voiceguard_history_v1`）写入 v2 记录：原有摘要字段 + `jobId`、`audioFile`（`{jobId}{原扩展名}`）+ `frameScores / windows / explanation / modelScore` 快照。
- 在检测记录页点卡片 → 原位展开摘要弹窗 → 点「查看完整报告」→ 弹窗缩回并把报告还原到检测页：
  1. 结果优先按 `GET /api/result/{jobId}` 从后端重建（后端重启后也能由 SQLite 还原 `frames / windows / explanation`）；失败则用本机快照。
  2. 音频尝试从 `GET /api/stream/{audioFile}` 取回并解码，还原频谱/波形/回放；后端已清理该文件时跳过，只画评分时间轴（模型高分窗 + 时间刻度）。
  3. 还原后结果页顶部显示「历史记录回看」提示条与来源说明；不会重复写入历史；缩放、拖拽/滚轮平移、模型线索卡定位回放与正常检测一致；无音频时点击回放给出提示而不是报错。
  4. 离线/后端不可用、且音频缺失时退回本机快照，仍可查看结论、风险分、逐窗评分、阈值来源与模型线索卡；旧快照里 `intervals` 即使存的是声学区间，也会按 `windows + threshold` 重算模型高分窗。
- 旧版本（v1，无 `jobId`）记录只有摘要，弹窗会明确提示无法还原时间轴；重新检测一次即升级为 v2。

## 对接后端

`src/main.js` 顶部的 `CONFIG.apiBase` 默认 `http://localhost:8000`（后端已开启 CORS `*`）。需要指向其它地址时，在浏览器控制台执行：

```js
localStorage.setItem('voiceguard_api_base', 'https://your-backend.example.com');
```

流程：

1. `POST {apiBase}/api/analyze`，`multipart/form-data`，字段 `file`（音频）+ `hash`；返回 `{code, message, data:{jobId, status}}`。
2. 轮询 `GET {apiBase}/api/result/{jobId}`，直到 `data.status` 为 `done` / `error`（约 500ms 一次，最长 180s，首次请求含权重冷加载）。进度条四步依次为：上传音频 / 任务入队 / 模型逐窗推理 / 证据融合。
3. 后端字段 → 前端模型由 `mapBackendResult()` 完成：
   - `overallScore` → `risk`；`modelScore` → `modelScore`；`confidenceInterval` → `ci`
   - `frames[{t, score}]` → `frameScores[]`；`windows[{start,end,logit,score}]` → 逐窗评分
   - `windows[{start,end,logit,score}]` → `deriveModelClues()` 派生「为什么这么判」的模型逐窗线索卡（`clues[]`，≥ `explanation.threshold` 标红）与时间轴高分区间 `intervals[]`（来自模型高分窗，而非声学线索）
   - `evidence[{kind,start,end,confidence,humanText}]` → 折叠区「声学线索 · 辅助校正与定位（权重 0.2）」（`EVIDENCE_STYLE` 映射图标/标题/标签，显示为“规则强度”，中性色、不进入时间轴；取最大区间置信度作声学线索分，按 `explanation.evidenceWeight`（0.2）计入风险分）
   - `explanation`（权重拆解、代入算式、峰值窗、`thresholdInfo` / `thresholdNote`、`caveat`；模型卡与阈值说明仍由接口返回，静态模型卡展示在能力边界页第二屏）→「判定依据」面板；「判定依据」为三栏：权重与代入算式 + 阈值来源、逐窗评分条形、**结果稳定性 · 逐窗分布**（替代与能力边界页重复的模型卡：`.basis-stability` 展示 `confidenceInterval`（缺失时从 `ci` 字符串或滑窗分位数兜底）与本次真实滑窗统计——最高窗/最低窗时段、分数与 logit、超阈值窗占比、滑窗分差、按跨阈值情况着色的结论条；窗数少或降级无滑窗时如实提示）
   - `meta.modelVersion` / `meta.createdAt` → 模型版本与检测时间
4. 错误码 `INVALID_FORMAT / TOO_LARGE / TOO_SHORT / VAD_NO_SPEECH / MODEL_NOT_READY / INFER_TIMEOUT / JOB_NOT_FOUND` 经 `backendError()` 转为中文提示与重试动作。

前端不再包含任何本地合成的"示例音频"、本地模拟推理、A/B 对比或模式切换徽章。

## 为什么这么判（模型线索为主）

风险分 = 0.8 × 模型合成概率 + 0.2 × 声学线索分（模型:声学 = 8:2），因此「为什么这么判」仍以模型逐窗线索为主，声学规则作为辅助校正项：

- 每张模型线索卡对应一个滑窗：`滑窗 W#` + 时间范围 + `模型分`（0–1）+ `logit → sigmoid` 推导 + ≥/< 阈值 0.50 的倾向 + 是否峰值窗；高分窗红色左边框，低分窗绿色左边框；排序为高分窗在前（按时间），其余按分数降序。
- 时间轴只高亮**模型高分窗（≥ 阈值）**为红框，图例与提示同步为“模型高分窗”；低风险样本没有红框，避免出现“满屏红色可疑片段却判低风险”的视觉矛盾。
- 声学线索（高频残留 / 相位跳变 / 静音分布 / 频谱伪影）放在同一面板底部的 `<details>` 折叠区，默认收起，进入页面不会先看到一堆高分线索；展开后卡片为中性灰、标签写明“权重 0.2 · 辅助校正”、分数改称“规则强度”，并附说明（按 0.2 权重计入风险分、有损压缩/降噪/多人对话同样会触发、规则与权重均未校准）。点击只回放对应区间并提示“辅助定位回放，不改变模型滑窗分”，不改变时间轴。
- 报告导出（PNG/PDF）同步改为「模型评分时间轴 + 为什么这么判 · 模型逐窗线索（最多列 6 个窗）」+ 一行声学线索条数说明；历史弹窗显示模型高分窗、最高分滑窗与声学辅助线索条数。

## 证据时间轴交互

- 缩放：`1× / 2× / 4×`。放大时保持当前视野中心（按 `scrollLeft` 比例换算），并显示横向滚动条与提示（`#tlScrollHint`）。
- 横向查看：滚动条拖动、滚轮（纵向 `deltaY` 在放大时转为横向滚动）、按住画布左右拖拽平移（拖拽超过 4px 会抑制误触发点击）。
- 点击画布：命中模型高分窗则回放该窗并提示模型分，否则从点击位置播放；`←/→` 切换高分窗、`空格/Enter` 回放、`Esc` 停止。
- 点击模型线索卡：回放对应滑窗（高分窗同时在时间轴高亮，低分窗只回放并提示“模型低分窗”），并在放大状态下把目标窗自动滚入可视区。
- 几何实现：`.canvas-scroll` 是 `overflow-x:auto` 的滚动容器；`.canvas-wrap` 宽 `max-content`；`#timelineCanvas` 固定逻辑高度 240px、宽度由 `drawTimeline()` 设为 `baseW * zoom`（不再写死 `width:100%`），底图按 `baseW|zoom|dpr|...` 缓存，避免缩放后画布被 `.canvas-wrap` 裁掉导致无法滑动。

## 宽屏排版

- 全站字号以 `rem` 定义（基准 `html` 16px，与原 px 设计等价），在宽屏按档位放大基础字号与版心：
  - `≥1440px`：`html 18px`、版心 `1320px`；
  - `≥1800px`：`html 20px`、版心 `1440px`；
  - `≥2400px`：`html 21px`、版心 `1560px`。
- 轮播卡片以 rem 变量定义（`--car-w: 18.3rem / --car-h: 13.7rem`），随基准字号自动放大，舞台高度由 `calc(var(--car-h) * 1.08 + 10px)` 推导，不必按档位写死高度；风险仪表尺寸单独按档位放大（150 / 172 / 182px）；`≤960px` 窄屏/竖屏仍保持 16px 基准与原版心。
- 首页第二屏字号与首屏统一尺度（基准 16px 下）：标题 `h2 2rem`（对应首屏 `h1 2rem`）、说明 `0.9375rem`（对应 `.hero-desc`）、步骤标题 `1.0625rem`、步骤正文 `0.875rem`、提示条标题 `1.375rem` / 正文 `0.875rem`、按钮 `0.84375rem`、声明 `0.75rem`；各响应式档位同步保持与首屏对应层级的比例。
- 检测流程 / 能力边界 / 检测记录页整体上调字号：页头 `h2 2.125rem` / 说明 `0.9375rem`；面板标签、卡头、表格行（`0.84375rem`）、模型卡、证据卡（标题 `0.9375rem` / 正文 `0.8125rem`）、记录卡（风险分 `1.625rem`）、弹窗（`0.8125–0.84375rem`）、按钮（`0.84375rem`）等比放大，避免正文停留在 0.65–0.72rem 的细小字号。

## 动效（`src/effects.js`）

按"适当使用、不堆砌"的原则，把 8 种动效分配到各自语义最合适的位置：

| 动效 | 位置 | 实现要点 |
| --- | --- | --- |
| ① 流体高亮 | 顶部导航 `.site-nav` | `.nav-liquid` 指示条**不跟随鼠标悬停/键盘焦点**，只在点击页面选项（路由切换）后按当前链接的 `offsetLeft/offsetWidth` 弹性滑到该选项（`cubic-bezier(.34,1.4,.64,1)`）；窗口尺寸变化时按当前路由重新定位 |
| ② 卡片追光 | 卡片 / 面板 `.spot` | 指针位置写入 `--mx/--my`，CSS `radial-gradient` 渲染光晕；仅 `pointer:fine` |
| ③ 错落浮现 | 各页面 `.reveal` | `IntersectionObserver` 进入视口加 `.in`、离开视口移除 `.in`（不再 `unobserve`），向下/向上滚动回来都会重新浮现；路由切换时 `prepare()` 复位并强制一次样式计算，双 rAF 后再 `observe()`，每次切页都会重播过渡；`--d` 控制错峰延迟 |
| ④ 原位展开 | 检测记录卡片 → 弹窗 | WAAPI 从源卡片 `rect` 计算位移/缩放，展开为弹窗，关闭时反向缩回 |
| ⑤ 磁吸按钮 | 首页主 CTA `.magnetic` | 指针偏移换算为 `translate(dx*7px, dy*5px)`，离开复位 |
| ⑥ 一键总览 | 大屏头部 `#overviewBtnTop` / 窄屏 dock `#overviewBtn` | `body.overview-on` 让 `header/main/footer` 缩放到 0.94 并模糊，浮出四张页面卡片，点击/`Esc` 关闭 |
| ⑦ 透视轮播 | 首页 `#carousel`（参考 CSS Cards） | 三张卡循环占三个槽位：`.carousel-stage` 设 `perspective:1100px`，`.car-slide` 用独立 `translate / rotate / scale` 属性过渡（`.72s`）：主卡 `.active` 居中 `scale(1.08)`（宽卡 `18.3rem × 13.7rem`），`.next / .prev` 分别为 `translateX(±0.8×卡宽)`、`rotate: y ∓34deg`（CSS 独立 `rotate` 属性语法为 `y <angle>`，不是 `y(...)`）、`scale(.5)`，向主卡靠拢留出约 10px 短缝并形成向内倾斜的细长侧卡；侧卡 `mask-image` 在 50% 处由不透明向内缘渐隐为透明（`.next` `linear-gradient(90deg, transparent 0%, #000 50%)`、`.prev` 反向），同时 `.car-card::after` 暗幕（`.68 / .76`，`≤640` 为 `.76 / .82`）压暗、悬停略提亮；约 **3.5s** 自动切到下一张；鼠标悬浮在轮播区域（含卡片与控制按钮）时暂停、移出恢复；左右圆形箭头 `#carPrev/#carNext` 与圆点同在卡片下方 `.carousel-ctrl` 一行，按钮 / 圆点 / `←/→` / 点击侧卡均可切换并重置计时；主卡随指针在 `pointermove` 时按相对舞台中心的水平偏移写入 `--tilt`（±12° 封顶），由 `.car-card` 的 `perspective(900px) rotateY(var(--tilt))` 呈现，移出或切卡即复位（仅精细指针、非 reduce）；背景 `--car-glow` 随当前卡变色 |
| ⑧ 玻璃停靠栏 | 底部 `#dock`（仅中小尺寸或竖屏） | `backdrop-filter: blur(20px) saturate(150%)`，指针附近图标按距离平方放大并上浮 |

降级与可达性：

- `prefers-reduced-motion: reduce`：`.reveal` 直接可见、轮播只显示主卡（侧卡 `visibility:hidden`、去除 `translate/rotate/scale` 与倾斜的 3D 效果）且无过渡并停止自动播放（运行中切换系统设置也会立即停止/恢复）、总览无缩放过渡、dock 不做指针追踪、所有 transition/animation 关闭。
- `@media (hover: none)`：隐藏追光伪元素、关闭依赖 hover 的效果（轮播侧卡暗幕保持 `.78 / .84` 不因悬停提亮）；拖拽/滚轮/滚动条是触屏可达的平移方式。
- 轮播容器可聚焦（`tabindex="0"`）支持方向键；键盘焦点进入轮播时暂停自动播放、焦点离开后恢复（鼠标点击按钮不触发暂停）；切到其他页面或滚出视口/标签页隐藏时停止计时，回首页后重置为第 1 张并恢复；弹窗支持 `Esc` 与遮罩点击关闭；路由链接带 `aria-current`。

## 目录结构

```
voiceguard-src/
├── index.html          # 四个 page-view 的骨架 + 弹窗/总览/dock
├── package.json
├── vite.config.js      # base:'./'，dev 端口 5173
├── public/
│   ├── favicon.svg
│   └── examples/       # 4 条实测样本（real-cn / clone-cn / real-en / clone-en）
├── dist/               # 构建产物（npm run build）
└── src/
    ├── main.js         # 状态、API 轮询、音频解码/播放、时间轴绘制与交互、路由、导出
    ├── effects.js      # 8 种动效 + reduced-motion / fine-pointer 判定
    └── styles.css      # 主题变量、布局、多页面与动效样式、响应式与降级
```

## 说明

- 检测历史存于 `localStorage`（键 `voiceguard_history_v1`），仅元数据，不含音频。
- 举证报告支持 PNG 与 PDF 导出，零第三方依赖。
- `index.html` 中不引入外部字体或脚本；页面可在离线内网环境运行（只需后端可达）。
