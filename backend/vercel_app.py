"""Vercel entrypoint: `[tool.vercel] entrypoint = "vercel_app:app"` in pyproject.toml.

Vercel needs a module-level ASGI `app`, while app/main.py only offers the `build()` factory (so tests can
import it without production settings). Settings come from the Vercel project's environment variables.
Render and local runs keep using `uvicorn app.main:build --factory`.
"""

from app.main import build

app = build()
