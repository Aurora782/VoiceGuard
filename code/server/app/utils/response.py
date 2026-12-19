"""统一返回体（手册 5.1）。

纪律：所有接口返回值只允许经过 ok() / fail()，禁止裸 res.json()/裸 dict。
message 字段放错误码常量，中文提示由前端映射（联调指南 2.3）。
"""

from typing import Any


def ok(data: Any = None, message: str = "success") -> dict:
    return {"code": 200, "message": message, "data": data}


def fail(code: int, message: str) -> dict:
    return {"code": code, "message": message, "data": None}
