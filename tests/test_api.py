"""Тесты серверной части (контракт из API_CONTRACT.md).

Запуск из папки проекта:   python -m unittest tests.test_api -v
База — SQLite в памяти, PostgreSQL не нужен.
"""
import unittest

from app import create_app, seed_categories
from models import db


class ApiTest(unittest.TestCase):
    def setUp(self):
        self.app = create_app({'TESTING': True, 'SQLALCHEMY_DATABASE_URI': 'sqlite:///:memory:',
                               'SECRET_KEY': 'test'})
        with self.app.app_context():
            db.create_all()
            seed_categories()
        self.c = self.app.test_client()

    def tearDown(self):
        with self.app.app_context():
            db.session.remove()
            db.drop_all()

    # ---- помощники
    def register(self, client=None, name='alice', pw='secret1'):
        return (client or self.c).post('/api/register', json={'username': name, 'password': pw})

    def sub_body(self, **kw):
        body = {'name': 'Netflix', 'category': 'Развлечения', 'cost': 799, 'period': 'month',
                'billing_date': '2026-11-15', 'trial_ends_at': None}
        body.update(kw)
        return body

    def create(self, client=None, **kw):
        return (client or self.c).post('/api/subscriptions', json=self.sub_body(**kw))

    # ---- авторизация
    def test_register_logs_in_and_me(self):
        self.assertEqual(self.register().status_code, 201)
        me = self.c.get('/api/me')
        self.assertEqual(me.status_code, 200)
        self.assertEqual(me.get_json()['username'], 'alice')

    def test_register_validation_and_duplicate(self):
        self.assertEqual(self.c.post('/api/register', json={'username': 'ab', 'password': 'secret1'}).status_code, 400)
        self.assertEqual(self.c.post('/api/register', json={'username': 'alice', 'password': '123'}).status_code, 400)
        self.register()
        self.assertEqual(self.register(self.app.test_client()).status_code, 409)

    def test_login_logout(self):
        self.register()
        c2 = self.app.test_client()
        self.assertEqual(c2.post('/api/login', json={'username': 'alice', 'password': 'bad'}).status_code, 401)
        self.assertEqual(c2.post('/api/login', json={'username': 'alice', 'password': 'secret1'}).status_code, 200)
        self.assertEqual(c2.get('/api/me').status_code, 200)
        c2.post('/api/logout')
        self.assertEqual(c2.get('/api/me').status_code, 401)

    def test_change_password(self):
        self.register()
        r = self.c.post('/api/change-password', json={'current_password': 'wrong', 'new_password': 'newpass1'})
        self.assertEqual(r.status_code, 400)
        r = self.c.post('/api/change-password', json={'current_password': 'secret1', 'new_password': 'newpass1'})
        self.assertEqual(r.status_code, 200)
        c2 = self.app.test_client()
        self.assertEqual(c2.post('/api/login', json={'username': 'alice', 'password': 'newpass1'}).status_code, 200)

    # ---- защита
    def test_api_requires_login(self):
        r = self.c.get('/api/subscriptions')
        self.assertEqual(r.status_code, 401)
        self.assertIn('error', r.get_json())

    def test_pages_redirect_and_no_store(self):
        for path in ('/', '/subscriptions', '/dashboard', '/settings'):
            r = self.c.get(path)
            self.assertEqual(r.status_code, 302, path)
            self.assertTrue(r.headers['Location'].endswith('/login'), path)
        self.assertEqual(self.c.get('/login').status_code, 200)
        self.register()
        r = self.c.get('/dashboard')
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.headers.get('Cache-Control'), 'no-store')

    # ---- подписки
    def test_create_list_update_delete(self):
        self.register()
        r = self.create()
        self.assertEqual(r.status_code, 201)
        sub = r.get_json()
        for key in ('id', 'name', 'category', 'cost', 'period', 'period_days', 'billing_date',
                    'trial_ends_at', 'usage_count', 'last_used_at', 'started_at'):
            self.assertIn(key, sub)
        self.assertEqual(sub['usage_count'], 0)
        self.assertIsNone(sub['last_used_at'])
        self.assertEqual(sub['category'], 'Развлечения')

        self.assertEqual(len(self.c.get('/api/subscriptions').get_json()), 1)

        r = self.c.put(f"/api/subscriptions/{sub['id']}",
                       json=self.sub_body(name='Spotify', category='Музыка', cost=199.5, period='year'))
        self.assertEqual(r.status_code, 200)
        upd = r.get_json()
        self.assertEqual((upd['name'], upd['category'], upd['cost'], upd['period']), ('Spotify', 'Музыка', 199.5, 'year'))

        self.assertEqual(self.c.delete(f"/api/subscriptions/{sub['id']}").status_code, 200)
        self.assertEqual(self.c.get('/api/subscriptions').get_json(), [])
        self.assertEqual(self.c.delete(f"/api/subscriptions/{sub['id']}").status_code, 404)

    def test_unknown_category_falls_back(self):
        self.register()
        self.assertEqual(self.create(category='Космос').get_json()['category'], 'Другое')

    def test_custom_period_and_trial(self):
        self.register()
        r = self.create(period='custom', period_days=10, trial_ends_at='2026-11-20')
        self.assertEqual(r.status_code, 201)
        s = r.get_json()
        self.assertEqual((s['period'], s['period_days'], s['trial_ends_at']), ('custom', 10, '2026-11-20'))
        self.assertEqual(self.create(period='custom').status_code, 400)          # нет period_days
        self.assertEqual(self.create(period='custom', period_days=9999).status_code, 400)

    def test_validation(self):
        self.register()
        bad = [dict(name=''), dict(cost='abc'), dict(cost=0), dict(cost=-5), dict(cost=float('nan')),
               dict(period='daily'), dict(billing_date=None), dict(billing_date='15.11.2026'),
               dict(billing_date='2026-13-45'), dict(trial_ends_at='завтра')]
        for kw in bad:
            r = self.create(**kw)
            self.assertEqual(r.status_code, 400, kw)
            self.assertIn('error', r.get_json())

    def test_default_period_is_month(self):
        self.register()
        body = self.sub_body()
        del body['period']
        r = self.c.post('/api/subscriptions', json=body)
        self.assertEqual(r.get_json()['period'], 'month')

    def test_subscriptions_are_private(self):
        self.register()
        sid = self.create().get_json()['id']
        bob = self.app.test_client()
        self.register(bob, 'bobby', 'secret2')
        self.assertEqual(bob.get('/api/subscriptions').get_json(), [])
        self.assertEqual(bob.put(f'/api/subscriptions/{sid}', json=self.sub_body()).status_code, 404)
        self.assertEqual(bob.delete(f'/api/subscriptions/{sid}').status_code, 404)
        self.assertEqual(bob.post(f'/api/subscriptions/{sid}/usage', json={}).status_code, 404)
        self.assertEqual(bob.put(f'/api/subscriptions/{sid}/usage', json={'usage_count': 3}).status_code, 404)
        self.assertEqual(len(self.c.get('/api/subscriptions').get_json()), 1)

    # ---- использование
    def test_mark_used(self):
        self.register()
        sid = self.create().get_json()['id']
        s = self.c.post(f'/api/subscriptions/{sid}/usage', json={}).get_json()
        self.assertEqual(s['usage_count'], 1)
        self.assertIsNotNone(s['last_used_at'])
        s = self.c.post(f'/api/subscriptions/{sid}/usage', json={}).get_json()
        self.assertEqual(s['usage_count'], 2)

    def test_set_usage(self):
        self.register()
        sid = self.create().get_json()['id']
        url = f'/api/subscriptions/{sid}/usage'
        self.assertEqual(self.c.put(url, json={'usage_count': 7}).get_json()['usage_count'], 7)
        self.assertEqual(self.c.put(url, json={'usage_count': 3}).get_json()['usage_count'], 3)
        s = self.c.put(url, json={'usage_count': 0}).get_json()
        self.assertEqual(s['usage_count'], 0)
        self.assertIsNone(s['last_used_at'])
        for bad in (-1, 1000, 1.5, '5', None, True):
            r = self.c.put(url, json={'usage_count': bad})
            self.assertEqual(r.status_code, 400, bad)
            self.assertIn('error', r.get_json())
        self.assertEqual(self.c.get('/api/subscriptions').get_json()[0]['usage_count'], 0)

    # ---- релизные проверки
    def test_health_is_minimal(self):
        r = self.c.get('/api/health')
        self.assertEqual(r.status_code, 200)
        data = r.get_json()
        self.assertEqual(data['status'], 'ok')
        self.assertNotIn('tables', data)  # без данных о содержимом базы

    def test_security_headers(self):
        r = self.c.get('/login')
        self.assertEqual(r.headers.get('X-Content-Type-Options'), 'nosniff')
        self.assertEqual(r.headers.get('X-Frame-Options'), 'DENY')
        self.assertEqual(r.headers.get('Referrer-Policy'), 'same-origin')

    def test_api_errors_are_json(self):
        self.register()
        r = self.c.get('/api/nothing-here')
        self.assertEqual(r.status_code, 404)
        self.assertIn('error', r.get_json())
        r = self.c.delete('/api/me')
        self.assertEqual(r.status_code, 405)
        self.assertIn('error', r.get_json())
        r = self.c.post('/api/subscriptions', data='x' * (70 * 1024), content_type='application/json')
        self.assertEqual(r.status_code, 413)
        self.assertIn('error', r.get_json())

    def test_bad_json_body_is_400_not_500(self):
        self.register()
        r = self.c.post('/api/subscriptions', data='[1,2,3]', content_type='application/json')
        self.assertEqual(r.status_code, 400)
        r = self.c.post('/api/subscriptions', data='не json', content_type='application/json')
        self.assertEqual(r.status_code, 400)

    def test_login_rate_limit(self):
        app = create_app({'TESTING': True, 'SQLALCHEMY_DATABASE_URI': 'sqlite:///:memory:',
                          'SECRET_KEY': 'test', 'LOGIN_MAX_ATTEMPTS': 3})
        with app.app_context():
            db.create_all()
        c = app.test_client()
        c.post('/api/register', json={'username': 'alice', 'password': 'secret1'})
        c.post('/api/logout')
        for _ in range(3):
            self.assertEqual(c.post('/api/login', json={'username': 'alice', 'password': 'bad'}).status_code, 401)
        # после лимита блокируется даже верный пароль
        self.assertEqual(c.post('/api/login', json={'username': 'alice', 'password': 'secret1'}).status_code, 429)
        with app.app_context():
            db.session.remove()
            db.drop_all()

    def test_production_refuses_weak_config(self):
        weak = [
            {'SECRET_KEY': 'fallback-secret'},
            {'SECRET_KEY': 'short'},
        ]
        for extra in weak:
            cfg = {'APP_ENV': 'production', 'SQLALCHEMY_DATABASE_URI': 'postgresql+psycopg2://u:p@h/db',
                   'SESSION_COOKIE_SECURE': True}
            cfg.update(extra)
            with self.assertRaises(RuntimeError):
                create_app(cfg)
        with self.assertRaises(RuntimeError):  # SQLite в production
            create_app({'APP_ENV': 'production', 'SECRET_KEY': 'x' * 40, 'SESSION_COOKIE_SECURE': True,
                        'SQLALCHEMY_DATABASE_URI': 'sqlite:///:memory:'})
        with self.assertRaises(RuntimeError):  # без Secure-cookie
            create_app({'APP_ENV': 'production', 'SECRET_KEY': 'x' * 40, 'SESSION_COOKIE_SECURE': False,
                        'SQLALCHEMY_DATABASE_URI': 'postgresql+psycopg2://u:p@h/db'})

    def test_production_accepts_good_config(self):
        create_app({'APP_ENV': 'production', 'SECRET_KEY': 'x' * 40, 'SESSION_COOKIE_SECURE': True,
                    'SQLALCHEMY_DATABASE_URI': 'postgresql+psycopg2://u:p@h/db'})

    # ---- ограничения на уровне базы данных
    def test_db_constraints(self):
        from datetime import date
        from sqlalchemy.exc import IntegrityError
        from models import Subscription
        self.register()
        with self.app.app_context():
            from models import User
            uid = User.query.first().id
            base = dict(user_id=uid, name='X', billing_date=date(2026, 11, 1))
            for bad in (dict(cost=0, period='month'), dict(cost=10, period='daily'),
                        dict(cost=10, period='custom'), dict(cost=10, period='month', period_days=5)):
                db.session.add(Subscription(**base, **bad))
                with self.assertRaises(IntegrityError, msg=str(bad)):
                    db.session.commit()
                db.session.rollback()


if __name__ == '__main__':
    unittest.main()
