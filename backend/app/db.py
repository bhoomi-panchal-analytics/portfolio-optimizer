"""Connections. The API logs in as qe_app, which obeys row-level security."""
import os
from contextlib import contextmanager
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

APP_DSN = os.environ.get("QE_APP_DSN", "postgresql://qe_app@127.0.0.1:5432/qe")
WORKER_DSN = os.environ.get("QE_WORKER_DSN", "postgresql://qe_worker@127.0.0.1:5432/qe")
pool = ConnectionPool(APP_DSN, min_size=1, max_size=10, open=False, kwargs={"row_factory": dict_row})


@contextmanager
def session(user_id=None):
    """One transaction. The user id lasts only as long as the transaction does."""
    with pool.connection() as c:
        c.execute("SELECT set_config('app.user_id', %s, true)", (str(user_id or ""),))
        yield c
