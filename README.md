# 声纹守卫 VoiceGuard

可解释的 AI 语音克隆检测原型。上传一段语音，系统给出"合成 / 真人"的判定分数，同时提供时间轴风险高亮、声学证据区间与可导出的举证报告。

赛题方向：**可解释与安全**（HACKBRIDGE × neXus AI Hackathon 2027）。

## 功能概览

- **检测**：Pellav3 双视图反欺骗模型（XLS-R 1B 波形分支 + w2v-BERT 2.0 频谱分支）按 4s 窗 / 2s 步长逐窗输出 logit，各窗 logit 平均后过 sigmoid 得整段合成概率（阈值 0.5）。
- **可解释**：判定依据不是黑箱——① 返回每个滑窗的 `start / end / logit / score`（哪一段把分数拉高可直接看）；② `explanation` 给出模型卡、权重、代入算式与风险档位；③ 前端「为什么这么判」以**模型逐窗线索**为主（≥阈值窗标红并对应时间轴高分窗），声学线索（高频残差、静音结构、相位跳变、频谱伪影）附带实测数值，按 0.2 权重辅助校正并在折叠区提供定位回放。
- **风险分**：`overallScore = 0.8 × 模型合成概率 + 0.2 × 声学线索分`（模型:声学 = 8:2，模型为主、声学辅助校正，避免 1.0/0.0 的极端口径；声学线索分取各区间置信度最大值；权重与规则均未校准）；置信区间由滑窗分位数给出。
- **阈值来源（均未校准，随结果逐条返回）**：
  - 模型阈值 `0.50`：Pellav3 的默认决策边界——输出 `logit` 过 `sigmoid`，0.5 即 `logit=0`（等概率）；官方参考脚本直接以 0.5 判假，本项目未再训练、未用自有样本调参。4 条实测样本的 logit 都在 ±12 以外（sigmoid 饱和成 0.0000/1.0000），阈值取 0.01~0.99 结果不变，因此现有数据也无法校准。
  - 风险档位 `≥0.70 高 / ≥0.40 中`：经验档位（配合界面红/黄/绿三档语义），无 ROC/EER 或误报-漏报成本分析支撑。
  - 声学线索判定线（高频中位×1.8 且 ≥p85、相位 1.5 rad、静音 35%、频谱自相关 0.55/≥p90）：手写规则与自适应分位数；取最大区间置信度作声学线索分，按 0.2 权重计入风险分（规则未校准）。
  - 以上三项通过 `explanation.thresholdInfo`（`source` + `calibrated:false`）与 `explanation.thresholdNote` 返回，界面"判定依据"面板与导出报告逐条展示。
- **前端交互**：四个 hash 路由页面（首页 / 检测流程 / 能力边界 / 检测记录）；首页两屏、检测页结果四屏、能力边界两屏，桌面滚轮与触屏均可整屏翻页，内容放不下时退化普通滚动；真实上传与 4 条实测样本检测（示例不写记录），模型评分时间轴可缩放/拖拽/回放，判定依据与逐窗线索可复核，举证报告可导出 PNG/PDF；本机历史记录可还原完整报告，清除/删除需输入确认文字。无演示模式，动效按减少动态效果与触屏降级，宽屏/窄屏自适应布局。
- **后端链路**：异步任务队列、SQLite 持久化、音频回放（支持 Range）、推理服务不可用时自动降级为纯声学规则（`acoustic-rules-v1`）。

## 系统架构

```
浏览器  code/voiceguard-src/（Vite + 原生 JS 多页面，文本/动效零运行时依赖）
   │  POST /api/analyze → GET /api/result/{job_id} → GET /api/stream/{file}
   ▼
API 层  FastAPI :8000（code/server/app/）
   ├─ SQLite  storage/voiceguard.db（任务、证据、帧分）
   ├─ 文件    storage/uploads/（原始上传 + 转码临时文件）
   └─ HTTP POST http://127.0.0.1:8001/infer（httpx，超时 120s；失败自动降级）
   ▼
推理服务  FastAPI :8001（code/server/inference/）
   ├─ preprocess.py   16k 单声道、能量 VAD、25ms 帧 / 10ms 帧移
   ├─ model.py → pellav3_adapter.py → models/pellav3（Pellav3，CPU）
   └─ features.py     声学证据提取
```

