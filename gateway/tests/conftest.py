import pytest_asyncio

from app.db import Database
from app.diagnostics import EventLog
from app.tcp.broker import TcpBroker


@pytest_asyncio.fixture
async def db(tmp_path):
    d = Database(str(tmp_path / "test.db"))
    await d.open()
    yield d
    await d.close()


@pytest_asyncio.fixture
async def events():
    return EventLog()


@pytest_asyncio.fixture
async def broker(db, events):
    b = TcpBroker(db, events, host="127.0.0.1", port=0, idle_timeout=10)
    await b.start()
    yield b
    await b.stop()
