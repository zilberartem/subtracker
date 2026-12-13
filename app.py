"""SubTracker: Flask-приложение (страницы + JSON API) на SQLAlchemy.

Запуск:   python app.py            (или F5 в VS Code)
Таблицы:  flask --app app init-db  (создать и заполнить категориями)
          flask --app app init-db --reset  (удалить всё и создать заново)

Контракт между фронтендом и сервером описан в API_CONTRACT.md.
"""
import logging
import math
import os
import re
import threading
import time
from collections import defaultdict, deque
from datetime import date, datetime

import click
from flask import Flask, jsonify, redirect, render_template, request, send_from_directory, url_for
from flask_login import LoginManager, current_user, login_required, login_user, logout_user
from sqlalchemy import case, func, text
from sqlalchemy.exc import IntegrityError
from werkzeug.exceptions import HTTPException, InternalServerError
from werkzeug.middleware.proxy_fix import ProxyFix
from werkzeug.security import check_password_hash, generate_password_hash

from config import DEFAULT_SECRET, Config
from models import (DEFAULT_CATEGORIES, FALLBACK_CATEGORY, PERIODS, Category, Subscription,
                    UsageLog, User, db)

DATE_RE = re.compile(r'^\d{4}-\d{2}-\d{2}$')
# Страницы приложения: доступны только после входа и не кэшируются браузером
PROTECTED_PAGES = {'index', 'subscriptions', 'dashboard', 'settings'}


def json_body():
    """Тело запроса как словарь; если пришёл не JSON-объект — пустой словарь."""
    body = request.get_json(silent=True)
    return body if isinstance(body, dict) else {}


def error(message, status=400):
    return jsonify({'error': message}), status


def month_bounds(now=None):
    """Начало текущего месяца и начало следующего."""
    now = now or datetime.now()
    start = datetime(now.year, now.month, 1)
    end = datetime(now.year + 1, 1, 1) if now.month == 12 else datetime(now.year, now.month + 1, 1)
    return start, end


def parse_date(value):
    """'2026-11-08' -> date; пустое значение -> None; неверный формат -> ValueError."""
    if not value:
        return None
    if not DATE_RE.match(str(value)):
        raise ValueError
    return date.fromisoformat(str(value))


def usage_stats(sub_ids):
    """{id подписки: (использований в текущем месяце, время последнего использования)}."""
    if not sub_ids:
        return {}
    start, _ = month_bounds()
    rows = (
        db.session.query(
            UsageLog.subscription_id,
            func.sum(case((UsageLog.used_at >= start, 1), else_=0)),
            func.max(UsageLog.used_at),
        )
        .filter(UsageLog.subscription_id.in_(sub_ids))
        .group_by(UsageLog.subscription_id)
        .all()
    )
    return {sub_id: (int(count or 0), last) for sub_id, count, last in rows}


def serialize(sub, stats=None):
    """Подписка в том виде, как её ждёт фронтенд (см. API_CONTRACT.md)."""
    if stats is None:
        stats = usage_stats([sub.id])
    count, last = stats.get(sub.id, (0, None))
    return {
        'id': sub.id,
        'name': sub.name,
        'category': sub.category.name if sub.category else FALLBACK_CATEGORY,
        'cost': float(sub.cost),
        'period': sub.period,
        'period_days': sub.period_days,
        'billing_date': sub.billing_date.isoformat(),
        'trial_ends_at': sub.trial_ends_at.isoformat() if sub.trial_ends_at else None,
        'usage_count': count,
        'last_used_at': last.isoformat(timespec='seconds') if last else None,
        'started_at': sub.started_at.isoformat(),
    }


def validate(body):
    """Проверка тела запроса создания/изменения подписки. Возвращает (данные, ошибка)."""
    body = body if isinstance(body, dict) else {}
    name = str(body.get('name', '')).strip()
    if not name:
        return None, 'Укажите название подписки'
    if len(name) > 100:
        return None, 'Название не длиннее 100 символов'
    try:
        cost = float(body.get('cost'))
    except (TypeError, ValueError):
        return None, 'Сумма должна быть числом'
    if not math.isfinite(cost) or cost <= 0:
        return None, 'Сумма должна быть больше нуля'
    if cost >= 100_000_000:
        return None, 'Слишком большая сумма'
    period = body.get('period') or 'month'
    if period not in PERIODS:
        return None, 'Период должен быть: week, month, quarter, year или custom'
    period_days = None
    if period == 'custom':
        try:
            period_days = int(body.get('period_days'))
        except (TypeError, ValueError):
            period_days = 0
        if not 1 <= period_days <= 3660:
            return None, 'Для своего периода укажите длину в днях (от 1 до 3660)'
    try:
        billing = parse_date(body.get('billing_date'))
    except ValueError:
        billing = None
    if not billing:
        return None, 'Укажите дату списания в формате ГГГГ-ММ-ДД'
    try:
        trial = parse_date(body.get('trial_ends_at'))
    except ValueError:
        return None, 'Дата окончания пробного периода — в формате ГГГГ-ММ-ДД'
    return {
        'name': name, 'category': body.get('category') or FALLBACK_CATEGORY, 'cost': cost,
        'period': period, 'period_days': period_days, 'billing_date': billing, 'trial_ends_at': trial,
    }, None


