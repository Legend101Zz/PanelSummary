"""The local test-session tool (v0.4 step 2, task 4).

``check_allowed`` needs no database. The tests that make a session need a MongoDB at $TEST_MONGODB_URL
(the same one as the other API tests), use a throwaway database and are skipped if none is reachable.
The tool must refuse before it makes any database connection.
"""

from __future__ import annotations

import json
import os
import stat
import uuid

import pytest

from helpers import api_client, run_scenario
from test_preflight import MONGO_URL, needs_mongo

ON = {"DEV_SESSIONS": "1"}


def _refusal(url, environ=ON):
    from app.dev_session import DevSessionRefused, check_allowed

    with pytest.raises(DevSessionRefused) as caught:
        check_allowed(url, environ)
    return str(caught.value)


@pytest.mark.parametrize(
    "url",
    [
        "mongodb://127.0.0.1:27017",
        "mongodb://127.0.0.1",
        "mongodb://localhost:27028",
        "mongodb://localhost",
        "mongodb://localhost:27028/panelsummary",
    ],
)
def test_a_local_database_with_the_switch_is_allowed(url):
    from app.dev_session import check_allowed

    assert check_allowed(url, ON) is None


@pytest.mark.parametrize("environ", [{}, {"DEV_SESSIONS": ""}, {"DEV_SESSIONS": "0"}, {"DEV_SESSIONS": "true"}, {"DEV_SESSIONS": "yes"}, {"DEV_SESSIONS": " 1"}, {"OTHER": "1"}])
def test_refused_without_the_switch(environ):
    sentence = _refusal("mongodb://127.0.0.1:27017", environ)
    assert sentence and "\n" not in sentence and "DEV_SESSIONS" in sentence


@pytest.mark.parametrize(
    "url",
    [
        "mongodb://u:p@127.0.0.1:27017",
        "mongodb://u@127.0.0.1:27017",
        "mongodb://:p@127.0.0.1:27017",
        "mongodb://@127.0.0.1:27017",
        "mongodb://127.0.0.1:27017@db.example.test",
        "mongodb://127.0.0.1@db.example.test:27017",
        "mongodb://localhost:p@evil.example.test",
    ],
)
def test_refused_for_a_database_with_a_password(url):
    assert _refusal(url)


@pytest.mark.parametrize(
    "url",
    [
        "mongodb://db.example.test:27017",
        "mongodb://10.0.0.5:27017",
        "mongodb://127.0.0.2:27017",
        "mongodb://localhost.example.test",
        "mongodb://127.0.0.1.example.test",
        "mongodb://[::1]:27017",
        "mongodb://0.0.0.0:27017",
        "mongodb://127.0.0.1:",
        "mongodb://127.0.0.1:abc",
        "mongodb://127.0.0.1:27017#@evil",
        "mongodb://127.0.0.1?x=y",
        "mongodb://",
        "mongodb:///db",
        "",
    ],
)
def test_refused_for_a_database_on_another_machine(url):
    assert _refusal(url)


@pytest.mark.parametrize(
    "url",
    [
        "mongodb://127.0.0.1:27017,db.example.test:27017",
        "mongodb://127.0.0.1:27017,127.0.0.1:27018",
        "mongodb://localhost,localhost",
        "mongodb://db.example.test:27017,127.0.0.1:27017",
    ],
)
def test_refused_for_a_list_of_hosts(url):
    assert _refusal(url)


@pytest.mark.parametrize(
    "url",
    [
        "mongodb://127.0.0.1:27017/?replicaSet=x",
        "mongodb://localhost/db?directConnection=false",
        "mongodb://localhost:27028/?directConnection=true",
        "mongodb://127.0.0.1:27017/db?authSource=admin&tls=false",
        "mongodb://127.0.0.1/?",
        "mongodb://127.0.0.1?replicaSet=x",
    ],
)
def test_refused_for_a_database_with_options(url):
    sentence = _refusal(url)
    assert sentence and "\n" not in sentence


@pytest.mark.parametrize(
    "url",
    ["mongodb+srv://localhost", "mongodb+srv://127.0.0.1", "MONGODB://127.0.0.1", "http://127.0.0.1:27017", "127.0.0.1:27017", "tcp://localhost"],
)
def test_refused_for_another_kind_of_address(url):
    assert _refusal(url)


