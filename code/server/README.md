# 声纹守卫 VoiceGuard · 后端

音频深度伪造（合成语音）检测服务。双进程结构：**API 层（8000）** 负责上传、任务、查询、回放与持久化；**推理服务（8001）** 负责预处理、模型推理与可解释特征。两侧通过 HTTP 解耦，推理不可用时 API 层自动降级为纯声学规则打分。

> 设计说明与逐模块要点见《声纹守卫 VoiceGuard · 后端开发手册》；开发过程中的问题留档见同目录外的《问题日志》。

## 技术栈

| 层 | 选型 |
|---|---|
| Web | FastAPI 0.115 + uvicorn 0.32（Python 3.12） |
| 数据库 | SQLite（标准库 `sqlite3`，单文件 `storage/voiceguard.db`） |
| 解码 | `soundfile`（libsndfile）+ `av`（PyAV，内置 FFmpeg）兜底转码 |
| 模型 | `Pellav3`（XLS-R 1B + w2v-BERT 2.0 双视图，`pellav3-v1`，6.18GB 本地权重，MIT） |

## 快速启动

两个服务各自独立 venv（依赖隔离）：

```cmd
:: 1. API 层
cd code\server
python -m venv .venv
.venv\Scripts\python.exe -m pip install -r requirements.txt
.venv\Scripts\python.exe -m uvicorn app.main:app --port 8000

:: 2. 推理服务（另开一个终端）
cd code\server
python -m venv inference\.venv
inference\.venv\Scripts\python.exe -m pip install -r inference\requirements.txt
inference\.venv\Scripts\python.exe -m uvicorn inference.main:app --port 8001
```

首次启动推理服务会加载本地权重 `models/pellav3/pellav3_detector.safetensors`（约 6.18GB fp32，Pellav3，MIT 许可；加载约 25s，峰值内存约 12GB）。依赖 `torchaudio==2.5.0`（w2v-BERT 分支的 kaldi fbank）与 `scipy`。可用环境变量 `VG_MODEL_WEIGHTS` 覆盖权重路径；权重缺失或加载失败时 `/health` 的 `loaded` 为 `false`，推理请求返回 `MODEL_NOT_READY`（API 层自动降级为声学规则）。

准备就绪的信号：`GET http://127.0.0.1:8001/health` 返回 `{"loaded": true}`。

## 接口

三个接口，返回体统一为 `{code, message, data}`。**`message` 里放错误码常量**，中文提示由前端映射。

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/analyze` | `multipart/form-data`，字段 `file`（兼容 `audio`）；立即返回 `jobId` |
| GET | `/api/result/{job_id}` | 轮询结果：`pending` / `processing` / `done` / `error` |
| GET | `/api/stream/{file}` | 音频回放，支持 `Range` 头与 `?start=&end=`（秒） |

示例：

```bash
curl -F "file=@sample.wav" http://127.0.0.1:8000/api/analyze
# {"code":200,"message":"success","data":{"jobId":"...","status":"pending"}}

curl http://127.0.0.1:8000/api/result/<jobId>
# {"code":200,"data":{"jobId":"...","status":"done","overallScore":1.0,
#  "modelScore":1.0,"confidenceInterval":[1.0,1.0],
#  "windows":[{"start":0.0,"end":4.0,"logit":15.7,"score":1.0},...],
#  "frames":[{"t":0.0,"score":1.0},...],
#  "evidence":[{"kind":"high_freq_residual","start":1.97,"end":2.0,
#               "confidence":0.91,"humanText":"高频段存在异常残留...（实测：...）"}],
#  "explanation":{"engine":"pellav3","formula":"风险分 = 0.8 × 模型合成概率 + 0.2 × 声学线索分（模型:声学 = 8:2）...",
#                 "modelScore":1.0,"modelWeight":0.8,"evidenceWeight":0.2,"riskScore":0.8,"level":"high",
#                 "peakWindow":{...},"model":{"name":"Pellav3","architecture":"...","threshold":0.5}},
#  "meta":{"fileHash":"53d9...","modelVersion":"pellav3-v1",
#          "createdAt":"2026-12-09T01:22:29+00:00"}}}