两个服务各自独立 venv；API 与推理通过 HTTP 解耦，推理不可用时 API 层不中断，降级为本地声学规则打分。

## 目录结构

以下为项目仓库根目录（`project`）下的内容：

```
project\
├── README.md                     
├── 一键启动.bat                  # Windows 一键启动（推理 8001 → API 8000 → 前端 5173）
├── code\
│   ├── server\                   # 后端
│   │   ├── app\                  # API 层（8000）：路由、服务、SQLite、配置与工具
│   │   ├── inference\            # 推理服务（8001）：预处理、模型、声学证据
│   │   ├── models\pellav3\       # 权重 + 网络定义 + config + 下载/校验脚本 + 许可
│   │   ├── storage\              # SQLite 数据库与上传文件（运行时生成）
│   │   ├── test\                 # pytest 用例（12 个）
│   │   ├── requirements.txt      # API 层依赖
│   │   └── README.md             # 后端说明
│   └── voiceguard-src\           # 前端源码（Vite + 原生 JS）
│       ├── index.html            # 四页面结构（首页 / 检测流程 / 能力边界 / 检测记录）
│       ├── src\                  # main.js、effects.js、styles.css
│       ├── public\               # favicon.svg、examples\ 4 条实测中英文样本
│       ├── dist\                 # npm run build 产物（静态托管目录）
│       ├── package.json / vite.config.js
│       └── README.md             # 前端说明
└── test_audio\                   # 4 条中英文真人 / 克隆测试音频
```

## 快速开始

### 环境要求

| 项 | 要求 |
|---|---|
| 操作系统 | Windows（命令按 CMD 书写；Linux/macOS 对应调整路径分隔符） |
| Python | **3.12**（两套独立 venv；torch 2.5.0 无 3.13 wheel） |
| Node.js | 18+（仅重建/开发前端需要；`dist/` 已构建好） |
| 内存 | 推荐 ≥ 16GB（推理服务加载峰值约 12GB） |
| GPU | 不需要（CPU 版 torch） |
| 磁盘 | 约 8.5GB（权重 6.18GB + 两套 venv 2.5GB） |

### 一键启动（Windows，推荐）

环境装好后，双击项目根目录的 `一键启动.bat` 即可：脚本会依次检查依赖与权重、启动推理服务（8001）、等待权重加载完成（首次约 25 秒）、启动 API（8000）与前端静态页（5173），全部就绪后自动打开浏览器 `http://127.0.0.1:5173`。已监听中的端口会跳过不重复启动；出问题会提示是哪一步。停止服务只需关闭弹出的 3 个服务窗口。

下面 1–4 步为手动启动方式，便于排查。

### 1. 安装依赖（已有 venv 可跳过）

```cmd
cd code\server
python -m venv .venv
.venv\Scripts\python.exe -m pip install -r requirements.txt

python -m venv inference\.venv
inference\.venv\Scripts\python.exe -m pip install -r inference\requirements.txt
```

权重 `code\server\models\pellav3\pellav3_detector.safetensors`（6.18GB）应已就位。缺失时重新下载并核对 sha256：

```cmd
inference\.venv\Scripts\python.exe models\pellav3\download_weights.py
```

### 2. 启动推理服务（终端 1，端口 8001）

```cmd
cd code\server
inference\.venv\Scripts\python.exe -m uvicorn inference.main:app --port 8001
```

启动后加载权重约 21–25s，`GET http://127.0.0.1:8001/health` 返回 `"loaded": true` 即就绪。

