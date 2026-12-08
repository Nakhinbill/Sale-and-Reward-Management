"""Vercel entry point: Vercel's FastAPI runtime needs a module-level `app` instance.

Configured in pyproject.toml ([tool.vercel] entrypoint). Locally keep using
`uvicorn app.main:build --factory`.
"""

from .main import build

app = build()
