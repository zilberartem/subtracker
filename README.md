# SubTracker 🥒

Трекер подписок. Фронтенд (Bootstrap + JS, PWA) и бэкенд (Flask + SQLAlchemy + PostgreSQL) в одном проекте.

## Структура

```
app.py            Flask: страницы + JSON API (по API_CONTRACT.md), команда init-db
models.py         Таблицы: users, categories, subscriptions, usage_log, payments
config.py         Настройки из .env (без DATABASE_URL — локальная SQLite)
templates/        HTML-страницы
static/           css, js, иконки, manifest.json, sw.js (PWA)
tests/            test_api.py (Python), unit.test.js (Node.js)
dev/mock_api.py   Заглушка API на JSON-файле (без базы данных)
docs/             API.md (описание API), DATABASE.md (структура БД), DEPLOY.md (релиз)
wsgi.py, Dockerfile, docker-compose.yml   Запуск в production
.vscode/          Запуск по F5, задачи, рекомендуемые расширения
```

## Запуск в VS Code

1. **Открыть папку**: `File → Open Folder…` → `subscription-tracker`.
2. **Виртуальное окружение** (терминал VS Code, ``Ctrl+` ``):

   ```powershell
   python -m venv venv
   venv\Scripts\activate          # macOS/Linux: source venv/bin/activate
   pip install -r requirements.txt
   ```

   Затем `Ctrl+Shift+P → Python: Select Interpreter` → выбрать `venv`.
3. **Настройки**: файл `.env` уже есть. Для нового компьютера скопируйте `.env.example` → `.env`.
   - `DATABASE_URL` указывает на PostgreSQL (база `Subtracker` должна существовать).
   - Если `DATABASE_URL` убрать, проект заработает на локальной SQLite без PostgreSQL.
4. **Таблицы**: `Ctrl+Shift+P → Tasks: Run Task → Пересоздать БД с нуля`
   или в терминале `flask --app app init-db --reset`.

   > ⚠️ Старые таблицы из первой версии бэкенда (без полей `period`, `billing_date` и т. д.) не обновятся сами:
   > один раз выполните `--reset`. **Данные в таблицах при этом удалятся.**
5. **Запуск**: `F5` → «SubTracker: Flask (отладка)» (или `python app.py`) → http://127.0.0.1:5000

## Тесты

- Сервер: `python -m unittest tests.test_api -v`
- Фронтенд: `node tests/unit.test.js`
- Ручной чек-лист: `TEST_PLAN.md`

## Без базы данных

`F5` → «SubTracker: заглушка API (без базы)» — тот же сайт, но данные лежат в `data/mock_db.json`.

## Документация

- [`docs/API.md`](docs/API.md): все методы API, коды ответов, правила проверки
- [`docs/DATABASE.md`](docs/DATABASE.md): схема БД, таблицы, ограничения, индексы
- [`docs/DEPLOY.md`](docs/DEPLOY.md): чек-лист релиза, Docker, nginx, переменные окружения
