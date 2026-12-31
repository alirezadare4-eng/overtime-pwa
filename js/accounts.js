import { DB } from './db.js';
export const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

function panel(id, title, contents) {
    const el = document.createElement('div');
    el.id = id; el.className = 'account-screen';
    el.innerHTML = `<section class="account-card" dir="rtl"><h2>${title}</h2>${contents}</section>`;
    document.body.appendChild(el);
    return el;
}

export async function ensureAccount() {
    try { return await DB.init(); } catch { /* Show login screen */ }

    return new Promise(resolve => {
        const el = panel('accountLogin', 'ورود به سامانه اضافه‌کاری', `
            <form id="accountLoginForm">
                <label>نام کاربری<input class="form-input" name="username" autocomplete="username" required dir="ltr"></label>
                <label>رمز عبور<input class="form-input" name="password" type="password" autocomplete="current-password" required></label>
                <p class="account-error" role="alert" id="manualLoginError"></p>
                <button class="account-button">ورود</button>
            </form>`);
        el.querySelector('#accountLoginForm').onsubmit = async event => {
            event.preventDefault();
            const form = event.currentTarget, button = form.querySelector('button');
            const err = el.querySelector('#manualLoginError');
            button.disabled = true;
            if (err) err.textContent = '';
            try {
                const user = await DB.login(form.username.value.trim(), form.password.value);
                form.password.value = '';
                el.remove();
                resolve(user);
            } catch (error) {
                if (err) err.textContent = error.message;
            } finally {
                button.disabled = false;
            }
        };
    });
}

