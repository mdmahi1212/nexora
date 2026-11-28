Pure-Python stand-ins for `pydantic`, `pydantic_settings` and `fastapi`, covering only what the NEXORA node uses.
Android has no `pydantic-core` build, so the Android app ships these instead (FastAPI → Starlette underneath).
Desktop keeps the real libraries. Run the test suite against the shims with:
`PYTHONPATH=../android/shims .venv/Scripts/python -m pytest` (from gateway/).
