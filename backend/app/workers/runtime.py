"""One event loop per prefork worker process for pooled async DB/vector clients."""

import asyncio
from celery.signals import worker_process_shutdown

_runner = None


def run_in_worker(coro):
    global _runner
    if _runner is None:
        _runner = asyncio.Runner()
    return _runner.run(coro)


@worker_process_shutdown.connect
def close_worker_loop(**kwargs):
    global _runner
    if _runner is not None:
        from app.core.database import engine

        try:
            _runner.run(engine.dispose())
        finally:
            _runner.close()
            _runner = None
