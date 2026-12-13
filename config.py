import os
from dotenv import load_dotenv

load_dotenv()

BASE_DIR = os.path.abspath(os.path.dirname(__file__))
DEFAULT_SECRET = 'fallback-secret'


def env_bool(name, default=False):
    value = os.getenv(name)
    if value is None:
        return default
    return value.strip().lower() in ('1', 'true', 'yes', 'on')


def database_url():
    """DATABASE_URL из окружения. Хостинги (Render, Heroku и др.) отдают адрес вида postgres://...,
    а SQLAlchemy 2 такую схему не принимает, поэтому приводим к postgresql+psycopg2://."""
    url = os.getenv('DATABASE_URL')
    for prefix in ('postgres://', 'postgresql://'):
        if url and url.startswith(prefix):
            return 'postgresql+psycopg2://' + url[len(prefix):]
    return url


class Config:
    # development | production. В production включаются строгие проверки (см. create_app)
    APP_ENV = os.getenv('APP_ENV', 'development').strip().lower()

    # PostgreSQL из .env; если переменной нет — локальная SQLite (только для разработки)
    SQLALCHEMY_DATABASE_URI = (
        database_url()
        or 'sqlite:///' + os.path.join(BASE_DIR, 'instance', 'subtracker.db')
    )
    SQLALCHEMY_TRACK_MODIFICATIONS = False
    # Проверять соединение перед использованием (БД могла перезапуститься)
    SQLALCHEMY_ENGINE_OPTIONS = {'pool_pre_ping': True}
    SECRET_KEY = os.getenv('SECRET_KEY', DEFAULT_SECRET)

    # Cookie-сессия: недоступна из JS и не отправляется со сторонних сайтов.
    # Secure (только HTTPS) включается автоматически в production.
    SESSION_COOKIE_HTTPONLY = True
    SESSION_COOKIE_SAMESITE = 'Lax'
    SESSION_COOKIE_SECURE = env_bool('SESSION_COOKIE_SECURE', APP_ENV == 'production')

    # Ограничение размера запроса (API принимает только маленькие JSON)
    MAX_CONTENT_LENGTH = 64 * 1024

    # Сервер стоит за nginx/прокси (даёт верный IP клиента и схему https)
    TRUST_PROXY = env_bool('TRUST_PROXY', False)

    # Защита от подбора пароля: после N неудачных входов с одного IP — пауза
    LOGIN_MAX_ATTEMPTS = int(os.getenv('LOGIN_MAX_ATTEMPTS', '10'))
    LOGIN_WINDOW_SECONDS = int(os.getenv('LOGIN_WINDOW_SECONDS', '300'))