def category_by_name(name):
    """Категория по названию; неизвестное название — «Другое»."""
    return (Category.query.filter_by(name=name).first()
            or Category.query.filter_by(name=FALLBACK_CATEGORY).first())


def apply_fields(sub, data):
    sub.name = data['name']
    sub.category = category_by_name(data['category'])
    sub.cost = data['cost']
    sub.period = data['period']
    sub.period_days = data['period_days']
    sub.billing_date = data['billing_date']
    sub.trial_ends_at = data['trial_ends_at']


def find_sub(sub_id):
    """Подписка только текущего пользователя (чужие не видны)."""
    return Subscription.query.filter_by(id=sub_id, user_id=current_user.id).first()


def seed_categories():
    """Добавляет недостающие категории (повторный запуск безопасен)."""
    existing = {c.name for c in Category.query.all()}
    for name, icon in DEFAULT_CATEGORIES:
        if name not in existing:
            db.session.add(Category(name=name, icon=icon))
    db.session.commit()


class AttemptLimiter:
    """Считает неудачные попытки по ключу (IP) в скользящем окне. Хранится в памяти процесса:
    для нескольких воркеров лимит действует на каждый воркер отдельно."""

    def __init__(self, limit, window):
        self.limit, self.window = limit, window
        self._hits = defaultdict(deque)
        self._lock = threading.Lock()

    def _prune(self, key, now):
        q = self._hits[key]
        while q and now - q[0] > self.window:
            q.popleft()
        if not q:
            self._hits.pop(key, None)
        return q

    def blocked(self, key):
        with self._lock:
            return len(self._prune(key, time.monotonic())) >= self.limit

    def fail(self, key):
        with self._lock:
            now = time.monotonic()
            self._prune(key, now)
            self._hits[key].append(now)

    def reset(self, key):
        with self._lock:
            self._hits.pop(key, None)


def check_production_config(app):
    """В production не даём запуститься с небезопасными настройками."""
    problems = []
    if app.config['SECRET_KEY'] == DEFAULT_SECRET or len(app.config['SECRET_KEY']) < 32:
        problems.append('SECRET_KEY должен быть случайной строкой не короче 32 символов')
    if app.config['SQLALCHEMY_DATABASE_URI'].startswith('sqlite'):
        problems.append('DATABASE_URL должен указывать на PostgreSQL (SQLite — только для разработки)')
    if not app.config['SESSION_COOKIE_SECURE']:
        problems.append('SESSION_COOKIE_SECURE должен быть включён (нужен HTTPS)')
    if problems:
        raise RuntimeError('Небезопасная конфигурация для production:\n - ' + '\n - '.join(problems))


