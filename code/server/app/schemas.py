from pydantic import BaseModel
from typing import Literal, Optional


class ApiResult(BaseModel):
    code: int
    message: str
    data: dict | list | None


class AnalyzeData(BaseModel):
    jobId: str
    status: Literal["pending", "processing", "done", "error"]


class Evidence(BaseModel):
    kind: Literal["high_freq_residual", "silence_stats",
                  "phase_discontinuity", "spectral_artifact"]
    start: float
    end: float
    confidence: float
    humanText: str


class ResultMeta(BaseModel):
    fileHash: str
    modelVersion: str
    createdAt: str


class ResultData(BaseModel):
    jobId: str
    status: Literal["pending", "processing", "done", "error"]
    overallScore: Optional[float] = None
    confidenceInterval: Optional[tuple[float, float]] = None
    frames: Optional[list[dict]] = None
    evidence: Optional[list[Evidence]] = None
    meta: Optional[ResultMeta] = None
    errorCode: Optional[str] = None
    errorMessage: Optional[str] = None