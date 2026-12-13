# SubTracker: выпуск в production

## Чек-лист перед релизом

- [ ] PostgreSQL создан, под приложение заведён **отдельный** пользователь БД (не `postgres`) с сильным паролем
- [ ] `SECRET_KEY` — случайная строка (`python -c "import secrets; print(secrets.token_hex(32))"`), хранится только на сервере
- [ ] `APP_ENV=production`: приложение само откажется стартовать со слабым `SECRET_KEY`, с SQLite или без `Secure`-cookie
- [ ] Включён HTTPS (сертификат, например Let's Encrypt) — без него cookie входа в production не работает
- [ ] Приложение запущено через gunicorn/waitress, **не** через `python app.py` и не в режиме debug
- [ ] Таблицы созданы: `flask --app app init-db` (без `--reset`!)
- [ ] `.env` / `.env.production` не попали в git
- [ ] Настроено резервное копирование БД (`pg_dump`, см. `docs/DATABASE.md`)
- [ ] Мониторинг опрашивает `GET /api/health` (ждёт `200`)
- [ ] Прогнаны тесты: `python -m unittest tests.test_api -v` и `node tests/unit.test.js`
- [ ] Пройден ручной чек-лист `TEST_PLAN.md` на реальной БД
- [ ] Отключён демо-режим фронтенда: `CONFIG.demoFallback = false` в `static/js/core.js` (иначе при сбое API пользователь увидит тестовые данные вместо ошибки)

## Переменные окружения

| Переменная | По умолчанию | Описание |
|---|---|---|
| `APP_ENV` | `development` | `production` включает строгие проверки |
| `DATABASE_URL` | SQLite | Для PostgreSQL: `postgresql+psycopg2://user:пароль@host:5432/имя_базы` |
| `SECRET_KEY` | — | Подпись cookie-сессий; в production ≥ 32 символов |
| `SESSION_COOKIE_SECURE` | `true` в production | cookie только по HTTPS |
| `TRUST_PROXY` | `false` | `true`, если приложение за nginx/Caddy (верный IP клиента для лимита входов и схема https) |
| `LOGIN_MAX_ATTEMPTS` | `10` | Неудачных входов с одного IP до блокировки (`429`) |
| `LOGIN_WINDOW_SECONDS` | `300` | Окно подсчёта и длительность блокировки |

Не включайте `TRUST_PROXY`, если приложение доступно напрямую из интернета: клиент сможет подделать свой IP.

## Вариант 1. Docker (рекомендуется)

```bash
cp .env.production.example .env.production      # заполнить SECRET_KEY и пароли
docker compose up -d --build
docker compose logs -f web
curl http://127.0.0.1:8000/api/health            # {"status":"ok","database":"postgresql"}
```

Caddy сам получает HTTPS-сертификат для `DOMAIN` и проксирует на приложение (порты 80 и 443 должны быть открыты). При старте контейнер сам выполняет `init-db` (безопасно при повторах).

## Вариант 2. Сервер Linux без Docker

```bash
python -m venv venv && source venv/bin/activate
pip install -r requirements.txt
export APP_ENV=production TRUST_PROXY=true SECRET_KEY=... DATABASE_URL=...
flask --app app init-db
gunicorn --workers 2 --bind 127.0.0.1:8000 wsgi:app
```

Для автозапуска оформите команду как systemd-сервис.

## Вариант 3. Windows

```powershell
venv\Scripts\python.exe -m pip install -r requirements.txt
$env:APP_ENV="production"; $env:SECRET_KEY="..."; $env:DATABASE_URL="..."; $env:TRUST_PROXY="true"
venv\Scripts\python.exe -m flask --app app init-db
venv\Scripts\waitress-serve.exe --listen=127.0.0.1:8000 wsgi:app
```

Чтобы просто **попробовать** waitress локально по http, не ставьте `APP_ENV=production` (cookie с `Secure` по http не работает).

## Пример nginx (HTTPS, прокси на приложение)

```nginx
server {
    listen 443 ssl http2;
    server_name example.com;
    ssl_certificate     /etc/letsencrypt/live/example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:8000;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host $host;
    }
}
server { listen 80; server_name example.com; return 301 https://$host$request_uri; }
```

Сервис-воркер (`/sw.js`) работает только по HTTPS (или на localhost).

## Обновление версии

1. Сделать резервную копию БД.
2. Получить новый код, `pip install -r requirements.txt` (или `docker compose up -d --build`).
3. Если менялись модели — см. раздел «Изменение схемы» в `docs/DATABASE.md` (`init-db` существующие таблицы не меняет).
4. Проверить `/api/health` и войти тестовым пользователем.

## Известные ограничения

- Лимит неудачных входов хранится в памяти процесса: при нескольких воркерах он действует на каждый отдельно (для большой нагрузки вынесите в Redis).
- Нет миграций схемы (Alembic) — добавьте перед первым изменением таблиц на рабочей базе.
- Нет восстановления пароля по почте (почта необязательна).
- Нет CSRF-токенов: защита опирается на `SameSite=Lax` cookie и JSON-only API (браузер не отправит чужой сайт с `application/json` без предварительного разрешения).
- Уведомления работают только при открытом приложении; Web Push потребует отдельной серверной части.
