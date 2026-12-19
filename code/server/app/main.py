"""API 层入口（端口 8000）：中间件、路由挂载、生命周期（手册 1.2）。"""

import asyncio
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.exceptions import HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.config import DB_PATH, UPLOAD_DIR
from app.db.init import init_db
from app.routers import analyze, result, stream
from app.utils.cleanup import cleanup_loop
from app.utils.response import fail

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    # startup
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    init_db(str(DB_PATH))
    logger.info("Database initialized at %s", DB_PATH)

    cleanup_task = asyncio.create_task(cleanup_loop())
    logger.info("Background cleanup task started")

    yield

    # shutdown
    cleanup_task.cancel()
    logger.info("Server shutting down")


app = FastAPI(title="VoiceGuard API", version="2.0", lifespan=lifespan)

# CORS – 允许前端本地开发
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# 挂载路由器
app.include_router(analyze.router)
app.include_router(result.router)
app.include_router(stream.router)


# 统一异常处理器：将 HTTPException 转为 {code, message, data: null}
@app.exception_handler(HTTPException)
async def http_exception_handler(request: Request, exc: HTTPException):
    return JSONResponse(status_code=exc.status_code, content=fail(exc.status_code, exc.detail))


# 兜底异常处理器
@app.exception_handler(Exception)
async def generic_exception_handler(request: Request, exc: Exception):
    logger.error("Unhandled exception: %s", exc, exc_info=True)
    return JSONResponse(status_code=500, content=fail(500, "INTERNAL_SERVER_ERROR"))
