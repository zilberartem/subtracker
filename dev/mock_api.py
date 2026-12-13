"""
Заглушка API для проверки фронтенда без базы Кирилла.

Запуск из папки проекта (вместо python app.py):   python dev/mock_api.py
Сайт откроется на http://127.0.0.1:5000, а /api/... отвечает по API_CONTRACT.md.
Данные хранятся в файле data/mock_db.json (удалите файл — всё начнётся с нуля).

ЭТО НЕ НАСТОЯЩИЙ БЭКЕНД: база — просто JSON-файл, PostgreSQL не нужен. Нужна для разработки фронтенда без базы.
Настоящий бэкенд теперь в app.py (SQLAlchemy); эта заглушка остаётся как эталон и для быстрых проверок.
"""
import json
import os
import re
import threading
from datetime import datetime

from flask import Flask, jsonify, redirect, render_template, request, send_from_directory, session, url_for
from werkzeug.security import check_password_hash, generate_password_hash

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))   # папка проекта (на уровень выше dev/)
app = Flask(__name__, static_folder=os.path.join(ROOT, 'static'), template_folder=os.path.join(ROOT, 'templates'))
app.secret_key = 'mock-secret-only-for-development'
DB_PATH = os.path.join(ROOT, 'data', 'mock_db.json')
PERIODS = {'week', 'month', 'quarter', 'year', 'custom'}
DATE_RE = re.compile(r'^\d{4}-\d{2}-\d{2}$')
lock = threading.Lock()


def load():
    if os.path.exists(DB_PATH):
        with open(DB_PATH, encoding='utf-8') as f:
            return json.load(f)
    return {'users': {}, 'subs': {}, 'next_id': 1}


def save(db):
    os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
    with open(DB_PATH, 'w', encoding='utf-8') as f:
        json.dump(db, f, ensure_ascii=False, indent=2)


def error(message, status=400):
    return jsonify({'error': message}), status


def current_user():
    return session.get('username')


def month_key(iso):
    return iso[:7]


def public(sub):
    """Подписка в том виде, как её ждёт фронтенд."""
    now_month = datetime.now().strftime('%Y-%m')
    log = sub.get('usage_log', [])
    this_month = [t for t in log if month_key(t) == now_month]
    return {
        'id': sub['id'], 'name': sub['name'], 'category': sub['category'], 'cost': sub['cost'],
        'period': sub['period'], 'period_days': sub.get('period_days'), 'billing_date': sub['billing_date'], 'trial_ends_at': sub.get('trial_ends_at'),
        'usage_count': len(this_month), 'last_used_at': max(log) if log else None,
        'started_at': sub['started_at'],
    }


def validate(body):
    body = body or {}
    name = str(body.get('name', '')).strip()
    if not name:
        return None, 'Укажите название подписки'
    try:
        cost = float(body.get('cost'))
    except (TypeError, ValueError):
        return None, 'Сумма должна быть числом'
    if cost <= 0:
        return None, 'Сумма должна быть больше нуля'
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
    billing = body.get('billing_date')
    if not billing or not DATE_RE.match(str(billing)):
        return None, 'Укажите дату списания в формате ГГГГ-ММ-ДД'
    trial = body.get('trial_ends_at') or None
    if trial and not DATE_RE.match(str(trial)):
        return None, 'Дата окончания пробного периода — в формате ГГГГ-ММ-ДД'
    return {'name': name, 'category': body.get('category') or 'Другое', 'cost': cost,
            'period': period, 'period_days': period_days, 'billing_date': billing, 'trial_ends_at': trial}, None


# ------------------------------------------------------------------ страницы
@app.route('/')
def index():
    return render_template('subscriptions.html')


@app.route('/subscriptions')
def subscriptions():
    return render_template('subscriptions.html')


@app.route('/dashboard')
def dashboard():
    return render_template('dashboard.html')


@app.route('/login')
def login():
    return render_template('login.html')


@app.route('/settings')
def settings():
    return render_template('settings.html')


@app.route('/sw.js')
def service_worker():
    resp = send_from_directory(app.static_folder, 'sw.js', mimetype='application/javascript')
    resp.headers['Cache-Control'] = 'no-cache'
    return resp


@app.route('/manifest.json')
def manifest():
    return send_from_directory(app.static_folder, 'manifest.json', mimetype='application/manifest+json')


# ------------------------------------------------- защита страниц
PROTECTED_PAGES = {'index', 'subscriptions', 'dashboard', 'settings'}


@app.before_request
def guard_pages():
    """Без входа страницы приложения недоступны: сразу перенаправляем на /login (а не «мигаем» пустой страницей)."""
    if request.endpoint in PROTECTED_PAGES and not current_user():
        return redirect(url_for('login'))


@app.after_request
def no_cache_pages(resp):
    """Страницы приложения не кэшируются: после выхода кнопка «Назад» не покажет закрытую страницу."""
    if request.endpoint in PROTECTED_PAGES:
        resp.headers['Cache-Control'] = 'no-store'
    return resp


