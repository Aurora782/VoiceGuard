# 模型说明

## 当前使用的模型

- **模型**：`Pellav3`（双视图反欺骗检测器：XLS-R 1B 波形分支 + w2v-BERT 2.0 log-mel 分支，1.544B 参数）
- **版本号**：`pellav3-v1`（写入 `app/config.py` 与 `inference/model.py`）
- **来源**：<https://huggingface.co/SpeechAntiSpoofingBenchmarks/Pellav3>（benchmark 组织按作者 `Sadanie/pellav3-audio-deepfake-detector` 推理脚本封装，**MIT** 许可）
  - 上游仓库为 gated（需申请访问），此处使用 benchmark 镜像仓库的转换权重（`pellav3_detector.safetensors`，1647 张量，与原 `.pt` 逐值一致）
  - 权重 SHA256：`6a721d66a0b9e1a1011193a66f245a4836dbfc036eb671cd1ff80d6e266d5a73`（已校验）
- **权重文件**：`models/pellav3/pellav3_detector.safetensors`（6,176,734,060 字节，约 6.18GB fp32，**不入 git**）
- **配套文件**：`models/pellav3/pellav3_net.py`（官方参考实现，未改）、`xlsr1b_config.json`、`w2vbert2_config.json`
- **推理设备**：CPU（torch 2.5.0+cpu）：权重加载约 25s（峰值内存约 12GB），单个 4s 窗推理约 1.8~2s

## 推理口径（与官方 `pellav3_infer.py` / benchmark 封装一致）

1. 16k 单声道重采样（服务内走 `inference/preprocess.py`）
2. `windows()` 切窗：≤4s 单窗；更长音频按 **4s 窗、2s 步长** 网格，末窗贴齐音频结尾
3. 每窗 `view()`：去均值 → 20Hz 二阶 Butterworth 高通（`sosfiltfilt`）→ 居中裁到 4s → 响度归一到 -23 LUFS（pyloudnorm 语义，±40dB 截断）→ 裁到 [-1,1] → 补零到 64000 采样
4. 每窗过 `Detector`：XLS-R 1B（49 层隐状态 softmax 加权混合 → Linear 1280→256 + 2×Res2）与 w2v-BERT 2.0（80-bin kaldi fbank，25 状态混合 → Linear 1024→256 + 2×Res2）逐帧拼接 512 维 → 2×Res2 → attentive statistics pooling → `Linear(1024,1)` = **logit(fake)**
5. 各窗 logit 取平均 → `sigmoid` 得 `p_fake`（官方阈值 0.5；`score = -logit(fake)`，越大越真人）

### 阈值来源与校准状态

- **0.5 是模型自身的默认决策边界，不是本项目在样本上调出来的**：`Detector` 输出二分类的 `logit(fake)`，过 `sigmoid` 后 0.5 恰好对应 `logit=0`（真假等概率）。官方参考脚本直接以 0.5 判假，本项目沿用该默认值，未再训练、未做阈值搜索。
- **为什么现有 4 条样本无法校准**：实测各窗 logit 在 ±12~20 之间，`sigmoid` 已饱和成 0.0000 / 1.0000；阈值在 0.01~0.99 间取任何值，4 条样本的判定结果都不变，没有可优化的分界点。
- **后续怎么定**：需要自建测试集（真人 / 不同 TTS 与克隆 / 有损压缩 / 噪声），收集全部逐窗 logit 后画 ROC / 计算 EER，再结合"漏检比误报更严重"的成本不对称选阈值（通常低于 0.5）。在此之前界面和报告一律标注 `calibrated:false`。
- 风险档位 `0.70 / 0.40` 与声学线索判定线同样未校准：前者是经验值，后者是手写规则 / 自适应分位数。

> 注意：`pellav3_net.py` 的 `Detector` 默认 `batch_invariant=True`（对 B=1 无影响，等于官方单条打分）。

模型只有整段输出、没有帧级分数：`inference/model.py` 将整段 fake 概率按 0.1s 步长铺平为时间轴 `frames`；
定位线索由 `inference/features.py` 的证据区间提供。适配器见 `inference/pellav3_adapter.py`。

## 依赖

`inference/requirements.txt` 需包含：`torch==2.5.0`、`transformers==4.46.0`（已验证可构建 `Wav2Vec2Model` / `Wav2Vec2BertModel` 并与官方数值一致加载）、
`safetensors==0.8.0`、`torchaudio==2.5.0`（w2v-BERT 分支 `torchaudio.compliance.kaldi.fbank`）、`scipy==1.17.1`（高通/响度滤波）。

## 获取权重

权重已放在 `models/pellav3/pellav3_detector.safetensors`。缺失时两种方式：