### 3. 启动 API 层（终端 2，端口 8000）

```cmd
cd code\server
.venv\Scripts\python.exe -m uvicorn app.main:app --port 8000
```

若本机设置了 `HTTP_PROXY`，本地请求会被代理拦截（推理调用失败并降级），启动前加：

```cmd
set NO_PROXY=127.0.0.1,localhost
```

### 4. 启动前端（终端 3）

```cmd
cd code\voiceguard-src
npm install
npm run dev
```

打开 http://localhost:5173 ，默认进入首页 `#/home`；导航到 `#/detect` 上传音频或点击 4 个实测样本按钮，请求直接发往 `http://localhost:8000`（不再有演示/模拟模式）。

跨机访问或指向其它后端地址时，在浏览器控制台执行：

```js
localStorage.setItem('voiceguard_api_base', 'http://<后端IP>:8000');
```

同时后端启动需加 `--host 0.0.0.0`（注意推理服务仍在同机 `127.0.0.1:8001`，API 与推理须同机部署）。

## 接口

统一返回体 `{code, message, data}`；`message` 放错误码常量，中文提示由前端映射。

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/analyze` | `multipart/form-data`，字段 `file`（兼容 `audio`）；立即返回 `{jobId, status: "pending"}` |
| GET | `/api/result/{job_id}` | 轮询结果：`pending` / `processing` / `done` / `error` |
| GET | `/api/stream/{file}` | 音频回放，支持 Range 与 `?start=&end=`（秒） |

推理服务（8001）：

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/infer` | `{"file_path": "..."}` → `{modelScore, meanLogit, windows, frames, features, modelInfo, modelVersion}` |
| GET | `/health` | `{status, model, modelVersion, loaded}` |

上传限制：时长 ≥ 3s、大小 ≤ 20MB、扩展名白名单（wav/mp3/m4a/aac/flac/ogg/amr/3gp/wma/opus 等）。

错误码：`INVALID_FORMAT`、`TOO_LARGE`、`TOO_SHORT`、`VAD_NO_SPEECH`、`MODEL_NOT_READY`、`INFER_TIMEOUT`、`INFER_ERROR`、`JOB_NOT_FOUND`。

响应示例（`/api/result` 的 `data`）：

```json
{
  "jobId": "...",
  "status": "done",
  "overallScore": 1.0,
  "modelScore": 1.0,
  "confidenceInterval": [1.0, 1.0],
  "windows": [
    {"start": 0.0, "end": 4.0, "logit": 15.7, "score": 1.0},
    {"start": 2.0, "end": 4.5, "logit": 16.2, "score": 1.0}
  ],
  "frames": [{"t": 0.0, "score": 1.0}],
  "evidence": [{"kind": "high_freq_residual", "start": 1.97, "end": 2.0, "confidence": 0.91, "humanText": "高频段存在异常残留...（实测：高频能量占比峰值 0.86，全段中位 0.31，判定线 0.50）"}],
  "explanation": {
    "engine": "pellav3",
    "formula": "风险分 = 0.8 × 模型合成概率 + 0.2 × 声学线索分（模型:声学 = 8:2，声学为手写规则、未校准）",
    "modelScore": 1.0, "modelWeight": 0.8, "modelContribution": 0.8,
    "evidenceScore": 0.91, "evidenceWeight": 0.2, "evidenceContribution": 0.182,
    "riskScore": 0.982, "modelVerdict": "fake", "threshold": 0.5,
    "level": "high", "levelText": "高风险", "thresholds": {"high": 0.7, "mid": 0.4, "modelFake": 0.5},
    "thresholdInfo": [
      {"key": "modelFake", "label": "模型判定阈值", "value": 0.5, "source": "默认决策边界：sigmoid(logit)=0.5 即 logit=0；官方脚本按 0.5 判假，本项目未校准", "calibrated": false},
      {"key": "riskLevel", "label": "风险档位（高/中）", "value": [0.7, 0.4], "source": "经验档位，无 ROC/EER 或误报-漏报成本分析支撑", "calibrated": false},
      {"key": "evidenceRules", "label": "声学线索判定线", "value": null, "source": "手写规则/自适应分位数；取最大区间置信度为声学线索分，按 0.2 权重计入风险分（规则未校准）", "calibrated": false}
    ],
    "thresholdNote": "4 条实测样本 logit 在 ±12 以外（sigmoid 饱和），阈值在 0.01~0.99 间结果相同，现有样本无法校准；需扩充测试集后按 EER 或漏检成本重定",
    "windowCount": 2, "windowAbove": 2, "peakWindow": {"start": 0.0, "end": 4.0, "score": 1.0, "logit": 15.7},
    "model": {"id": "pellav3", "name": "Pellav3", "version": "pellav3-v1", "architecture": "XLS-R 1B（波形视图）+ w2v-BERT 2.0（80 维 fbank 频谱视图）双分支", "aggregation": "逐窗输出 logit → 取平均 → sigmoid 得整段合成概率", "threshold": 0.5, "thresholdSource": "默认决策边界：sigmoid(logit)=0.5 即 logit=0；官方脚本按 0.5 判假，本项目未校准", "thresholdCalibrated": false}
  },
  "meta": {"fileHash": "...", "modelVersion": "pellav3-v1", "createdAt": "..."}
}
```

