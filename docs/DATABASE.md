# SubTracker: структура базы данных

СУБД: PostgreSQL (в разработке допустима SQLite). Модели — `models.py` (SQLAlchemy). Таблицы создаёт `flask --app app init-db`.

## Схема

```mermaid
erDiagram
    users ||--o{ subscriptions : "владеет"
    categories ||--o{ subscriptions : "относится"
    subscriptions ||--o{ usage_log : "использования"
    subscriptions ||--o{ payments : "платежи (зарезервировано)"

    users {
        int id PK
        string username UK
        string email UK "может быть NULL"
        string password_hash
        datetime created_at
    }
    categories {
        int id PK
        string name UK
        string icon
    }
    subscriptions {
        int id PK
        int user_id FK
        int category_id FK "может быть NULL"
        string name
        numeric cost
        string currency
        string period
        int period_days "только для custom"
        date billing_date
        date trial_ends_at "может быть NULL"
        date started_at
        datetime created_at
    }
    usage_log {
        int id PK
        int subscription_id FK
        datetime used_at
    }
    payments {
        int id PK
        int subscription_id FK
        numeric amount
        datetime paid_at
    }
```

## Таблицы

### `users` — пользователи
| Колонка | Тип | Ограничения | Описание |
|---|---|---|---|
| `id` | integer | PK | |
| `username` | varchar(50) | NOT NULL, UNIQUE | Логин |
| `email` | varchar(120) | UNIQUE, может быть NULL | Необязательна (форма регистрации её не просит) |
| `password_hash` | varchar(255) | NOT NULL | Хэш пароля (werkzeug); сам пароль не хранится |
| `created_at` | timestamp | | Дата регистрации |

### `categories` — категории
| Колонка | Тип | Ограничения | Описание |
|---|---|---|---|
| `id` | integer | PK | |
| `name` | varchar(50) | NOT NULL, UNIQUE | Название |
| `icon` | varchar(10) | по умолчанию 📦 | Эмодзи |

Заполняется командой `init-db`: Развлечения 🎬, Музыка 🎵, Здоровье 🏋️, Учёба 📚, Другое 📦. Названия должны совпадать с `CATEGORIES` в `static/js/core.js`.

### `subscriptions` — подписки
| Колонка | Тип | Ограничения | Описание |
|---|---|---|---|
| `id` | integer | PK | |
| `user_id` | integer | NOT NULL, FK → `users.id`, ON DELETE CASCADE | Владелец |
| `category_id` | integer | FK → `categories.id`, ON DELETE SET NULL | Категория (NULL трактуется как «Другое») |
| `name` | varchar(100) | NOT NULL | Название |
| `cost` | numeric(10,2) | NOT NULL, **CHECK cost > 0** | Цена за один период |
| `currency` | varchar(3) | по умолчанию `RUB` | Валюта (сейчас всегда рубли) |
| `period` | varchar(10) | NOT NULL, **CHECK** из `week/month/quarter/year/custom` | Период оплаты |
| `period_days` | integer | **CHECK**: для `custom` — 1…3660, иначе NULL | Длина своего периода в днях |
| `billing_date` | date | NOT NULL | Дата списания (якорь) |
| `trial_ends_at` | date | | Конец пробного периода |
| `started_at` | date | NOT NULL | Дата создания подписки |
| `created_at` | timestamp | | Техническая дата записи |

Индекс: `ix_subscriptions_user_id (user_id)` — список подписок пользователя.

### `usage_log` — журнал использований
Каждая строка — одно использование. `usage_count` в API = число строк за текущий месяц, `last_used_at` = максимум `used_at`.

| Колонка | Тип | Ограничения | Описание |
|---|---|---|---|
| `id` | integer | PK | |
| `subscription_id` | integer | NOT NULL, FK → `subscriptions.id`, ON DELETE CASCADE | |
| `used_at` | timestamp | NOT NULL | Когда (время сервера) |

Индекс: `ix_usage_log_subscription_used_at (subscription_id, used_at)` — подсчёт за месяц и «последнее использование».

### `payments` — платежи
Зарезервирована под историю платежей, сейчас API и фронтенд её не используют.

| Колонка | Тип | Ограничения |
|---|---|---|
| `id` | integer | PK |
| `subscription_id` | integer | NOT NULL, FK → `subscriptions.id`, ON DELETE CASCADE |
| `amount` | numeric(10,2) | NOT NULL |
| `paid_at` | timestamp | |

## Каскадное удаление
Удаление пользователя удаляет его подписки; удаление подписки удаляет её `usage_log` и `payments`. Удаление категории не удаляет подписки (`category_id` становится NULL). Каскад реализован и в ORM, и на уровне внешних ключей.

## Важные замечания
- **Время.** Даты и время хранятся без часового пояса, по времени сервера. «Текущий месяц» тоже считается по серверу.
- **Изменение схемы.** `init-db` создаёт только недостающие таблицы и **не изменяет существующие**. Если схема поменялась, на тестовой базе используйте `init-db --reset` (удалит данные!), а на рабочей — миграции (рекомендуется подключить Flask-Migrate/Alembic до первого изменения схемы после релиза).
- **Резервные копии.** `pg_dump -U <user> <db> > backup.sql` (восстановление: `psql -U <user> <db> < backup.sql`).
