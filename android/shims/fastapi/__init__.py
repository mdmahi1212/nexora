"""Minimal FastAPI look-alike on Starlette — only what the NEXORA node uses (Android build, no pydantic-core)."""
from __future__ import annotations

import inspect
import json
import typing
from typing import Annotated, Any, Callable, get_args, get_origin

from pydantic import BaseModel, ValidationError, _coerce
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route, WebSocketRoute
from starlette.websockets import WebSocket, WebSocketDisconnect

__all__ = ["FastAPI", "APIRouter", "Depends", "Header", "Query", "HTTPException", "Request", "WebSocket", "WebSocketDisconnect"]


class HTTPException(Exception):
    def __init__(self, status_code: int, detail: Any = None, headers: dict | None = None):
        self.status_code, self.detail, self.headers = status_code, detail, headers
        super().__init__(detail)


class _Depends:
    def __init__(self, dep: Callable):
        self.dependency = dep


class _Header:
    def __init__(self, default: Any = None):
        self.default = default


class _Query:
    def __init__(self, default: Any = None, ge=None, le=None, gt=None, lt=None, **_):
        self.default, self.ge, self.le, self.gt, self.lt = default, ge, le, gt, lt


def Depends(dep: Callable) -> Any:  # noqa: N802
    return _Depends(dep)


def Header(default: Any = inspect.Parameter.empty, **_: Any) -> Any:  # noqa: N802
    return _Header(default)


def Query(default: Any = None, **kw: Any) -> Any:  # noqa: N802
    return _Query(default, **kw)


class _Invalid(Exception):
    def __init__(self, errs):
        self.errs = errs


def _hints(fn) -> dict:
    return typing.get_type_hints(fn, include_extras=True)


async def _solve(fn: Callable, conn, body_cache: dict) -> dict:
    sig, hints, kwargs = inspect.signature(fn), _hints(fn), {}
    for name, p in sig.parameters.items():
        ann, meta = hints.get(name, Any), None
        if get_origin(ann) is Annotated:
            ann, *extras = get_args(ann)
            meta = extras[0] if extras else None
        default = p.default
        if isinstance(default, (_Depends, _Header, _Query)):
            meta, default = default, getattr(default, "default", inspect.Parameter.empty)
        if inspect.isclass(ann) and issubclass(ann, (Request, WebSocket)):
            kwargs[name] = conn
        elif isinstance(meta, _Depends):
            sub = await _solve(meta.dependency, conn, body_cache)
            res = meta.dependency(**sub)
            kwargs[name] = await res if inspect.isawaitable(res) else res
        elif isinstance(meta, _Header):
            v = conn.headers.get(name.replace("_", "-"))
            kwargs[name] = v if v is not None else (meta.default if meta.default is not inspect.Parameter.empty else default)
        elif inspect.isclass(ann) and issubclass(ann, BaseModel):
            if "body" not in body_cache:
                raw = await conn.body()
                try:
                    body_cache["body"] = json.loads(raw) if raw else None
                except ValueError:
                    raise _Invalid([{"loc": ["body"], "msg": "invalid JSON", "type": "json_invalid"}]) from None
            try:
                kwargs[name] = ann.model_validate(body_cache["body"])
            except ValidationError as e:
                raise _Invalid([{**x, "loc": ["body", *x["loc"]]} for x in e.errors()]) from None
        elif name in conn.path_params:
            kwargs[name] = conn.path_params[name]
        else:
            raw = conn.query_params.get(name)
            if raw is None:
                if default is inspect.Parameter.empty:
                    raise _Invalid([{"loc": ["query", name], "msg": "field required", "type": "missing"}])
                kwargs[name] = default
                continue
            try:
                v = _coerce(ann, raw, ("query", name))
            except ValidationError as e:
                raise _Invalid(e.errors()) from None
            if isinstance(meta, _Query) and isinstance(v, (int, float)):
                bad = (meta.ge is not None and v < meta.ge) or (meta.le is not None and v > meta.le) or (meta.gt is not None and v <= meta.gt) or (meta.lt is not None and v >= meta.lt)
                if bad:
                    raise _Invalid([{"loc": ["query", name], "msg": "out of range", "type": "value_error"}])
            kwargs[name] = v
    return kwargs


def _to_response(res: Any) -> Response:
    if isinstance(res, Response):
        return res
    return JSONResponse(_jsonable(res))


def _jsonable(v):
    if isinstance(v, BaseModel):
        return v.model_dump(mode="json")
    if isinstance(v, dict):
        return {k: _jsonable(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [_jsonable(x) for x in v]
    return v


class FastAPI(Starlette):
    def __init__(self, title: str = "", lifespan=None, **_: Any):
        super().__init__(lifespan=lifespan)
        self.title = title
        self.add_exception_handler(HTTPException, self._http_exc)

    @staticmethod
    async def _http_exc(request, exc: HTTPException):
        return JSONResponse({"detail": exc.detail}, status_code=exc.status_code, headers=exc.headers)

    def _route(self, path: str, methods: list[str]):
        def deco(fn):
            async def endpoint(request: Request):
                try:
                    kwargs = await _solve(fn, request, {})
                except _Invalid as e:
                    return JSONResponse({"detail": e.errs}, status_code=422)
                except HTTPException as e:
                    return await self._http_exc(request, e)
                try:
                    res = fn(**kwargs)
                    if inspect.isawaitable(res):
                        res = await res
                except HTTPException as e:
                    return await self._http_exc(request, e)
                return _to_response(res)

            self.router.routes.append(Route(path, endpoint, methods=methods))
            return fn
        return deco

    def get(self, path: str, **_: Any):
        return self._route(path, ["GET"])

    def post(self, path: str, **_: Any):
        return self._route(path, ["POST"])

    def delete(self, path: str, **_: Any):
        return self._route(path, ["DELETE"])

    def put(self, path: str, **_: Any):
        return self._route(path, ["PUT"])

    def websocket(self, path: str, **_: Any):
        def deco(fn):
            async def endpoint(ws: WebSocket):
                kwargs = await _solve(fn, ws, {})
                await fn(**kwargs)

            self.router.routes.append(WebSocketRoute(path, endpoint))
            return fn
        return deco

    def include_router(self, router: "APIRouter", prefix: str = "", **_: Any) -> None:
        for kind, path, methods, fn in router._defs:
            full = prefix + router.prefix + path
            if kind == "ws":
                self.websocket(full)(fn)
            else:
                self._route(full, methods)(fn)


class APIRouter:
    """Records routes; FastAPI.include_router() registers them on the app (with the prefix) in order."""

    def __init__(self, prefix: str = "", **_: Any):
        self.prefix = prefix
        self._defs: list[tuple[str, str, list[str], Callable]] = []

    def _add(self, kind: str, path: str, methods: list[str]):
        def deco(fn):
            self._defs.append((kind, path, methods, fn))
            return fn
        return deco

    def get(self, path: str, **_: Any):
        return self._add("http", path, ["GET"])

    def post(self, path: str, **_: Any):
        return self._add("http", path, ["POST"])

    def delete(self, path: str, **_: Any):
        return self._add("http", path, ["DELETE"])

    def put(self, path: str, **_: Any):
        return self._add("http", path, ["PUT"])

    def websocket(self, path: str, **_: Any):
        return self._add("ws", path, [])