## 模型

- **名称**：Pellav3（XLS-R 1B + w2v-BERT 2.0 双视图，1.544B 参数），版本 `pellav3-v1`
- **权重**：`code/server/models/pellav3/pellav3_detector.safetensors`，6,176,734,060 字节，1647 张量
- **SHA256**：`6a721d66a0b9e1a1011193a66f245a4836dbfc036eb671cd1ff80d6e266d5a73`
- **推理协议**：16k 单声道 → 4s 窗 / 2s 步长（≤4s 单窗）→ 每窗 `view()` 标准化 → `Detector` 输出 logit(fake) → 各窗均值 → sigmoid → `p_fake`（阈值 0.5，模型默认决策边界，未校准）
- **资源**：CPU 加载约 21–25s、峰值内存约 12GB；单 4s 窗约 1.8–2s（15.7s 音频约 13s）
- **说明**：模型没有 0.1s 级帧输出；`inference/model.py` 保留官方滑窗的逐窗 logit/概率（`windows`），`frames` 按覆盖该时刻的窗均值生成（时间分辨率 = 2s 步长）；更细的定位线索由声学证据区间提供，且证据只做定位、不参与风险分
- **来源与许可**：`SpeechAntiSpoofingBenchmarks/Pellav3`（benchmark 镜像，MIT 标注）；上游 `Sadanie/pellav3-audio-deepfake-detector` 另附 Pella Community License 文本，两份文件均保存在 `models/pellav3/`（`LICENSE.source`、`LICENSE`）。学术竞赛非商用；如后续商用需重新评估
- **详细说明**：`code/server/models/README.md`

## 验证与测试

### 后端接口测试（12 用例）

```cmd
cd code\server
set NO_PROXY=127.0.0.1,localhost
.venv\Scripts\python.exe -m pytest -q
```

### 模型自检与四样本打分

```cmd
cd code\server
inference\.venv\Scripts\python.exe models\pellav3\verify_weights.py --sha256 --samples ..\..\test_audio
```

### 实测结果（2026-12-11，4 条样本）

| 样本 | 时长 | 窗数 | mean logit | p_fake | 判定 |
|---|---|---|---|---|---|
| 中文真人 | 10.25s | 5 | -17.20 | 0.0000 | 真人 ✓ |
| 中文克隆（Drama3） | 4.50s | 2 | +15.95 | 1.0000 | 合成 ✓ |
| 英文真人 | 15.72s | 7 | -18.30 | 0.0000 | 真人 ✓ |
| 英文克隆（Drama3） | 9.94s | 4 | +15.38 | 1.0000 | 合成 ✓ |