@needs_mongo
def test_makes_a_working_session_locally(monkeypatch, tmp_path):
    async def scenario():
        from app.dev_session import make_dev_session
        from app.documents import Session, User
        from app.main import app

        token = await make_dev_session("owner")
        async with api_client(app, token=token) as api:
            body = (await api.get("/auth/me")).json()
        assert body["user"]["name"] == "Sample Owner" and body["user"]["email"] == "owner@example.test"
        assert body["user"]["handle"] == "sample_owner" and body["user"]["role"] == "owner" and body["user"]["welcomed"] is True
        assert body["can_make"] is True

        reader = await make_dev_session("member")
        async with api_client(app, token=reader) as api:
            body = (await api.get("/auth/me")).json()
        assert body["user"]["name"] == "Sample Reader" and body["user"]["email"] == "reader@example.test"
        assert body["user"]["handle"] == "sample" and body["user"]["role"] == "member" and body["user"]["welcomed"] is True
        assert body["can_make"] is False

        writer = await make_dev_session("writer")  # a second member, for a person who has manga of their own
        async with api_client(app, token=writer) as api:
            body = (await api.get("/auth/me")).json()
        assert body["user"]["name"] == "Sample Writer" and body["user"]["email"] == "writer@example.test"
        assert body["user"]["handle"] == "writer" and body["user"]["role"] == "member" and body["user"]["welcomed"] is True
        assert body["can_make"] is False

        again = await make_dev_session("owner")  # the same person, a new session
        assert again != token and await User.find_all().count() == 3 and await Session.find_all().count() == 4

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_devsession", COOKIE_SECURE="false", OWNER_EMAIL="owner@example.test")


@needs_mongo
def test_an_existing_person_keeps_their_own_fields_and_gets_the_role(monkeypatch, tmp_path):
    async def scenario():
        from app.dev_session import make_dev_session
        from app.documents import User
        from helpers import make_user

        mine = await make_user("member", email="owner@example.test", name="Renamed", handle="renamed", welcomed=False)
        await make_dev_session("owner")
        row = await User.get(mine.id)
        assert await User.find_all().count() == 1
        assert (row.role, row.welcomed, row.name, row.handle) == ("owner", True, "Renamed", "renamed")

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_devsession", COOKIE_SECURE="false")


@needs_mongo
def test_a_taken_sample_handle_gets_another(monkeypatch, tmp_path):
    async def scenario():
        from app.dev_session import make_dev_session
        from app.documents import User
        from helpers import make_user

        await make_user("member", email="someone@example.test", handle="sample")
        await make_dev_session("member")
        row = await User.find_one(User.email == "reader@example.test")
        assert row.handle != "sample" and row.handle.startswith("sample")

    run_scenario(monkeypatch, tmp_path, scenario, prefix="ps_devsession", COOKIE_SECURE="false")


@pytest.fixture(autouse=True)
def _fresh_settings(monkeypatch):
    """No test leaves a cached Settings (or a database client) behind for the next one."""
    from app import db as db_module
    from app.settings import get_settings

    yield
    get_settings.cache_clear()
    db_module.close_db()


def _block_database(monkeypatch):
    """Any attempt to open a database connection fails the test."""
    from app import db as db_module

    def no_connection(*_args, **_kwargs):
        raise AssertionError("the database was touched before the check")

    monkeypatch.setattr("app.dev_session.init_db", no_connection, raising=False)
    monkeypatch.setattr(db_module, "init_db", no_connection)
    monkeypatch.setattr(db_module, "AsyncIOMotorClient", no_connection)


def _main_env(monkeypatch, tmp_path, db_name, url=None, **extra):
    monkeypatch.setenv("MONGODB_URL", url or MONGO_URL)
    monkeypatch.setenv("DB_NAME", db_name)
    monkeypatch.setenv("STORAGE_DIR", str(tmp_path / "storage"))
    monkeypatch.setenv("COOKIE_SECURE", "false")
    for key, value in extra.items():
        monkeypatch.setenv(key, value)
    from app import db as db_module
    from app.settings import get_settings

    get_settings.cache_clear()
    db_module.close_db()


def _drop(db_name):
    import pymongo

    from app import db as db_module
    from app.settings import get_settings

    client = pymongo.MongoClient(MONGO_URL)
    try:
        client.drop_database(db_name)
    finally:
        client.close()
        get_settings.cache_clear()
        db_module.close_db()


