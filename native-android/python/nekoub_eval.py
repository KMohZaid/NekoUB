"""
Embedded CPython 3.12 evaluator for NekoUB `.eval` (powered by Chaquopy).

Features:
- Thread-local stdout/stderr capture so concurrent evaluations never collide.
- Full sync + async/await execution with automatic last-expression return
  (e.g. `.eval 1 + 1`, `.eval sys.version`, `.eval await asyncio.sleep(0.1)`).
- Pre-bound standard modules (`sys`, `os`, `json`, `re`, `math`, `time`, `datetime`,
  `pathlib`, `asyncio`, `hashlib`, `base64`, `urllib`, `subprocess`, `shutil`,
  `platform`, `traceback`) and Telegram message context (`message`/`msg`/`m`,
  `reply`/`r`, `me`, `chat_id`, `sender_id`, `p`, `SDCARD`).
- Cooperative & preemptive cancellation via `cancel_eval(task_id)` for `.kill`.
"""

import ast
import asyncio
import base64
import ctypes
import datetime
import hashlib
import io
import json
import math
import os
import pathlib
import platform
import pprint as pprint_mod
import re
import shutil
import subprocess
import sys
import threading
import time
import traceback
import urllib.parse
import urllib.request
from types import SimpleNamespace

_THREAD_LOCAL = threading.local()
_REAL_STDOUT = sys.stdout
_REAL_STDERR = sys.stderr
_ACTIVE_LOCK = threading.Lock()
_ACTIVE_THREADS = {}
_CANCELLED_TASKS = set()
_MAX_OUTPUT_CHARS = 65536


class _ThreadLocalStream:
    def __init__(self, attr_name, fallback):
        self._attr_name = attr_name
        self._fallback = fallback

    def _target(self):
        return getattr(_THREAD_LOCAL, self._attr_name, None) or self._fallback

    def write(self, data):
        target = self._target()
        if target is None:
            return len(data)
        return target.write(data)

    def flush(self):
        target = self._target()
        if target is not None:
            target.flush()

    def isatty(self):
        return False

    @property
    def encoding(self):
        return "utf-8"

    def __getattr__(self, name):
        return getattr(self._target(), name)


if not isinstance(sys.stdout, _ThreadLocalStream):
    sys.stdout = _ThreadLocalStream("stdout", _REAL_STDOUT)
if not isinstance(sys.stderr, _ThreadLocalStream):
    sys.stderr = _ThreadLocalStream("stderr", _REAL_STDERR)


def _to_namespace(value):
    if isinstance(value, dict):
        return SimpleNamespace(**{k: _to_namespace(v) for k, v in value.items()})
    if isinstance(value, list):
        return [_to_namespace(v) for v in value]
    return value


def _truncate(text, limit=_MAX_OUTPUT_CHARS):
    if len(text) <= limit:
        return text
    return text[:limit] + f"\n...[output truncated at {limit} chars]"


def _compile_async_code(code):
    tree = ast.parse(code, "<eval>", "exec")
    body = tree.body
    if body and isinstance(body[-1], ast.Expr):
        body[-1] = ast.Return(value=body[-1].value)

    async_fn = ast.AsyncFunctionDef(
        name="__nekoub_eval_coro__",
        args=ast.arguments(
            posonlyargs=[],
            args=[],
            vararg=None,
            kwonlyargs=[],
            kw_defaults=[],
            kwarg=None,
            defaults=[],
        ),
        body=body or [ast.Pass()],
        decorator_list=[],
        returns=None,
        type_params=[],
    )
    wrapper = ast.Module(body=[async_fn], type_ignores=[])
    ast.fix_missing_locations(wrapper)
    return compile(wrapper, "<eval>", "exec")


def get_python_version():
    return f"Python {platform.python_version()} ({platform.machine()})"


def cancel_eval(task_id):
    with _ACTIVE_LOCK:
        _CANCELLED_TASKS.add(task_id)
        tid = _ACTIVE_THREADS.get(task_id)
    if tid is None:
        return False
    try:
        res = ctypes.pythonapi.PyThreadState_SetAsyncExc(
            ctypes.c_ulong(tid),
            ctypes.py_object(KeyboardInterrupt),
        )
        if res > 1:
            ctypes.pythonapi.PyThreadState_SetAsyncExc(ctypes.c_ulong(tid), None)
            return False
        return res == 1
    except Exception:
        return False


