from pathlib import Path

# ---------- 路径 ----------
BASE_DIR = Path(__file__).resolve().parents[1]          # server/
UPLOAD_DIR = BASE_DIR / "storage" / "uploads"
DB_PATH = BASE_DIR / "storage" / "voiceguard.db"

# ---------- 上传限制 ----------
MAX_SIZE_MB = 20
MAX_SIZE_BYTES = MAX_SIZE_MB * 1024 * 1024

# 双通道校验：MIME 白名单 + 扩展名白名单（浏览器给的 content-type 不可靠）
ALLOWED_MIME = {
    "audio/wav", "audio/x-wav", "audio/wave",
    "audio/mpeg", "audio/mp3",
    "audio/mp4", "audio/x-m4a", "audio/m4a", "video/mp4",
    "audio/aac", "audio/flac", "audio/x-flac", "audio/ogg",
    "audio/amr", "audio/3gpp", "audio/x-wma",
}
ALLOWED_EXT = {
    ".wav", ".mp3", ".m4a", ".aac", ".flac", ".ogg",
    ".amr", ".3gp", ".wma", ".opus",
}
MIN_DURATION_SEC = 3

# ---------- 转码 ----------
# soundfile 解不了的格式（m4a/aac/amr...）用 PyAV 统一转成 16k 单声道 WAV 再分析
TRANSCODE_TARGET_SR = 16000

# ---------- 推理服务 ----------
INFER_URL = "http://127.0.0.1:8001/infer"
INFER_TIMEOUT = 120         # 秒（Pellav3 CPU 推理：长音频按 4s 窗/2s 步长逐窗计算）
MODEL_VERSION = "pellav3-v1"   # 与 inference/model.py 保持一致

# ---------- 判定口径 ----------
# 风险分 = 0.8 × 模型合成概率 + 0.2 × 声学线索分（模型:声学 = 8:2）。
# 模型仍是主证据；声学线索分取各声学区间置信度最大值，作为辅助校正项参与风险分，
# 避免 1.0/0.0 的极端口径。声学规则为手写经验规则（有损压缩/降噪同样会触发），
# 0.2 权重是产品经验值而非学习/校准结果，需后续自建测试集校准。
MODEL_WEIGHT = 0.8
FEATURE_WEIGHT = 0.2

# ---------- 阈值与来源（界面/报告逐条展示，不把经验值说成校准值） ----------
# 0.5 是模型自身的默认决策边界：输出 logit 过 sigmoid，0.5 ↔ logit=0（等概率）。
# 不是本项目在样本上调出来的；现有 4 条样本 logit 全落在 ±12 以外（sigmoid 饱和），
# 阈值取 0.01~0.99 结果都不变，因此当前数据量下也无法校准。
MODEL_FAKE_THRESHOLD = 0.5        # 模型输出 >= 0.5 判为合成倾向（默认边界，未校准）
# 风险档位同样尚未校准：按"高风险提示回拨核实 / 中风险提醒存疑"的产品语义取经验值，
# 无 ROC/EER 或误报-漏报成本曲线支撑，后续需自建测试集（真人/克隆/压缩/噪声）后重定。
RISK_HIGH_THRESHOLD = 0.7         # 风险分 >= 0.7 高风险（经验档位）
RISK_MID_THRESHOLD = 0.4          # 风险分 >= 0.4 中风险（经验档位）

THRESHOLD_INFO = [
    {
        "key": "modelFake",
        "label": "模型判定阈值",
        "value": MODEL_FAKE_THRESHOLD,
        "source": "模型默认决策边界：sigmoid(logit)=0.5 即 logit=0；官方参考脚本直接以 0.5 判假，本项目未再训练、也未用自有样本校准",
        "calibrated": False,
    },
    {
        "key": "riskLevel",
        "label": "风险档位（高/中）",
        "value": [RISK_HIGH_THRESHOLD, RISK_MID_THRESHOLD],
        "source": "经验档位：仅按界面三档语义取整设定，无 ROC/EER 或误报-漏报成本分析支撑",
        "calibrated": False,
    },
    {
        "key": "evidenceRules",
        "label": "声学线索判定线",
        "value": None,
        "source": "手写规则/自适应分位数（高频能量中位×1.8 且≥p85、相位跳变 1.5 rad、静音占比 35%、频谱自相关 0.55/≥p90）；取最大区间置信度作声学线索分，按 0.2 权重计入风险分（规则未校准）",
        "calibrated": False,
    },
]
EXPLANATION_CAVEAT = (
    "深度模型输出的是统计概率，无法给出神经元级归因；"
    "本页展示可复核的依据链：音频 → 滑窗逐窗评分（权重 0.8）+ 声学线索分（权重 0.2）→ 聚合分 → 风险档位；"
    "声学规则为手写经验规则，同时用于定位可疑片段与人工复核。"
)

# ---------- 降级方案：纯声学规则打分 ----------
FALLBACK_MODEL_VERSION = "acoustic-rules-v1"
FALLBACK = {
    "sample_rate": 16000,
    "frame_sec": 0.1,
    "high_band_hz": 6000.0,
    "hf_scale": 0.5,          # 高频能量占比 → 0~1 分数的归一化基准
    "silence_rms": 0.01,
    "silence_ratio_warn": 0.35,
}

# ---------- 证据话术（humanText） ----------
EVIDENCE_TEXT = {
    "high_freq_residual": "高频段存在异常残留，与自然语音的频谱衰减不符",
    "silence_stats": "静音段占比与自然语音的停顿分布不符",
    "phase_discontinuity": "相邻帧相位出现跳变，可能是拼接点",
    "spectral_artifact": "频谱中存在周期性伪影",
}

# ---------- 并发控制 ----------
MAX_CONCURRENT = 4

# ---------- 清理 TTL ----------
CLEANUP_INTERVAL_SEC = 300      # 每5分钟检查一次
STALE_TTL_SEC = 3600            # 1小时

# ---------- 错误码常量 ----------
ERROR_CODES = {
    "INVALID_FORMAT": "文件格式不支持",
    "TOO_LARGE": "文件超过20MB限制",
    "TOO_SHORT": "音频时长不足3秒",
    "VAD_NO_SPEECH": "未检测到有效人声",
    "MODEL_NOT_READY": "推理服务未就绪",
    "INFER_TIMEOUT": "推理超时",
    "INFER_ERROR": "推理服务内部错误",
    "JOB_NOT_FOUND": "任务不存在",
    "FILE_NOT_FOUND": "文件不存在",
}