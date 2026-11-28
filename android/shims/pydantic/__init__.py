"""Minimal pure-Python subset of pydantic v2 used by the NEXORA node (Android build)."""
from __future__ import annotations

import enum
import inspect
import json
import sys
import types
import typing
import uuid
from typing import Any, Literal, Union, get_args, get_origin

__all__ = ["BaseModel", "ConfigDict", "Field", "ValidationError", "field_validator"]
_MISSING = object()


class ValidationError(ValueError):
    def __init__(self, errs: list[dict]):
        self._errs = errs
        super().__init__("; ".join(f"{'.'.join(map(str, e['loc']))}: {e['msg']}" for e in errs))

    def error_count(self) -> int:
        return len(self._errs)

    def errors(self, **_: Any) -> list[dict]:
        return self._errs


def ConfigDict(**kw: Any) -> dict:  # noqa: N802
    return dict(kw)


class FieldInfo:
    def __init__(self, default=_MISSING, default_factory=None, min_length=None, max_length=None, ge=None, le=None, gt=None, lt=None, **_):
        self.default, self.default_factory = default, default_factory
        self.min_length, self.max_length, self.ge, self.le, self.gt, self.lt = min_length, max_length, ge, le, gt, lt


def Field(default=_MISSING, **kw: Any) -> Any:  # noqa: N802
    if default is ...:
        default = _MISSING
    return FieldInfo(default, **kw)


def field_validator(*names: str, **_: Any):
    def deco(fn):
        f = fn.__func__ if isinstance(fn, classmethod) else fn
        f.__validates__ = names
        return classmethod(f)
    return deco


def _is_union(tp) -> bool:
    return get_origin(tp) is Union or (hasattr(types, "UnionType") and isinstance(tp, types.UnionType))


def _coerce(tp, v, loc):
    if tp is Any or tp is object:
        return v
    if _is_union(tp):
        args = get_args(tp)
        if v is None and type(None) in args:
            return None
        last = None
        for a in args:
            if a is type(None):
                continue
            try:
                return _coerce(a, v, loc)
            except ValidationError as e:
                last = e
        raise last or ValidationError([{"loc": loc, "msg": "invalid value", "type": "value_error"}])
    origin = get_origin(tp)
    if origin is Literal:
        if v in get_args(tp):
            return v
        raise ValidationError([{"loc": loc, "msg": f"must be one of {get_args(tp)}", "type": "literal_error"}])
    if origin in (list, typing.List):
        if not isinstance(v, (list, tuple)):
            raise ValidationError([{"loc": loc, "msg": "must be a list", "type": "list_type"}])
        (it,) = get_args(tp) or (Any,)
        return [_coerce(it, x, loc + (i,)) for i, x in enumerate(v)]
    if origin in (dict, typing.Dict):
        if not isinstance(v, dict):
            raise ValidationError([{"loc": loc, "msg": "must be an object", "type": "dict_type"}])
        return dict(v)
    if isinstance(tp, type):
        if issubclass(tp, BaseModel):
            return v if isinstance(v, tp) else tp.model_validate(v)
        if issubclass(tp, enum.Enum):
            try:
                return tp(v)
            except ValueError:
                raise ValidationError([{"loc": loc, "msg": "invalid enum value", "type": "enum"}]) from None
        if tp is uuid.UUID:
            try:
                return v if isinstance(v, uuid.UUID) else uuid.UUID(str(v))
            except ValueError:
                raise ValidationError([{"loc": loc, "msg": "invalid uuid", "type": "uuid_parsing"}]) from None
        if tp is bool:
            if isinstance(v, bool):
                return v
            if isinstance(v, str) and v.lower() in ("true", "1", "yes", "on", "false", "0", "no", "off"):
                return v.lower() in ("true", "1", "yes", "on")
            if v in (0, 1):
                return bool(v)
        elif tp is int:
            if isinstance(v, int) and not isinstance(v, bool):
                return v
            if isinstance(v, float) and v.is_integer():
                return int(v)
            if isinstance(v, str):
                try:
                    return int(v)
                except ValueError:
                    pass
        elif tp is float:
            if isinstance(v, (int, float)) and not isinstance(v, bool):
                return float(v)
            if isinstance(v, str):
                try:
                    return float(v)
                except ValueError:
                    pass
        elif tp is str:
            if isinstance(v, str):
                return v
        elif isinstance(v, tp):
            return v
        raise ValidationError([{"loc": loc, "msg": f"expected {tp.__name__}", "type": "type_error"}])
    return v


def _check(fi: FieldInfo, v, loc):
    if v is None:
        return
    errs = []
    if hasattr(v, "__len__") and not isinstance(v, (int, float)):
        if fi.min_length is not None and len(v) < fi.min_length:
            errs.append(f"length must be >= {fi.min_length}")
        if fi.max_length is not None and len(v) > fi.max_length:
            errs.append(f"length must be <= {fi.max_length}")
    if isinstance(v, (int, float)):
        if fi.ge is not None and v < fi.ge:
            errs.append(f"must be >= {fi.ge}")
        if fi.le is not None and v > fi.le:
            errs.append(f"must be <= {fi.le}")
        if fi.gt is not None and v <= fi.gt:
            errs.append(f"must be > {fi.gt}")
        if fi.lt is not None and v >= fi.lt:
            errs.append(f"must be < {fi.lt}")
    if errs:
        raise ValidationError([{"loc": loc, "msg": m, "type": "value_error"} for m in errs])