API 全链路（`/api/analyze` → `/api/result`）：风险分 = 0.8 × 模型合成概率 + 0.2 × 声学线索分（中文真人模型分 ≈0.0000、中文克隆 ≈1.0000，叠加声学线索分后风险分按 8:2 加权；需重启 8000 后端进程后生效），并返回逐窗 `windows` 与 `explanation`；冷加载约 25s，单次检测 6–12s。

更多测试分层与步骤见 `声纹守卫VoiceGuard_功能测试开展方案.md`。

## 已知局限

- **样本量很小**：仅中英文各 1 条真人 + 1 条 Drama3 克隆，不能作为误报率/漏报率指标。
- **阈值未校准**：模型阈值 0.50 只是 sigmoid 的默认决策边界（logit=0），风险档位 0.70 / 0.40 是经验值，声学判定线是手写规则；现有 4 条样本 logit 全部饱和（±12 以外），无法给出有意义的阈值校准。需要扩充测试集（真人/克隆/压缩/噪声）按 EER 或漏检成本重定，结果已在界面与报告中标注 `calibrated:false`。
- **分数高度饱和**：上述样本 logit 达 ±15–19，弱克隆/混合音频上的中间区分能力未经测试。
- **训练数据未公开**：作者无论文；榜单 EER 为集合平均，不代表能覆盖任意新克隆系统。
- **定位粒度有限**：模型逐窗评分的粒度是 4s 窗 / 2s 步长（重叠窗），只能说明"哪几段拉高了分数"，不能定位到毫秒；声学线索区间更细但非合成特异，用于辅助校正与定位。
- **声学线索权重为经验值**：有损压缩、降噪、拼接也会触发高频残差/相位跳变等线索，因此声学线索只占 0.2 权重（模型 0.8），且 8:2 比例与声学规则均未经数据校准，后续需扩充测试集重定；解释不等于因果归因——模型仍无法给出神经元级依据。
- **推理开销**：峰值内存约 12GB，仅 CPU，耗时随音频长度（窗数）线性增长；16GB 以下内存机器会很紧张。
- **降级链路**：推理服务不可用时走 `acoustic-rules-v1`（纯声学规则），仅保证链路不中断，不是有效检测器。
- **未实现话术识别**：未返回话术场景字段，界面也不再展示该维度。
- 仅支持解码后的音频输入；前端检测页的 4 个示例按钮对应 `public/examples/` 里的实测录音/克隆样本（与 `test_audio/` 同源），不是浏览器合成音频。

## 文档索引

| 文档 | 内容 |
|---|---|
| `code/server/README.md` | 后端技术栈、启动、接口、错误码 |
| `code/server/models/README.md` | Pellav3 推理口径、下载校验、实测记录、许可 |
| `code/voiceguard-src/README.md` | 前端运行、四页面结构、时间轴交互、8 种动效与降级、与后端字段映射 |
| `声纹守卫VoiceGuard_项目梳理.md` | 项目定位、端到端流程、技术链路拆解 |
| `声纹守卫VoiceGuard_前端开发手册.md` | 前端技术栈、接口契约、交互与组件实现 |
| `声纹守卫VoiceGuard_后端开发手册.md` | 后端依赖、目录、数据库、核心模块要点 |
| `声纹守卫VoiceGuard_前后端联调指南.md` | 三窗口启动、契约对齐、完整闭环步骤 |
| `声纹守卫VoiceGuard_功能测试开展方案.md` | 测试基线、L2/L3/L4 分层测试步骤 |
| `声纹守卫VoiceGuard_半决赛三日补足方案.md` | 后续迭代项 |

> 说明：`code/server/README.md`、`code/server/models/README.md`、`code/voiceguard-src/README.md` 随仓库提供；`声纹守卫VoiceGuard_*.md` 为项目过程文档，未随仓库分发，需要时另行获取。