@needs_mongo
def test_the_file_is_private_and_the_line_has_no_token(monkeypatch, tmp_path, capsys):
    from app.dev_session import main

    db_name = f"ps_devmain_{uuid.uuid4().hex[:8]}"
    _main_env(monkeypatch, tmp_path, db_name, DEV_SESSIONS="1")
    out = tmp_path / "not-yet" / "folder" / "session.json"  # the folder does not exist
    try:
        assert main(["owner", "--out", str(out)]) == 0
        captured = capsys.readouterr()
        data = json.loads(out.read_text(encoding="utf-8"))
        assert set(data) == {"role", "token", "handle", "cookie"}
        assert data["cookie"] == "ps_session"  # plain http: the bare name
        assert data["role"] == "owner" and data["handle"] == "sample_owner" and len(data["token"]) >= 43
        assert stat.S_IMODE(out.stat().st_mode) == 0o600
        assert data["token"] not in captured.out and data["token"] not in captured.err
        lines = captured.out.strip().splitlines()
        assert len(lines) == 1 and "owner" in lines[0] and "sample_owner" in lines[0] and str(out) in lines[0]
        assert captured.err == ""

        # a file that already exists, and is open to others, becomes private and holds the new token
        os.chmod(out, 0o644)
        assert main(["member", "--out", str(out)]) == 0
        capsys.readouterr()
        again = json.loads(out.read_text(encoding="utf-8"))
        assert again["role"] == "member" and again["handle"] == "sample" and again["token"] != data["token"]
        assert stat.S_IMODE(out.stat().st_mode) == 0o600
    finally:
        _drop(db_name)


@needs_mongo
def test_the_file_names_the_cookie_the_server_expects(monkeypatch, tmp_path, capsys):
    from app.dev_session import main

    db_name = f"ps_devmain_{uuid.uuid4().hex[:8]}"
    _main_env(monkeypatch, tmp_path, db_name, DEV_SESSIONS="1", COOKIE_SECURE="true")
    out = tmp_path / "session.json"
    try:
        assert main(["owner", "--out", str(out)]) == 0
        capsys.readouterr()
        assert json.loads(out.read_text(encoding="utf-8"))["cookie"] == "__Host-ps_session"
    finally:
        _drop(db_name)


@needs_mongo
def test_the_token_in_the_file_signs_in(monkeypatch, tmp_path, capsys):
    import asyncio

    from app.dev_session import main

    db_name = f"ps_devmain_{uuid.uuid4().hex[:8]}"
    _main_env(monkeypatch, tmp_path, db_name, DEV_SESSIONS="1")
    out = tmp_path / "session.json"
    try:
        assert main(["member", "--out", str(out)]) == 0
        capsys.readouterr()
        token = json.loads(out.read_text(encoding="utf-8"))["token"]

        async def check():
            from app.db import close_db, init_db
            from app.main import app

            await init_db()
            try:
                async with api_client(app, token=token) as api:
                    return (await api.get("/auth/me")).json()
            finally:
                close_db()

        assert asyncio.run(check())["user"]["handle"] == "sample"
    finally:
        _drop(db_name)


@pytest.mark.parametrize(
    ("url", "extra"),
    [
        ("mongodb://127.0.0.1:27017", {}),  # no switch
        ("mongodb://u:p@127.0.0.1:27017", {"DEV_SESSIONS": "1"}),
        ("mongodb://db.example.test:27017", {"DEV_SESSIONS": "1"}),
        ("mongodb+srv://localhost", {"DEV_SESSIONS": "1"}),
        ("mongodb://127.0.0.1:27017,db.example.test", {"DEV_SESSIONS": "1"}),
        ("mongodb://127.0.0.1:27017/?replicaSet=x", {"DEV_SESSIONS": "1"}),
    ],
)
def test_a_refusal_is_one_plain_line_exit_2_and_no_connection(monkeypatch, tmp_path, capsys, url, extra):
    from app.dev_session import main

    _main_env(monkeypatch, tmp_path, f"ps_devmain_{uuid.uuid4().hex[:8]}", url=url)
    monkeypatch.delenv("DEV_SESSIONS", raising=False)
    for key, value in extra.items():
        monkeypatch.setenv(key, value)

    _block_database(monkeypatch)
    out = tmp_path / "session.json"
    assert main(["owner", "--out", str(out)]) == 2
    captured = capsys.readouterr()
    assert captured.out == "" and len(captured.err.strip().splitlines()) == 1
    assert not out.exists()
    assert "u:p" not in captured.err  # the address with its password is never echoed


def test_a_refusal_does_not_make_the_folder(monkeypatch, tmp_path, capsys):
    from app.dev_session import main

    _main_env(monkeypatch, tmp_path, "ps_devmain_unused", url="mongodb://db.example.test:27017")
    monkeypatch.delenv("DEV_SESSIONS", raising=False)
    _block_database(monkeypatch)
    out = tmp_path / "folder" / "session.json"
    assert main(["owner", "--out", str(out)]) == 2
    capsys.readouterr()
    assert not out.parent.exists()