def _dump(v, mode):
    if isinstance(v, BaseModel):
        return v.model_dump(mode=mode)
    if mode == "json":
        if isinstance(v, enum.Enum):
            return v.value
        if isinstance(v, uuid.UUID):
            return str(v)
    if isinstance(v, list):
        return [_dump(x, mode) for x in v]
    if isinstance(v, dict):
        return {k: _dump(x, mode) for k, x in v.items()}
    return v


class BaseModel:
    model_config: dict = {}
    __fields__: dict = {}
    __validators__: dict = {}

    def __init_subclass__(cls, **kw):
        super().__init_subclass__(**kw)
        cls.__resolved__ = False

    @classmethod
    def _resolve(cls):
        if cls.__dict__.get("__resolved__"):
            return
        mod = sys.modules.get(cls.__module__)
        fields, vals = {}, {}
        for klass in reversed(cls.__mro__):
            if klass is BaseModel or not issubclass(klass, BaseModel):
                continue
            hints = typing.get_type_hints(klass, vars(mod) if mod else None)
            for name in inspect.get_annotations(klass):
                if name.startswith("_") or name == "model_config" or get_origin(hints[name]) is typing.ClassVar:
                    continue
                raw = klass.__dict__.get(name, _MISSING)
                fi = raw if isinstance(raw, FieldInfo) else FieldInfo(raw)
                fields[name] = (hints[name], fi)
            for attr, obj in klass.__dict__.items():
                f = getattr(obj, "__func__", None)
                for n in getattr(f, "__validates__", ()):
                    vals.setdefault(n, []).append(f)
        cls.__fields__, cls.__validators__, cls.__resolved__ = fields, vals, True

    def __init__(self, **data: Any):
        cls = type(self)
        cls._resolve()
        extra = cls.model_config.get("extra", "ignore")
        errs: list[dict] = []
        out = {}
        for name, (tp, fi) in cls.__fields__.items():
            if name in data:
                try:
                    v = _coerce(tp, data[name], (name,))
                    _check(fi, v, (name,))
                    for f in cls.__validators__.get(name, ()):
                        v = f(cls, v)
                    out[name] = v
                except ValidationError as e:
                    errs += e.errors()
                except ValueError as e:
                    errs.append({"loc": (name,), "msg": str(e), "type": "value_error"})
            elif fi.default_factory is not None:
                out[name] = fi.default_factory()
            elif fi.default is not _MISSING:
                out[name] = fi.default
            else:
                errs.append({"loc": (name,), "msg": "field required", "type": "missing"})
        if extra == "forbid":
            for k in data:
                if k not in cls.__fields__:
                    errs.append({"loc": (k,), "msg": "extra fields not permitted", "type": "extra_forbidden"})
        if errs:
            raise ValidationError(errs)
        object.__setattr__(self, "__values__", out)
        for k, v in out.items():
            object.__setattr__(self, k, v)

    @classmethod
    def model_validate(cls, obj: Any):
        if isinstance(obj, cls):
            return obj
        if not isinstance(obj, dict):
            raise ValidationError([{"loc": (), "msg": "input must be an object", "type": "model_type"}])
        return cls(**obj)

    @classmethod
    def model_validate_json(cls, data: str | bytes):
        try:
            obj = json.loads(data)
        except (ValueError, UnicodeDecodeError) as e:
            raise ValidationError([{"loc": (), "msg": f"invalid JSON: {e}", "type": "json_invalid"}]) from None
        return cls.model_validate(obj)

    def model_dump(self, mode: str = "python", exclude_none: bool = False, **_: Any) -> dict:
        type(self)._resolve()
        d = {k: _dump(getattr(self, k), mode) for k in type(self).__fields__}
        return {k: v for k, v in d.items() if v is not None} if exclude_none else d

    def model_dump_json(self, exclude_none: bool = False, **_: Any) -> str:
        return json.dumps(self.model_dump(mode="json", exclude_none=exclude_none), separators=(",", ":"))

    def model_copy(self, update: dict | None = None, **_: Any):
        new = object.__new__(type(self))
        vals = {**{k: getattr(self, k) for k in type(self).__fields__}, **(update or {})}
        object.__setattr__(new, "__values__", vals)
        for k, v in vals.items():
            object.__setattr__(new, k, v)
        return new

    def __eq__(self, other):
        return type(self) is type(other) and self.model_dump() == other.model_dump()

    def __repr__(self):
        return f"{type(self).__name__}({', '.join(f'{k}={getattr(self, k)!r}' for k in type(self).__fields__)})"
