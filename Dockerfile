FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY . .
# Запуск не от root
RUN useradd --system --no-create-home app && chown -R app /app
USER app

EXPOSE 8000
# init-db безопасен при повторном запуске: создаёт только недостающее и добавляет категории
CMD ["sh", "-c", "flask --app app init-db && gunicorn --workers 2 --bind 0.0.0.0:${PORT:-8000} --access-logfile - wsgi:app"]