```cmd
:: 推荐：并行分块 + 断点续传 + 下载后 sha256 校验（同目录 download_weights.py）
inference\.venv\Scripts\python.exe models\pellav3\download_weights.py

:: 或单连接
curl -L -C - -o models\pellav3\pellav3_detector.safetensors https://hf-mirror.com/SpeechAntiSpoofingBenchmarks/Pellav3/resolve/main/pellav3_detector.safetensors
```

下载后自检（`--sha256` 核对 SHA256；`--samples` 对目录内音频逐条打分，口径与线上一致）：

```cmd
inference\.venv\Scripts\python.exe models\pellav3\verify_weights.py --sha256 --samples ..\..\..\test_audio
```

也可用环境变量 `VG_MODEL_WEIGHTS` 指向其它路径。

## 许可

- 模型卡声明 **MIT**：见 `models/pellav3/LICENSE.source`（benchmark 镜像补的 MIT 文本，覆盖 `pellav3_net.py` 与权重）
- 上游另附一份 **Pella Community License** 文本：见 `models/pellav3/LICENSE`（个人、研究、年收入 < 500 万美元公司免费；超过需商业许可）
- 本项目为学术竞赛非商用；署名时按上游仓库标注来源，后续如商用需重新评估许可

## 实测记录

### 独立验证（官方 `pellav3_net.py` 未改 + 官方 `windows()`，2026-12-19）

| 样本 | 时长 | 窗数 | 各窗 logit | mean logit | p_fake | 判定（0.5） |
|---|---|---|---|---|---|---|
| 中文真人 | 10.25s | 5 | -18.93 / -18.46 / -15.73 / -12.84 / -20.04 | -17.20 | 0.0000 | 真人 ✓ |
| 中文克隆（Drama3） | 4.50s | 2 | +16.07 / +15.83 | +15.95 | 1.0000 | 合成 ✓ |
| 英文真人 | 15.72s | 7 | -19.31 / -17.86 / -18.86 / -18.91 / -16.41 / -18.11 / -18.68 | -18.30 | 0.0000 | 真人 ✓ |
| 英文克隆（Drama3） | 9.94s | 4 | +13.06 / +14.13 / +15.85 / +18.49 | +15.38 | 1.0000 | 合成 ✓ |

加载校验：`strict=True`，1647 张量全部匹配，`missing=0`、`unexpected=0`。

### 接入服务后走 API 全链路（`/api/analyze` → `/api/result`，2026-12-19）

| 样本 | 模型分（p_fake） | 风险分（= 模型分） | 置信区间 | 窗数 | 上传→完成 |
|---|---|---|---|---|---|
| 中文真人 | 0.0000 | 0.0000 | [0.0, 0.0] | 5 | 约 12s |
| 中文克隆 | 1.0000 | 1.0000 | [1.0, 1.0] | 2 | 约 6s |

（风险分 = 模型合成概率，声学线索权重 0 仅做定位；`/api/result` 同时返回逐窗 `windows` 与 `explanation`；推理服务冷加载约 25s。旧 0.7/0.3 口径下中文真人曾为 0.3，已废弃。）

## 局限说明

- **训练数据未公开**：作者无论文、模型卡未描述训练集；benchmark 实测榜单：ADD2023 track12（中文）EER 3.79%、InTheWild 1%、ASVspoof2021 DF 0.55%、CFAD 9.72%、CVoiceFake 5.19%——榜单为集合平均，不等于能覆盖任意新克隆系统
- **分数高度饱和**：上文 4 条样本 logit 达 ±15~19（sigmoid 后为 0.0000/1.0000），简单样本上无中间过渡；混合/弱克隆音频的实际分辨率待更多样本测
- **本次仅 4 条样本**：中文/英文各 1 真 1 假，不能作为误报率/漏报率指标；上线前需扩充测试集
- **资源占用**：6.2GB fp32 权重，加载峰值内存约 12GB；CPU 按窗逐个推理，长音频耗时随窗数线性增长
- **上游仓库 gated**：`Sadanie/pellav3-audio-deepfake-detector` 需在 HF 申请访问；本仓库使用 benchmark 镜像（MIT 标注）
- 仅支持 16k 单声道输入（其余采样率在 `preprocess.load_mono` 重采样）

## 上一版模型（已移除）

`XLS-R-1B-AntiDeepfake`（`xls-r-1b-antideepfake-v1`，CC BY-NC-SA 4.0）：实测中文/英文 Drama3 克隆均漏检（中文 0.0004 / 英文 0.1963~0.2975），已从 `inference/model.py` 切换为 Pellav3。
其权重（约 3.6GB）与适配器 `inference/antideepfake_adapter.py` 已删除，不再保留回退路径。
