from datetime import date, datetime

from flask_login import UserMixin
from flask_sqlalchemy import SQLAlchemy

db = SQLAlchemy()

# Категории, которые знает фронтенд (см. CATEGORIES в static/js/core.js)
DEFAULT_CATEGORIES = [
    ('Развлечения', '🎬'),
    ('Музыка', '🎵'),
    ('Здоровье', '🏋️'),
    ('Учёба', '📚'),
    ('Другое', '📦'),
]
FALLBACK_CATEGORY = 'Другое'
PERIODS = ('week', 'month', 'quarter', 'year', 'custom')


class User(UserMixin, db.Model):
    __tablename__ = 'users'

    id = db.Column(db.Integer, primary_key=True)
    username = db.Column(db.String(50), unique=True, nullable=False)
    # Фронтенд регистрирует только по логину и паролю, поэтому почта необязательна
    email = db.Column(db.String(120), unique=True, nullable=True)
    password_hash = db.Column(db.String(255), nullable=False)
    created_at = db.Column(db.DateTime, default=datetime.now)

    subscriptions = db.relationship(
        'Subscription', backref='user', lazy=True,
        cascade='all, delete-orphan'
    )

    def __repr__(self):
        return f'<User {self.username}>'


class Category(db.Model):
    __tablename__ = 'categories'

    id = db.Column(db.Integer, primary_key=True)
    name = db.Column(db.String(50), unique=True, nullable=False)
    icon = db.Column(db.String(10), default='📦')

    subscriptions = db.relationship('Subscription', backref='category', lazy=True)


class Subscription(db.Model):
    __tablename__ = 'subscriptions'

    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(db.Integer, db.ForeignKey('users.id', ondelete='CASCADE'), nullable=False)
    category_id = db.Column(db.Integer, db.ForeignKey('categories.id', ondelete='SET NULL'), nullable=True)

    name = db.Column(db.String(100), nullable=False)
    # Цена за один период оплаты (не обязательно за месяц)
    cost = db.Column(db.Numeric(10, 2), nullable=False, default=0)
    currency = db.Column(db.String(3), default='RUB')
    # week | month | quarter | year | custom
    period = db.Column(db.String(10), nullable=False, default='month')
    # Только для period = 'custom': длина периода в днях
    period_days = db.Column(db.Integer, nullable=True)
    # Дата какого-либо списания (якорь); следующие даты фронтенд считает сам
    billing_date = db.Column(db.Date, nullable=False)
    # До какой даты подписка бесплатна (NULL — пробного периода нет)
    trial_ends_at = db.Column(db.Date, nullable=True)
    started_at = db.Column(db.Date, nullable=False, default=date.today)
    created_at = db.Column(db.DateTime, default=datetime.now)

    __table_args__ = (
        db.Index('ix_subscriptions_user_id', 'user_id'),
        db.CheckConstraint("period IN ('week', 'month', 'quarter', 'year', 'custom')", name='ck_subscriptions_period'),
        db.CheckConstraint('cost > 0', name='ck_subscriptions_cost_positive'),
        # period_days нужен только для своего периода (1–3660 дней)
        # (в SQL проверка с NULL считается пройденной, поэтому IS NOT NULL / IS NULL пишем явно)
        db.CheckConstraint(
            "(period = 'custom' AND period_days IS NOT NULL AND period_days BETWEEN 1 AND 3660) "
            "OR (period <> 'custom' AND period_days IS NULL)",
            name='ck_subscriptions_period_days',
        ),
    )

    usage_logs = db.relationship(
        'UsageLog', backref='subscription', lazy=True,
        cascade='all, delete-orphan'
    )
    payments = db.relationship(
        'Payment', backref='subscription', lazy=True,
        cascade='all, delete-orphan'
    )


class UsageLog(db.Model):
    """Каждая запись — одно использование подписки."""
    __tablename__ = 'usage_log'

    id = db.Column(db.Integer, primary_key=True)
    subscription_id = db.Column(
        db.Integer, db.ForeignKey('subscriptions.id', ondelete='CASCADE'),
        nullable=False
    )
    used_at = db.Column(db.DateTime, nullable=False, default=datetime.now)

    # Под запросы «сколько раз за месяц» и «когда последний раз»
    __table_args__ = (db.Index('ix_usage_log_subscription_used_at', 'subscription_id', 'used_at'),)


class Payment(db.Model):
    __tablename__ = 'payments'

    id = db.Column(db.Integer, primary_key=True)
    subscription_id = db.Column(db.Integer, db.ForeignKey('subscriptions.id', ondelete='CASCADE'), nullable=False)
    amount = db.Column(db.Numeric(10, 2), nullable=False)
    paid_at = db.Column(db.DateTime, default=datetime.now)