def create_app(test_config=None):
    app = Flask(__name__)
    app.config.from_object(Config)
    if test_config:
        app.config.update(test_config)

    production = app.config['APP_ENV'] == 'production'
    logging.basicConfig(level=logging.INFO if production else logging.DEBUG,
                        format='%(asctime)s %(levelname)s %(name)s: %(message)s')
    if production:
        check_production_config(app)
    if app.config['TRUST_PROXY']:
        app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1, x_host=1)

    login_limiter = AttemptLimiter(app.config['LOGIN_MAX_ATTEMPTS'], app.config['LOGIN_WINDOW_SECONDS'])

    # Для SQLite папка с базой должна существовать
    if app.config['SQLALCHEMY_DATABASE_URI'].startswith('sqlite:///') and ':memory:' not in app.config['SQLALCHEMY_DATABASE_URI']:
        os.makedirs(os.path.join(app.root_path, 'instance'), exist_ok=True)

    db.init_app(app)

    login_manager = LoginManager()
    login_manager.init_app(app)

    @login_manager.user_loader
    def load_user(user_id):
        return db.session.get(User, int(user_id))

    @login_manager.unauthorized_handler
    def unauthorized():
        # API отвечает 401 (фронтенд сам уводит на /login), страницы — редиректом
        if request.path.startswith('/api/'):
            return error('Требуется вход', 401)
        return redirect(url_for('login'))

    @app.after_request
    def no_cache_pages(resp):
        """После выхода кнопка «Назад» не должна показывать закрытую страницу."""
        if request.endpoint in PROTECTED_PAGES:
            resp.headers['Cache-Control'] = 'no-store'
        # Базовые заголовки безопасности
        resp.headers.setdefault('X-Content-Type-Options', 'nosniff')
        resp.headers.setdefault('X-Frame-Options', 'DENY')
        resp.headers.setdefault('Referrer-Policy', 'same-origin')
        if request.is_secure:
            resp.headers.setdefault('Strict-Transport-Security', 'max-age=31536000')
        return resp

    # ------------------------------------------------------------------- ошибки
    @app.errorhandler(Exception)
    def handle_error(exc):
        """API всегда отвечает JSON {"error": ...}; страницы — обычными страницами ошибок."""
        is_api = request.path.startswith('/api/')
        if isinstance(exc, HTTPException):
            if is_api:
                messages = {404: 'Не найдено', 405: 'Метод не поддерживается', 413: 'Слишком большой запрос'}
                return error(messages.get(exc.code, exc.description), exc.code)
            return exc
        # непредвиденная ошибка: откатываем транзакцию и пишем в лог
        db.session.rollback()
        app.logger.exception('Необработанная ошибка: %s %s', request.method, request.path)
        if app.testing or app.debug:
            raise exc  # в разработке показываем настоящую трассировку
        if is_api:
            return error('Внутренняя ошибка сервера', 500)
        return InternalServerError()

    # ------------------------------------------------------------------ страницы
    @app.route('/')
    @login_required
    def index():
        return render_template('subscriptions.html')

    @app.route('/subscriptions')
    @login_required
    def subscriptions():
        return render_template('subscriptions.html')

    @app.route('/dashboard')
    @login_required
    def dashboard():
        return render_template('dashboard.html')

    @app.route('/settings')
    @login_required
    def settings():
        return render_template('settings.html')

    @app.route('/login')
    def login():
        if current_user.is_authenticated:
            return redirect(url_for('dashboard'))
        return render_template('login.html')

    # PWA: service worker отдаётся с корня сайта, иначе он не сможет управлять всеми страницами
    @app.route('/sw.js')
    def service_worker():
        resp = send_from_directory(app.static_folder, 'sw.js', mimetype='application/javascript')
        resp.headers['Cache-Control'] = 'no-cache'
        return resp

    @app.route('/manifest.json')
    def manifest():
        return send_from_directory(app.static_folder, 'manifest.json', mimetype='application/manifest+json')

    # ------------------------------------------------------------ API: авторизация
    @app.post('/api/register')
    def api_register():
        body = json_body()
        username = str(body.get('username', '')).strip()
        password = str(body.get('password', ''))
        email = str(body.get('email') or '').strip().lower() or None
        if len(username) < 3 or len(password) < 6:
            return error('Логин — от 3 символов, пароль — от 6')
        if len(username) > 50:
            return error('Логин не длиннее 50 символов')
        if email and ('@' not in email or len(email) > 120):
            return error('Некорректная почта')
        if User.query.filter_by(username=username).first():
            return error('Такой пользователь уже есть', 409)
        if email and User.query.filter_by(email=email).first():
            return error('Такая почта уже зарегистрирована', 409)

        user = User(username=username, email=email, password_hash=generate_password_hash(password))
        db.session.add(user)
        try:
            db.session.commit()
        except IntegrityError:  # одновременная регистрация с тем же логином
            db.session.rollback()
            return error('Такой пользователь уже есть', 409)
        login_user(user)
        return jsonify({'ok': True}), 201

    @app.post('/api/login')
    def api_login():
        body = json_body()
        username = str(body.get('username', '')).strip()
        password = str(body.get('password', ''))
        ip = request.remote_addr or 'unknown'
        if login_limiter.blocked(ip):
            app.logger.warning('Слишком много неудачных входов с %s', ip)
            return error('Слишком много попыток входа. Попробуйте позже.', 429)
        user = User.query.filter_by(username=username).first()
        if not user or not check_password_hash(user.password_hash, password):
            login_limiter.fail(ip)
            return error('Неверный логин или пароль', 401)
        login_limiter.reset(ip)
        login_user(user)
        return jsonify({'ok': True})

    @app.post('/api/logout')
    def api_logout():
        logout_user()
        return jsonify({'ok': True})

    @app.get('/api/me')
    @login_required
    def api_me():
        return jsonify({
            'username': current_user.username,
            'created_at': current_user.created_at.strftime('%Y-%m-%d'),
        })

    @app.post('/api/change-password')
    @login_required
    def api_change_password():
        body = json_body()
        if not check_password_hash(current_user.password_hash, str(body.get('current_password', ''))):
            return error('Текущий пароль неверный')
        new_password = str(body.get('new_password', ''))
        if len(new_password) < 6:
            return error('Новый пароль — от 6 символов')
        current_user.password_hash = generate_password_hash(new_password)
        db.session.commit()
        return jsonify({'ok': True})

    # -------------------------------------------------------------- API: подписки
    @app.get('/api/subscriptions')
    @login_required
    def api_list_subs():
        subs = (Subscription.query.filter_by(user_id=current_user.id)
                .order_by(Subscription.id).all())
        stats = usage_stats([s.id for s in subs])
        return jsonify([serialize(s, stats) for s in subs])

    @app.post('/api/subscriptions')
    @login_required
    def api_create_sub():
        data, err = validate(request.get_json(silent=True))
        if err:
            return error(err)
        sub = Subscription(user_id=current_user.id, started_at=date.today())
        apply_fields(sub, data)
        db.session.add(sub)
        db.session.commit()
        return jsonify(serialize(sub)), 201

    @app.put('/api/subscriptions/<int:sub_id>')
    @login_required
    def api_update_sub(sub_id):
        data, err = validate(request.get_json(silent=True))
        if err:
            return error(err)
        sub = find_sub(sub_id)
        if not sub:
            return error('Подписка не найдена', 404)
        apply_fields(sub, data)
        db.session.commit()
        return jsonify(serialize(sub))

    @app.delete('/api/subscriptions/<int:sub_id>')
    @login_required
    def api_delete_sub(sub_id):
        sub = find_sub(sub_id)
        if not sub:
            return error('Подписка не найдена', 404)
        db.session.delete(sub)
        db.session.commit()
        return jsonify({'ok': True})

    @app.post('/api/subscriptions/<int:sub_id>/usage')
    @login_required
    def api_mark_used(sub_id):
        """+1 использование (просто добавляем запись в журнал)."""
        sub = find_sub(sub_id)
        if not sub:
            return error('Подписка не найдена', 404)
        db.session.add(UsageLog(subscription_id=sub.id, used_at=datetime.now()))
        db.session.commit()
        return jsonify(serialize(sub))

    @app.put('/api/subscriptions/<int:sub_id>/usage')
    @login_required
    def api_set_usage(sub_id):
        """Число использований за текущий месяц задаётся вручную:
        лишние записи удаляем (последние), недостающие добавляем."""
        n = json_body().get('usage_count')
        if not isinstance(n, int) or isinstance(n, bool) or n < 0 or n > 999:
            return error('Число использований должно быть целым от 0 до 999')
        sub = find_sub(sub_id)
        if not sub:
            return error('Подписка не найдена', 404)
        start, end = month_bounds()
        logs = (UsageLog.query
                .filter(UsageLog.subscription_id == sub.id, UsageLog.used_at >= start, UsageLog.used_at < end)
                .order_by(UsageLog.used_at, UsageLog.id).all())
        if n < len(logs):
            for log in logs[n:]:
                db.session.delete(log)
        else:
            now = datetime.now()
            db.session.add_all(UsageLog(subscription_id=sub.id, used_at=now) for _ in range(n - len(logs)))
        db.session.commit()
        return jsonify(serialize(sub))

    # ---------------------------------------------------------------- служебное
    @app.get('/api/health')
    def api_health():
        """Проверка для мониторинга: жив ли сервер и отвечает ли БД (без данных о содержимом)."""
        try:
            db.session.execute(text('SELECT 1'))
            return jsonify({'status': 'ok', 'database': db.engine.dialect.name})
        except Exception:
            app.logger.exception('Health-check: база данных недоступна')
            return jsonify({'status': 'error'}), 503

    # --------------------------------------------------------- команды терминала
    @app.cli.command('init-db')
    @click.option('--reset', is_flag=True, help='Сначала удалить все таблицы (данные пропадут!)')
    def init_db(reset):
        """Создаёт таблицы и добавляет категории."""
        if reset:
            db.drop_all()
            click.echo('Старые таблицы удалены.')
        db.create_all()
        seed_categories()
        click.echo(f'Готово. Категорий в базе: {Category.query.count()}')

    return app


if __name__ == '__main__':
    application = create_app()
    with application.app_context():
        db.create_all()
        seed_categories()
    debug = application.config['APP_ENV'] != 'production' and os.getenv('FLASK_DEBUG', 'True').lower() == 'true'
    application.run(debug=debug)