export async function accountPanel() {
    document.getElementById('accountPanel')?.remove();
    const isAdmin = DB.user.role === 'admin';
    const units = DB.user.department ? [DB.user.department] : ['اداری','برنامه‌نویسی','پشتیبانی','سپکام'];
    const unitOptions = units.map(unit=>`<option>${escapeHtml(unit)}</option>`).join('');
    const el = panel('accountPanel', 'حساب کاربری', `
        <div style="background: rgba(255,255,255,0.03); border: 1px solid #334155; border-radius: 12px; padding: 12px; margin-bottom: 14px;">
            <p style="font-weight: bold; font-size: 1rem; margin: 0 0 4px;">${escapeHtml(DB.user.name)}</p>
            <span style="font-size: 0.8rem; color: ${isAdmin ? 'var(--color-yellow, #f59e0b)' : 'var(--color-green, #10b981)'};">
                ${isAdmin ? 'سرپرست' : 'کارمند'} · ${escapeHtml(DB.user.department || 'بدون تخصیص واحد')}
            </span>
        </div>

        <form id="changeOwnPassword">
            <h3>تغییر رمز عبور خودم</h3>
            <label>رمز فعلی<input class="form-input" type="password" name="currentPassword" autocomplete="current-password" required></label>
            <label>رمز جدید<input class="form-input" type="password" name="newPassword" autocomplete="new-password" minlength="4" required></label>
            <button class="account-button">ذخیره رمز و خروج از حساب</button>
        </form>

        ${isAdmin ? `
            <hr style="border: 0; border-top: 1px solid #334155; margin: 18px 0;">
            <div id="adminUserManagementSection">
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px;">
                    <h3 style="margin: 0;">👥 مدیریت پرسنل کارگاه</h3>
                    <button type="button" id="btnToggleAddUser" class="btn-sup-action btn-sup-approve" style="font-size: 0.75rem; padding: 4px 8px; flex: none;">
                        + افزودن کاربر جدید
                    </button>
                </div>

                <div id="addUserBox" style="display: none; background: rgba(16, 185, 129, 0.05); border: 1px dashed rgba(16, 185, 129, 0.3); border-radius: 10px; padding: 12px; margin-bottom: 12px;">
                    <form id="createEmployee">
                        <h4 style="margin: 0 0 10px; font-size: 0.85rem; color: #34d399;">مشخصات پرسنل جدید</h4>
                        <label>نام و نام خانوادگی<input class="form-input" name="name" placeholder="مثلاً: علی رضایی" required maxlength="100"></label>
                        <label>نام کاربری لاتین<input class="form-input" name="username" placeholder="مثلاً: ali.rezaei" dir="ltr" pattern="[a-zA-Z0-9_.-]{3,40}" required autocomplete="off"></label>
                        <label>نقش<select class="form-input" name="role" required><option value="employee">کارمند</option><option value="admin">سرپرست</option></select></label>
                        <label>واحد سازمانی<select class="form-input" name="department" required>${DB.user.department ? '' : '<option value="">انتخاب واحد</option>'}${unitOptions}</select></label>
                        <label>رمز اولیه<input class="form-input" type="password" name="password" minlength="4" autocomplete="new-password" placeholder="حداقل ۴ حرف" required></label>
                        <button class="account-button" style="margin-top: 8px;">ساخت حساب کاربری</button>
                    </form>
                </div>

                <div id="usersListContainer" style="display: flex; flex-direction: column; gap: 8px; margin-bottom: 14px;">
                    <!-- لیست کاربران با دکمه تغییر رمز و حذف -->
                </div>

                <form id="resetEmployee" style="background: rgba(255,255,255,0.02); padding: 12px; border-radius: 8px; border: 1px solid #334155;">
                    <h4 style="margin: 0 0 8px; font-size: 0.85rem;">تغییر رمز پرسنل</h4>
                    <label>انتخاب کارمند<select class="form-input" name="userId" id="resetUserSelect" required></select></label>
                    <label>رمز جدید<input class="form-input" type="password" name="newPassword" minlength="4" autocomplete="new-password" placeholder="حداقل ۴ حرف" required></label>
                    <button class="account-button" style="margin-top: 6px;">تغییر رمز و ابطال نشست‌ها</button>
                </form>
            </div>
        ` : ''}

        <p class="account-error" role="status" id="accountStatusMessage" style="margin-top: 12px;"></p>
        <div class="account-actions" style="margin-top: 16px;">
            <button id="accountClose" class="account-button">بستن</button>
            <button id="accountLogout" class="account-button secondary">خروج از حساب</button>
        </div>`);

    const message = el.querySelector('#accountStatusMessage');
    const run = async (form, fn) => {
        const button = form.querySelector('button'); button.disabled = true;
        try { await fn(); } catch (e) { message.textContent = e.message; }
        finally { button.disabled = false; }
    };

    el.querySelector('#accountClose').onclick = () => el.remove();
    el.querySelector('#accountLogout').onclick = async () => { await DB.request('logout', {}); location.reload(); };

    el.querySelector('#changeOwnPassword').onsubmit = event => {
        event.preventDefault(); const f = event.currentTarget;
        run(f, async () => { await DB.request('password', {currentPassword: f.currentPassword.value, newPassword: f.newPassword.value}); location.reload(); });
    };

    if (isAdmin) {
        const userContainer = el.querySelector('#usersListContainer');
        const select = el.querySelector('#resetUserSelect');
        const addUserBox = el.querySelector('#addUserBox');
        el.querySelector('#btnToggleAddUser').onclick = () => {
            addUserBox.style.display = addUserBox.style.display === 'none' ? 'block' : 'none';
        };

        const refreshUsers = async () => {
            const users = await DB.getUsers();
            select.replaceChildren();
            userContainer.replaceChildren();

            users.forEach(u => {
                const isUserAdmin = u.role === 'admin';
                // پر کردن select برای ریست پسورد
                if (!isUserAdmin) {
                    const o = document.createElement('option');
                    o.value = u.id;
                    o.textContent = `${u.name} (${u.username})`;
                    select.appendChild(o);
                }

                // ساخت ردیف در لیست کاربران
                const item = document.createElement('div');
                item.className = 'user-manage-item';
                item.style.cssText = 'display: flex; justify-content: space-between; align-items: center; background: rgba(255,255,255,0.03); padding: 8px 12px; border-radius: 8px; border: 1px solid #334155; font-size: 0.82rem;';
                item.innerHTML = `
                    <div>
                        <span style="font-weight: bold;">${escapeHtml(u.name)}</span>
                        <span style="color: var(--text-muted); font-size: 0.75rem; margin-right: 6px;">(${escapeHtml(u.username)})</span>
                        <span style="font-size: 0.72rem; padding: 2px 6px; border-radius: 4px; margin-right: 4px; ${isUserAdmin ? 'background: rgba(245, 158, 11, 0.2); color: #fbbf24;' : 'background: rgba(16, 185, 129, 0.2); color: #34d399;'}">
                            ${isUserAdmin ? 'سرپرست' : 'کارمند'}
                        </span>
                    </div>
                    <div style="display: flex; gap: 6px;">
                        ${!isUserAdmin ? `
                            <button type="button" class="btn-sup-action btn-sup-reject" style="padding: 3px 8px; font-size: 0.72rem;" data-del-id="${u.id}" data-del-name="${escapeHtml(u.name)}">
                                🗑️ حذف
                            </button>
                        ` : ''}
                    </div>
                `;

                if (!isUserAdmin) {
                    item.querySelector('[data-del-id]').onclick = async () => {
                        if (confirm(`آیا از حذف حساب "${u.name}" و ابطال دسترسی او اطمینان دارید؟`)) {
                            try {
                                await DB.deleteUser(u.id);
                                message.textContent = `حساب ${u.name} حذف شد.`;
                                await refreshUsers();
                            } catch (e) {
                                message.textContent = e.message;
                            }
                        }
                    };
                }

                if (!DB.user.department && !u.department && !isUserAdmin) {
                    const form = document.createElement('form');
                    form.innerHTML = `<label>تخصیص واحد<select name="department" required><option value="">انتخاب واحد</option>${unitOptions}</select></label><button>ذخیره واحد</button>`;
                    form.onsubmit = event => {
                        event.preventDefault();
                        run(form, async () => {
                            await DB.request(`users/${u.id}/assign`,{department:form.department.value});
                            await refreshUsers();
                            message.textContent = 'واحد کارمند ثبت شد.';
                        });
                    };
                    item.append(form);
                }
                userContainer.appendChild(item);
            });
        };

        await refreshUsers();

        el.querySelector('#createEmployee').onsubmit = event => {
            event.preventDefault(); const f = event.currentTarget;
            run(f, async () => {
                await DB.createUser(f.elements.name.value, f.username.value, f.password.value, f.elements.role.value, f.elements.department.value);
                f.reset();
                addUserBox.style.display = 'none';
                message.textContent = 'حساب کاربری با موفقیت ساخته شد ✓';
                await refreshUsers();
            });
        };

        el.querySelector('#resetEmployee').onsubmit = event => {
            event.preventDefault(); const f = event.currentTarget;
            run(f, async () => {
                await DB.resetUserPassword(Number(f.userId.value), f.newPassword.value);
                f.newPassword.value = '';
                message.textContent = 'رمز عبور با موفقیت تغییر کرد و کلیه نشست‌ها پایان یافتند ✓';
            });
        };
    }
}

window.addEventListener('unhandledrejection', event => {
    event.preventDefault();
    const text = event.reason?.message || 'عملیات انجام نشد.';
    if (window.App) window.App.showToast(text); else alert(text);
});

window.addEventListener('session-expired', () => {
    if (DB.user) { DB.user = null; location.reload(); }
});
