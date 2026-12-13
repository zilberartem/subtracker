/* ==========================================================================
   SubTracker — settings.js (страница «Настройки»)
   Профиль и смена пароля.
   ========================================================================== */
(function () {
    'use strict';

    const form = document.getElementById('passwordForm');
    if (!form || !window.SubTracker) return;

    const { api, formatDate } = window.SubTracker;

    const alertBox = document.getElementById('settingsAlert');
    const currentInput = document.getElementById('currentPassword');
    const newInput = document.getElementById('newPassword');
    const repeatInput = document.getElementById('repeatPassword');
    const saveBtn = document.getElementById('passwordSaveBtn');

    function showAlert(message, type) {
        alertBox.textContent = message;
        alertBox.className = `alert alert-${type}`;
    }

    // Профиль
    async function loadProfile() {
        try {
            const me = await api.me();
            document.getElementById('profileUsername').textContent = me.username || '—';
            document.getElementById('profileCreated').textContent = formatDate(me.created_at);
        } catch (err) {
            document.getElementById('profileUsername').textContent = '—';
            document.getElementById('profileCreated').textContent = '—';
        }
    }

    // Смена пароля
    form.addEventListener('submit', async function (e) {
        e.preventDefault();

        if (newInput.value.length < 6) {
            showAlert('Новый пароль должен быть не короче 6 символов.', 'danger');
            return;
        }
        if (newInput.value !== repeatInput.value) {
            showAlert('Пароли не совпадают.', 'danger');
            return;
        }

        saveBtn.disabled = true;
        try {
            await api.changePassword(currentInput.value, newInput.value);
            showAlert('Пароль изменён.', 'success');
            form.reset();
        } catch (err) {
            showAlert(err.message || 'Не удалось изменить пароль.', 'danger');
        } finally {
            saveBtn.disabled = false;
        }
    });

    // Уведомления
    const N = window.SubTracker.notifications;
    if (N) {
        const pay = document.getElementById('prefPayments');
        const days = document.getElementById('prefDays');
        const digest = document.getElementById('prefDigest');
        const checkin = document.getElementById('prefCheckin');
        const system = document.getElementById('prefSystem');
        const hint = document.getElementById('systemHint');

        function load() {
            const p = N.getPrefs();
            pay.checked = p.payments;
            days.value = String(p.daysBefore);
            days.disabled = !p.payments;
            digest.checked = p.digest;
            checkin.checked = p.checkin;
            const granted = N.systemSupported() && Notification.permission === 'granted';
            system.checked = p.system && granted;
            if (!N.systemSupported()) { system.disabled = true; hint.textContent = 'Ваш браузер не поддерживает системные уведомления.'; }
            else if (Notification.permission === 'denied') { system.disabled = true; hint.textContent = 'Уведомления запрещены в настройках браузера.'; }
        }
        pay.addEventListener('change', () => { N.setPrefs({ payments: pay.checked }); load(); });
        days.addEventListener('change', () => N.setPrefs({ daysBefore: Number(days.value) }));
        digest.addEventListener('change', () => N.setPrefs({ digest: digest.checked }));
        checkin.addEventListener('change', () => N.setPrefs({ checkin: checkin.checked }));
        system.addEventListener('change', async () => {
            if (system.checked) {
                const res = await N.requestSystemPermission();
                N.setPrefs({ system: res === 'granted' });
            } else {
                N.setPrefs({ system: false });
            }
            load();
        });
        load();
    }

    loadProfile();
})();
