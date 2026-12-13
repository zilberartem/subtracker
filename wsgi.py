"""Точка входа для production-серверов (gunicorn / waitress)."""
from app import create_app

app = create_app()