def run_eval(task_id, code, context_json="{}", cwd="", sdcard="/storage/emulated/0"):
    start = time.monotonic()
    stdout_buf = io.StringIO()
    stderr_buf = io.StringIO()
    killed = False

    if cwd and os.path.isdir(cwd):
        try:
            os.chdir(cwd)
            os.environ.setdefault("HOME", cwd)
        except Exception:
            pass
    if sdcard:
        os.environ.setdefault("SDCARD", sdcard)

    try:
        ctx_raw = json.loads(context_json) if context_json else {}
    except Exception:
        ctx_raw = {}

    msg_obj = _to_namespace(
        {
            "id": ctx_raw.get("messageId"),
            "chat_id": ctx_raw.get("chatId"),
            "sender_id": ctx_raw.get("senderId"),
            "text": ctx_raw.get("text", ""),
            "args": ctx_raw.get("argsText", ""),
            "is_outgoing": bool(ctx_raw.get("isOutgoing", False)),
            "reply_to_id": (ctx_raw.get("reply") or {}).get("id"),
        }
    )
    reply_raw = ctx_raw.get("reply")
    reply_obj = (
        _to_namespace(
            {
                "id": reply_raw.get("id"),
                "chat_id": reply_raw.get("chatId"),
                "sender_id": reply_raw.get("senderId"),
                "text": reply_raw.get("text", ""),
            }
        )
        if isinstance(reply_raw, dict)
        else None
    )
    me_raw = ctx_raw.get("me")
    me_obj = (
        _to_namespace(
            {
                "id": me_raw.get("id"),
                "first_name": me_raw.get("firstName", ""),
                "last_name": me_raw.get("lastName"),
                "username": me_raw.get("username"),
                "display_name": me_raw.get("displayName", ""),
            }
        )
        if isinstance(me_raw, dict)
        else None
    )

    def _safe_print(*args, **kwargs):
        if "file" not in kwargs:
            kwargs["file"] = stdout_buf
        print(*args, **kwargs)

    def _safe_pprint(obj, *args, **kwargs):
        if "stream" not in kwargs:
            kwargs["stream"] = stdout_buf
        pprint_mod.pprint(obj, *args, **kwargs)

    namespace = {
        "__builtins__": __builtins__,
        "__name__": "__nekoub_eval__",
        # Standard library conveniences
        "ast": ast,
        "asyncio": asyncio,
        "base64": base64,
        "datetime": datetime,
        "hashlib": hashlib,
        "io": io,
        "json": json,
        "math": math,
        "os": os,
        "pathlib": pathlib,
        "Path": pathlib.Path,
        "platform": platform,
        "re": re,
        "shutil": shutil,
        "subprocess": subprocess,
        "sys": sys,
        "time": time,
        "traceback": traceback,
        "urllib": urllib,
        # Output helpers
        "print": _safe_print,
        "p": _safe_print,
        "pprint": _safe_pprint,
        # Telegram context
        "chat_id": ctx_raw.get("chatId"),
        "sender_id": ctx_raw.get("senderId"),
        "message_id": ctx_raw.get("messageId"),
        "text": ctx_raw.get("text", ""),
        "args": ctx_raw.get("argsText", ""),
        "message": msg_obj,
        "msg": msg_obj,
        "m": msg_obj,
        "reply": reply_obj,
        "r": reply_obj,
        "me": me_obj,
        "SDCARD": sdcard,
    }

    tid = threading.get_ident()
    with _ACTIVE_LOCK:
        if task_id in _CANCELLED_TASKS:
            _CANCELLED_TASKS.discard(task_id)
            return json.dumps(
                {
                    "stdout": "",
                    "stderr": "",
                    "killed": True,
                    "durationMs": 0,
                    "pythonVersion": get_python_version(),
                }
            )
        _ACTIVE_THREADS[task_id] = tid

    _THREAD_LOCAL.stdout = stdout_buf
    _THREAD_LOCAL.stderr = stderr_buf

    try:
        compiled = _compile_async_code(code)
        exec(compiled, namespace, namespace)
        coro = namespace["__nekoub_eval_coro__"]()
        loop = asyncio.new_event_loop()
        try:
            asyncio.set_event_loop(loop)
            result = loop.run_until_complete(coro)
        finally:
            try:
                pending = asyncio.all_tasks(loop)
                for t in pending:
                    t.cancel()
                if pending:
                    loop.run_until_complete(
                        asyncio.gather(*pending, return_exceptions=True)
                    )
            except Exception:
                pass
            asyncio.set_event_loop(None)
            loop.close()

        if result is not None:
            rendered = result if isinstance(result, str) else repr(result)
            cur = stdout_buf.getvalue()
            if cur and not cur.endswith("\n"):
                stdout_buf.write("\n")
            stdout_buf.write(rendered)
    except KeyboardInterrupt:
        killed = True
    except SystemExit as exc:
        stderr_buf.write(f"SystemExit: {exc.code}\n")
    except BaseException:
        with _ACTIVE_LOCK:
            if task_id in _CANCELLED_TASKS:
                killed = True
        if not killed:
            stderr_buf.write(traceback.format_exc())
    finally:
        _THREAD_LOCAL.stdout = None
        _THREAD_LOCAL.stderr = None
        with _ACTIVE_LOCK:
            _ACTIVE_THREADS.pop(task_id, None)
            if task_id in _CANCELLED_TASKS:
                killed = True
                _CANCELLED_TASKS.discard(task_id)

    duration_ms = int((time.monotonic() - start) * 1000)
    return json.dumps(
        {
            "stdout": _truncate(stdout_buf.getvalue()),
            "stderr": _truncate(stderr_buf.getvalue()),
            "killed": killed,
            "durationMs": duration_ms,
            "pythonVersion": get_python_version(),
        }
    )