curl -H "Range: bytes=0-1023" http://127.0.0.1:8000/api/stream/<jobId>.wav
curl "http://127.0.0.1:8000/api/stream/<jobId>.wav?start=1.2&end=2.8"
```

## 支持格式

| 格式 | 路径 |
|---|---|
| WAV / MP3 / FLAC / OGG / AIFF | `soundfile` 直接解码 |
| M4A / AAC / 3GP / WMA / AMR | PyAV 转码为 16k 单声道 WAV 后分析 |

限制：单文件 ≤ 20MB、时长 ≥ 3 秒、需含有效人声（否则 `VAD_NO_SPEECH`）。

## 错误码

| 错误码 | 含义 |
|---|---|
| `INVALID_FORMAT` | 格式不支持 / 无法解码 |
| `TOO_LARGE` | 超过 20MB |
| `TOO_SHORT` | 时长不足 3 秒 |
| `VAD_NO_SPEECH` | 未检测到有效语音段 |
| `MODEL_NOT_READY` | 推理服务模型未加载 |
| `INFER_TIMEOUT` | 推理超时 |
| `INFER_ERROR` | 推理内部错误 |
| `JOB_NOT_FOUND` | 任务不存在 |
| `FILE_NOT_FOUND` | 回放文件不存在 |
| `RANGE_NOT_SATISFIABLE` | Range 越界（416） |

## 测试

```cmd
.venv\Scripts\python.exe -m pytest          :: 12 个用例
```

覆盖：上传→完成、非法格式、过短、m4a 转码、flac、octet-stream、DB 回退重建、TTL 清理、Range 206/416、路径穿越、时间切段。

## 配置

所有阈值、权重、版本号集中在 `app/config.py`：上传限制、`MODEL_VERSION`、判定权重（`MODEL_WEIGHT=0.8` / `FEATURE_WEIGHT=0.2`，模型:声学 = 8:2，模型为主、声学线索分取最大区间置信度辅助校正）、风险档位阈值、`THRESHOLD_INFO`（阈值来源与 `calibrated` 标记，原样进 `explanation.thresholdInfo`）、`MAX_CONCURRENT`、清理 TTL、降级打分参数（`FALLBACK`）、证据话术（`EVIDENCE_TEXT`）。

### 阈值从哪来（`explanation.thresholdInfo` / `thresholdNote`）

| 阈值 | 值 | 来源 | 已校准 |
|---|---|---|---|
| 模型判定 | 0.50 | Pellav3 输出的 `logit` 过 `sigmoid`，0.5 ↔ `logit=0`（默认决策边界）；官方参考脚本直接以 0.5 判假；本项目未训练、未调参 | 否 |
| 风险档位 | 0.70 / 0.40 | 经验档位（界面红/黄/绿三档语义），无 ROC/EER 或误报-漏报成本分析 | 否 |
| 声学线索判定线 | 见 `inference/features.py` | 手写规则 + 自适应分位数（高频中位×1.8 且 ≥p85、相位 1.5 rad、静音 35%、自相关 0.55/≥p90），取最大区间置信度为声学线索分，按 0.2 权重计入风险分（权重与规则均未校准） | 否 |

模型阈值为什么目前也无法校准：4 条实测样本的逐窗 logit 在 ±12 以外，sigmoid 已饱和为 0.0000 / 1.0000，阈值在 0.01~0.99 间取任何值结果都相同。需扩充测试集（真人 / 克隆 / 压缩 / 噪声）后按 EER 或漏检成本重定。`/api/result` 的 `explanation.thresholdNote` 会原样返回这段说明。

## 局限说明（重要）

**本项目为原型验证，指标不构成产品级结论。**

1. **模型为第三方预训练权重，未做再训练**：`Pellav3` 输出整段 fake 概率（4s 窗 / 2s 步长，各窗 logit 平均后 sigmoid，阈值 0.5 为默认决策边界、未校准）。4 条样本实测：中文真人 0.0000、中文克隆 1.0000、英文真人 0.0000、英文克隆 1.0000；logit 高度饱和（±15~19）。训练数据未公开（无论文），样本量小，指标不构成产品级结论
2. **风险分为 8:2 加权**：`MODEL_WEIGHT=0.8`、`FEATURE_WEIGHT=0.2`（模型:声学 = 8:2）。模型仍是主证据；声学线索分取最大区间置信度，按 0.2 权重辅助校正，避免 1.0/0.0 的极端口径。声学规则为手写经验规则（有损压缩/降噪也会触发），0.2 的权重同样是产品经验值而非学习/校准结果；旧版 0.7/0.3 加权会让真人因 mp3 高频残差被明显抬高，故未采用。`FALLBACK.hf_scale=0.5` 等降级参数仍未在自建测试集上校准
3. **可解释性边界**：模型侧给出滑窗逐窗 logit/概率（4s 窗 / 2s 步长）与代入算式，属于"可复核的行为证据"；深度模型本身无法给出神经元级归因，声学线索也非合成特异
3. **中文语音仅小样本验证**：中文真人 1 条 / 中文克隆 1 条判对；误报率/漏报率仍待扩充样本校准
4. **推理资源**：CPU 单窗约 1.8~2s，长音频按 4s 窗 / 2s 步长逐窗计算（15s 音频约 7 窗 ~13s）；权重加载约 25s、峰值内存约 12GB；与耗时相关的 `INFER_TIMEOUT` 已调到 120s
4. **可解释特征是线索而非判据**：有损压缩、网络传输、降噪都会造成类似异常（手册 4.4 已警示）
5. **压缩格式的区间回放为估算**：`?start=&end=` 按平均码率换算，wav 精确、mp3/m4a 有误差
6. **单进程假设**：内存任务队列与 SQLite 单写者模型，多副本部署不适用
7. **置信区间参考价值有限**：分数分布集中后才具备区分度