# ---------------------------------------------------------------- авторизация
@app.post('/api/register')
def register():
    body = request.get_json(silent=True) or {}
    username, password = str(body.get('username', '')).strip(), str(body.get('password', ''))
    if len(username) < 3 or len(password) < 6:
        return error('Логин — от 3 символов, пароль — от 6')
    with lock:
        db = load()
        if username in db['users']:
            return error('Такой пользователь уже есть', 409)
        db['users'][username] = {'password': generate_password_hash(password), 'created_at': datetime.now().isoformat()}
        db['subs'][username] = []
        save(db)
    session['username'] = username
    return jsonify({'ok': True}), 201


@app.post('/api/login')
def api_login():
    body = request.get_json(silent=True) or {}
    username, password = str(body.get('username', '')).strip(), str(body.get('password', ''))
    user = load()['users'].get(username)
    if not user or not check_password_hash(user['password'], password):
        return error('Неверный логин или пароль', 401)
    session['username'] = username
    return jsonify({'ok': True})


@app.post('/api/logout')
def logout():
    session.clear()
    return jsonify({'ok': True})


@app.get('/api/me')
def me():
    u = current_user()
    if not u:
        return error('Требуется вход', 401)
    return jsonify({'username': u, 'created_at': load()['users'][u]['created_at'][:10]})


@app.post('/api/change-password')
def change_password():
    u = current_user()
    if not u:
        return error('Требуется вход', 401)
    body = request.get_json(silent=True) or {}
    with lock:
        db = load()
        if not check_password_hash(db['users'][u]['password'], str(body.get('current_password', ''))):
            return error('Текущий пароль неверный', 400)
        if len(str(body.get('new_password', ''))) < 6:
            return error('Новый пароль — от 6 символов')
        db['users'][u]['password'] = generate_password_hash(body['new_password'])
        save(db)
    return jsonify({'ok': True})


# ------------------------------------------------------------------ подписки
def find(db, u, sub_id):
    return next((s for s in db['subs'].get(u, []) if str(s['id']) == str(sub_id)), None)


@app.get('/api/subscriptions')
def list_subs():
    u = current_user()
    if not u:
        return error('Требуется вход', 401)
    return jsonify([public(s) for s in load()['subs'].get(u, [])])


@app.post('/api/subscriptions')
def create_sub():
    u = current_user()
    if not u:
        return error('Требуется вход', 401)
    data, err = validate(request.get_json(silent=True))
    if err:
        return error(err)
    with lock:
        db = load()
        data.update(id=db['next_id'], usage_log=[], started_at=datetime.now().strftime('%Y-%m-%d'))
        db['next_id'] += 1
        db['subs'].setdefault(u, []).append(data)
        save(db)
    return jsonify(public(data)), 201


@app.put('/api/subscriptions/<int:sub_id>')
def update_sub(sub_id):
    u = current_user()
    if not u:
        return error('Требуется вход', 401)
    data, err = validate(request.get_json(silent=True))
    if err:
        return error(err)
    with lock:
        db = load()
        sub = find(db, u, sub_id)
        if not sub:
            return error('Подписка не найдена', 404)
        sub.update(data)
        save(db)
    return jsonify(public(sub))


@app.delete('/api/subscriptions/<int:sub_id>')
def delete_sub(sub_id):
    u = current_user()
    if not u:
        return error('Требуется вход', 401)
    with lock:
        db = load()
        sub = find(db, u, sub_id)
        if not sub:
            return error('Подписка не найдена', 404)
        db['subs'][u].remove(sub)
        save(db)
    return jsonify({'ok': True})


@app.post('/api/subscriptions/<int:sub_id>/usage')
def mark_used(sub_id):
    u = current_user()
    if not u:
        return error('Требуется вход', 401)
    with lock:
        db = load()
        sub = find(db, u, sub_id)
        if not sub:
            return error('Подписка не найдена', 404)
        sub.setdefault('usage_log', []).append(datetime.now().isoformat(timespec='seconds'))
        save(db)
    return jsonify(public(sub))


@app.put('/api/subscriptions/<int:sub_id>/usage')
def set_usage(sub_id):
    """Число использований за текущий месяц задаётся вручную: лишние записи удаляем, недостающие добавляем."""
    u = current_user()
    if not u:
        return error('Требуется вход', 401)
    n = (request.get_json(silent=True) or {}).get('usage_count')
    if not isinstance(n, int) or isinstance(n, bool) or n < 0 or n > 999:
        return error('Число использований должно быть целым от 0 до 999')
    with lock:
        db = load()
        sub = find(db, u, sub_id)
        if not sub:
            return error('Подписка не найдена', 404)
        month = datetime.now().strftime('%Y-%m')
        log = sub.setdefault('usage_log', [])
        others = [t for t in log if month_key(t) != month]
        mine = sorted(t for t in log if month_key(t) == month)
        if n < len(mine):
            mine = mine[:n]
        else:
            now = datetime.now().isoformat(timespec='seconds')
            mine += [now] * (n - len(mine))
        sub['usage_log'] = others + mine
        save(db)
    return jsonify(public(sub))


if __name__ == '__main__':
    app.run(debug=True)
