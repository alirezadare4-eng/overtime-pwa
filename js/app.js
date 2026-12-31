import { DB } from './db.js';
import { ensureAccount, accountPanel, escapeHtml } from './accounts.js';
import { Jalali } from './jalali.js';
import { OvertimeEngine } from './overtime.js';
import { PushManager } from './push.js';
import { Exporter } from './export.js';

const WORK_TYPES = { office: '🏢 در شرکت', remote: '🏠 دورکاری', mission: '🚗 ماموریت' };

class OvertimeApp {
    constructor() {
        this.currentTab = 'tabHome';
        this.activeEntry = null;
        this.dashboardVersion = 0;
        this.pendingStart = null;
        this.liveTimerInterval = null;
        this.selectedReasonEntryId = null;
        this.editingEntryId = null;
        this.currentSupervisorFilter = 'pending';
        this.isSupervisorLoggedIn = false;
        this.lastGeoResult = null;
        this.selectedWorkType = 'office';
        this.workFormKey = null;
        this.selectedSupervisorUser = '';
        this.selectedRequests = new Set();
        this.supervisorRender = 0;
    }

    async init() {
        await ensureAccount();
        // ۱. ثبت سرویس ورکر برای کش آفلاین و Push
        if ('serviceWorker' in navigator) {
            try {
                await navigator.serviceWorker.register('/sw.js');
                console.log('Service Worker Registered.');
            } catch (err) {
                console.warn('SW registration failed:', err);
            }
        }

        // ۲. نمایش تاریخ جاری در هدر
        const headerDate = document.getElementById('headerDateText');
        if (headerDate) {
            headerDate.textContent = Jalali.formatJalaliDateFull(new Date());
        }

        // ۳. بررسی وضعیت احراز هویت قبلی سرپرست در session
        this.isSupervisorLoggedIn = DB.user.role === 'admin';
        document.body.dataset.role = DB.user.role;

        // ۴. بررسی و نمایش نام پرسنل
        const settings = await DB.getAllSettings();
        this.updateHeaderEmployeeName(settings.employeeName);
        document.getElementById('btnEmployeeProfile').title = 'حساب کاربری، تغییر رمز و مدیریت پرسنل';
        if (DB.user.role === 'admin') {
            document.getElementById('punchHint').textContent = 'حساب سرپرست فعال است. جهت تأییدات از تب کارتابل استفاده کنید.';
            const navSup = document.getElementById('navItemSupervisor');
            if (navSup) navSup.style.display = 'flex';
            setTimeout(() => this.switchTab('tabSupervisor'), 100);
        }


        // ۶. اتصال رویدادهای کاربر و دکمه‌ها
        this.bindEvents();


        // ۸. بارگذاری اولیه داشبورد
        await this.refreshDashboard();

        // ۹. بررسی اولیه: اگر نام پرسنل خالی است، مودال باز شود
        if (!settings.employeeName || settings.employeeName.trim() === '') {
            setTimeout(() => this.openEmployeeNameModal(), 600);
        }

        // ۱۰. شروع تایمر زنده هر ۱ ثانیه
        this.startLiveTicker();

        // ۱۱. بررسی پارامترهای آدرس (مثلاً باز شدن از روی نوتیفیکیشن یا میانبر گوشی)
        this.handleUrlActions();
    }

    // ==================== نام پرسنل ====================
    updateHeaderEmployeeName(name) {
        const el = document.getElementById('headerEmployeeName');
        if (el) {
            el.textContent = name && name.trim() ? name : 'نام پرسنل';
        }
    }

    openEmployeeNameModal() { return accountPanel(); }

    closeEmployeeNameModal() {
        const modal = document.getElementById('employeeNameModal');
        if (modal) modal.classList.remove('open');
    }

    async saveEmployeeNameFromModal() { return accountPanel(); }

    currentWorkType() {
        return this.activeEntry?.workType || (this.activeEntry ? 'office' : this.selectedWorkType);
    }

    syncMissionTracking(type) {
        const status = document.getElementById('missionTracking');
        status.hidden = type !== 'mission';
        const id = type === 'mission' && this.activeEntry?.id;
        if (this.trackingId === id && id) return;
        if (this.watchId != null) navigator.geolocation.clearWatch(this.watchId);
        this.watchId = null;
        this.trackingId = id;
        if (!id) {
            status.textContent = 'در مأموریت، مسیر GPS برای سرپرست ثبت می‌شود. صفحه را باز و گوشی را روشن نگه دارید.';
            return;
        }
        if (!window.isSecureContext || !navigator.geolocation) {
            status.textContent = 'ردیابی فعال نیست. نشانی HTTPS شرکت را روی گوشی باز کنید.';
            return;
        }
        status.textContent = 'در انتظار مجوز و موقعیت GPS گوشی…';
        let lastSent = 0;
        this.watchId = navigator.geolocation.watchPosition(async position => {
            if (this.trackingId !== id || position.timestamp-lastSent < 5000) return;
            lastSent = position.timestamp;
            const {latitude:lat, longitude:lng, accuracy} = position.coords;
            try {
                await DB.request(`entries/${id}/track`, {lat,lng,accuracy,capturedAt:new Date(position.timestamp).toISOString()});
                if (this.trackingId === id) status.textContent = 'ردیابی مأموریت فعال است. آخرین ثبت: ' + new Date(position.timestamp).toLocaleTimeString('fa-IR');
            } catch (err) {
                if (this.trackingId === id) status.textContent = err.message;
            }
        }, err => {
            if (this.trackingId === id) status.textContent = err.code === 1 ? 'مجوز موقعیت داده نشد. دسترسی مکان را فعال و صفحه را تازه کنید.' : 'موقعیت گوشی فعلاً در دسترس نیست.';
        }, {enableHighAccuracy:true, maximumAge:0, timeout:30000});
    }

    async showMissionRoute(id) {
        const dialog = document.createElement('dialog');
        dialog.style.cssText = 'width:min(90vw,540px);padding:1rem;border-radius:12px';
        dialog.innerHTML = '<button>بستن</button><p role="status">در حال دریافت مسیر…</p><canvas width="480" height="300" style="width:100%"></canvas>';
        document.body.append(dialog);
        dialog.querySelector('button').onclick = () => dialog.close();
        dialog.showModal();
        const refresh = async () => {
            try {
                const points = await DB.request(`entries/${id}/track`);
                if (!dialog.open) return;
                const last = points.at(-1);
                dialog.querySelector('p').textContent = last ? `آخرین موقعیت: ${last.lat.toFixed(5)}, ${last.lng.toFixed(5)} • ${new Date(last.captured*1000).toLocaleTimeString('fa-IR')} • دقت ${Math.round(last.accuracy)} متر` : 'هنوز موقعیتی ثبت نشده است.';
                if (!last) return;
                const ctx = dialog.querySelector('canvas').getContext('2d');
                const scale = Math.cos(last.lat*Math.PI/180);
                const coords = points.map(p => [p.lng*scale, p.lat]);
                let west=Infinity,east=-Infinity,south=Infinity,north=-Infinity;
                for (const [x,y] of coords) { west=Math.min(west,x); east=Math.max(east,x); south=Math.min(south,y); north=Math.max(north,y); }
                const zoom=Math.min(440/Math.max(east-west,0.00001),260/Math.max(north-south,0.00001));
                ctx.clearRect(0,0,480,300); ctx.beginPath(); ctx.strokeStyle='#187455'; ctx.lineWidth=3;
                let x,y;
                for (const [i,p] of coords.entries()) {
                    x=240+(p[0]-(west+east)/2)*zoom; y=150-(p[1]-(north+south)/2)*zoom;
                    if (i) ctx.lineTo(x,y); else ctx.moveTo(x,y);
                }
                ctx.stroke(); ctx.beginPath(); ctx.arc(x,y,5,0,2*Math.PI); ctx.fill();
            } catch (e) { dialog.querySelector('p').textContent=e.message; }
            finally { if (dialog.open) dialog.refreshTimer=setTimeout(refresh,10000); }
        };
        dialog.onclose=()=>{clearTimeout(dialog.refreshTimer); dialog.remove();};
        refresh();
    }

    renderWorkControls() {
        const type = this.currentWorkType();
        this.syncMissionTracking(type);
        const key = `${this.activeEntry?.id ?? 'new'}:${type}`;
        const input = document.getElementById('workText');
        if (this.workFormKey !== key) {
            input.value = '';
            document.getElementById('missionDestination').value = '';
            this.workFormKey = key;
        }
        document.querySelectorAll('[data-work-type]').forEach(button => {
            const selected = button.dataset.workType === type;
            button.classList.toggle('selected', selected);
            button.setAttribute('aria-pressed', String(selected));
            button.disabled = !!this.activeEntry || !!this.punchBusy;
        });
        if (type === 'office') {
            document.getElementById('workTextGroup').hidden = true;
        } else {
            document.getElementById('workTextGroup').hidden = !!this.activeEntry;
            document.getElementById('workTextLabel').textContent = this.activeEntry ? 'گزارش کار انجام‌شده' : 'شرح کار';
            input.placeholder = this.activeEntry ? 'شرح کار انجام‌شده (برای اضافه‌کاری الزامی)' : 'شرح کار (اختیاری)';
            input.minLength = 0;
        }
        document.getElementById('missionDestinationGroup').hidden = type !== 'mission' || !!this.activeEntry;
        input.disabled = !!this.punchBusy;
        document.getElementById('missionDestination').disabled = !!this.punchBusy;
        document.getElementById('workTypeLockNote').textContent = this.activeEntry ? 'نوع محل کار تا پایان این تردد قابل تغییر نیست.' : '';
    }


    // ==================== اتصال رویدادها (Event Listeners) ====================
    bindEvents() {
        document.querySelectorAll('[data-work-type]').forEach(button => {
            button.addEventListener('click', () => {
                if (this.activeEntry || this.punchBusy) return;
                this.selectedWorkType = button.dataset.workType;
                this.renderWorkControls();
            });
        });
        // ۱. دکمه بسیار بزرگ ورود / خروج
        const bigBtn = document.getElementById('bigPunchButton');
        if (bigBtn) {
            bigBtn.addEventListener('click', () => this.handleBigButtonClick());
        }

        // ۲. ناوبری تب‌های پایین صفحه
        document.querySelectorAll('.nav-item').forEach(btn => {
            btn.addEventListener('click', (e) => {
                const targetTab = btn.getAttribute('data-tab');
                this.switchTab(targetTab);
            });
        });

        // ۳. مشخصات پرسنل در هدر
        document.getElementById('btnEmployeeProfile')?.addEventListener('click', () => {
            accountPanel();
        });

        // ۴. ورود سرپرست و کارتابل تاییدیه
        document.getElementById('btnOpenSupervisorLogin')?.addEventListener('click', () => {
            if (this.isSupervisorLoggedIn) {
                this.switchTab('tabSupervisor');
            } else {
                this.openSupervisorLoginModal();
            }
        });
        document.getElementById('btnCloseSupervisorLogin')?.addEventListener('click', () => {
            this.closeSupervisorLoginModal();
        });
        document.getElementById('btnSubmitSupervisorLogin')?.addEventListener('click', () => {
            this.handleSupervisorLogin();
        });

        // کارتابل سرپرست
        document.getElementById('btnSupervisorTabLogout')?.addEventListener('click', () => {
            this.handleSupervisorLogout();
        });
        document.getElementById('supTabPendingMain')?.addEventListener('click', () => {
            this.filterSupervisorCards('pending');
        });
        document.getElementById('supTabAllMain')?.addEventListener('click', () => {
            this.filterSupervisorCards('all');
        });
        document.getElementById('btnOpenUserMgmtFromTab')?.addEventListener('click', () => {
            accountPanel();
        });
        document.getElementById('btnRefreshPresence')?.addEventListener('click', () => {
            this.renderLivePresence();
        });
        document.getElementById('btnBulkApproveMain')?.addEventListener('click', () => {
            this.handleBulkApprove();
        });
        for (const id of ['supEmployeeFilterMain','supervisorDate']) {
            document.getElementById(id).onchange = () => {
                this.selectedSupervisorUser = document.getElementById('supEmployeeFilterMain').value;
                this.selectedRequests.clear();
                this.updateBatchButton();
                this.renderSupervisorCards(this.currentSupervisorFilter);
            };
        }
        document.getElementById('supervisorCardsContainerMain').onchange = event => {
            const box = event.target.closest('[data-request]');
            if (!box) return;
            const id = Number(box.dataset.request);
            if (box.checked) this.selectedRequests.add(id); else this.selectedRequests.delete(id);
            this.updateBatchButton();
        };
        document.querySelectorAll('[data-page]').forEach(button => button.onclick = () => {
            button.closest('details').open = false;
            this.switchTab(button.dataset.page);
        });
        document.getElementById('btnCloseCustomApproveModal')?.addEventListener('click', () => {
            document.getElementById('customApproveModal')?.classList.remove('open');
        });
        document.getElementById('btnSubmitCustomApprove')?.addEventListener('click', () => {
            this.submitCustomApprove();
        });
        document.getElementById('btnCloseSupervisorPanel')?.addEventListener('click', () => {
            this.closeSupervisorPanel();
        });
        document.getElementById('btnSupervisorLogout')?.addEventListener('click', () => {
            this.handleSupervisorLogout();
        });
        document.getElementById('supTabPending')?.addEventListener('click', () => {
            this.filterSupervisorCards('pending');
        });
        document.getElementById('supTabAll')?.addEventListener('click', () => {
            this.filterSupervisorCards('all');
        });

        // ۵. هشدارهای بالای صفحه اصلی
        document.getElementById('btnOpenMissingReason')?.addEventListener('click', () => {
            this.openReasonModal(this.selectedReasonEntryId);
        });

        document.getElementById('btnResolveStaleCheckIn')?.addEventListener('click', () => {
            this.openStaleModal();
        });

        // ۶. مودال ثبت دلیل اضافه کاری
        document.getElementById('btnCloseReasonModal')?.addEventListener('click', () => this.closeReasonModal());
        document.getElementById('btnSubmitReason')?.addEventListener('click', () => this.submitReason().catch(err => this.showToast(err.message)));

        // کلیک روی تگ‌های آماده دلیل
        document.querySelectorAll('.quick-tag').forEach(tag => {
            tag.addEventListener('click', () => {
                const text = tag.getAttribute('data-tag');
                const input = document.getElementById('reasonTextInput');
                if (input) input.value = text;
            });
        });

        // ۷. مودال ثبت دستی تردد
        document.getElementById('btnManualAdd')?.addEventListener('click', () => this.openManualModal());
        document.getElementById('btnCloseManualModal')?.addEventListener('click', () => this.closeManualModal());
        document.getElementById('btnSubmitManualEntry')?.addEventListener('click', () => this.submitManualEntry());

        // ۸. مودال حل تردد فراموش‌شده روز قبل
        document.getElementById('btnCloseStaleModal')?.addEventListener('click', () => this.closeStaleModal());
        document.getElementById('btnSubmitStaleCheckOut')?.addEventListener('click', () => this.submitStaleCheckOut());

        // ۹. بخش گزارش ماهانه و فیلتر
        document.getElementById('reportMonthSelect')?.addEventListener('change', (e) => {
            this.renderReports(e.target.value);
        });

        document.getElementById('btnExportCsv')?.addEventListener('click', () => this.handleExportCsv());
        document.getElementById('btnPrintReport')?.addEventListener('click', () => Exporter.printMonthlyReport());

        // ۱۰. بخش تنظیمات
        document.getElementById('btnSaveSettings')?.addEventListener('click', () => this.saveSettings());
        document.getElementById('btnEnablePush')?.addEventListener('click', () => this.handlePushToggle());
        document.getElementById('btnTestPush')?.addEventListener('click', () => PushManager.sendTestNotification());


        // ۱۲. بستن مودال‌ها با کلیک روی پس‌زمینه تیره (Backdrop click)
        document.querySelectorAll('.modal-overlay').forEach(overlay => {
            overlay.addEventListener('click', (e) => {
                if (e.target === overlay) {
                    overlay.classList.remove('open');
                }
            });
        });
    }

    // ==================== حضور زنده و خلاصه کارتابل سرپرست ====================
    async renderLivePresence() {
        const container = document.getElementById('livePresenceContainer');
        if (!container) return;
        try {
            const list = await DB.getPresence();
            if (!list || list.length === 0) {
                container.innerHTML = '<div style="color: var(--text-muted); font-size: 0.8rem; text-align: center; grid-column: 1/-1; padding: 10px;">هیچ پرسنلی در سامانه ثبت نشده است.</div>';
                return;
            }

            container.innerHTML = list.map(user => {
                let statusClass = 'status-offline';
                let tagClass = 'offline';
                let tagText = '⚪ آفلاین';
                let durationText = '';
                let timeText = '';

                if (user.status === 'office') {
                    statusClass = 'status-office';
                    tagClass = 'office';
                    tagText = '🏢 در شرکت';
                } else if (user.status === 'remote') {
                    statusClass = 'status-remote';
                    tagClass = 'remote';
                    tagText = '🏠 دورکاری';
                } else if (user.status === 'mission') {
                    statusClass = 'status-mission';
                    tagClass = 'mission';
                    tagText = '🚗 مأموریت';
                }

                if (user.status !== 'offline' && user.checkIn) {
                    const inDate = new Date(user.checkIn);
                    timeText = `ورود: ${Jalali.formatTime(inDate)}`;
                    if (user.elapsedMinutes != null) {
                        durationText = `⏳ ${Jalali.formatMinutes(user.elapsedMinutes)}`;
                    }
                }

                return `
                    <div class="presence-card ${statusClass}">
                        <div class="presence-card-top">
                            <span class="presence-name">${escapeHtml(user.name)}</span>
                            <span class="presence-tag ${tagClass}">${tagText}</span>
                        </div>
                        ${user.workType === "mission" ? `<button onclick="window.App.showMissionRoute(${Number(user.entryId)})">مسیر زنده مأموریت</button>` : ""}
                        ${timeText ? `<span class="presence-time">${timeText}</span>` : ''}
                        ${durationText ? `<span class="presence-duration">${durationText}</span>` : ''}
                    </div>
                `;
            }).join('');
        } catch (e) {
            container.innerHTML = `<div style="color: var(--text-muted); font-size: 0.78rem;">عدم دسترسی به وضعیت حضور: ${escapeHtml(e.message)}</div>`;
        }
    }

    async renderSupervisorSummary(pendingEntries, settings) {
        const countBox = document.getElementById('supSummaryCount');
        const otBox = document.getElementById('supSummaryOtHours');
        const payoutBox = document.getElementById('supSummaryPayout');

        const count = pendingEntries.length;
        let totalOtMins = 0;
        pendingEntries.forEach(e => {
            totalOtMins += (e.overtimeMinutes || 0);
        });

        if (countBox) countBox.textContent = `${Jalali.toPersianDigits(count)} مورد`;
        if (otBox) otBox.textContent = Jalali.formatMinutes(totalOtMins);


        if (payoutBox && settings) {
            const otHours = totalOtMins / 60;
            const payout = Math.round(otHours * (settings.hourlyRate || 0) * (settings.overtimeMultiplier || 1.4));
            payoutBox.textContent = `${Jalali.formatCurrency(payout)} تومان`;
        }
    }

    updateBatchButton() {
        const count = this.selectedRequests.size;
        document.getElementById('bulkApproveCount').textContent = Jalali.toPersianDigits(count);
        document.getElementById('btnBulkApproveMain').disabled = !count || this.bulkBusy;
    }

    async handleBulkApprove() {
        if (DB.user.role !== 'admin' || this.bulkBusy || !this.selectedRequests.size) return;
        const ids = [...this.selectedRequests];
        if (!confirm(`تأیید ${Jalali.toPersianDigits(ids.length)} درخواست انتخاب‌شده؟`)) return;
        this.bulkBusy = true;
        this.updateBatchButton();
        try {
            const result = await DB.batchApprove(ids);
            this.selectedRequests.clear();
            this.showToast(`${Jalali.toPersianDigits(result.approvedCount)} درخواست تأیید شد.`);
        } catch (err) { this.showToast(err.message); }
        finally {
            this.bulkBusy = false;
            await this.renderSupervisorCards(this.currentSupervisorFilter);
            this.updateBatchButton();
        }
    }

    openSupervisorLoginModal() {
        const modal = document.getElementById('supervisorLoginModal');
        const passInput = document.getElementById('supervisorPasswordInput');
        const err = document.getElementById('supervisorLoginError');
        if (err) err.style.display = 'none';
        if (passInput) passInput.value = '';
        if (modal) modal.classList.add('open');
        if (passInput) setTimeout(() => passInput.focus(), 200);
    }

    closeSupervisorLoginModal() {
        const modal = document.getElementById('supervisorLoginModal');
        if (modal) modal.classList.remove('open');
    }

    async handleSupervisorLogin() {
        const username = document.getElementById('supervisorUsernameInput').value.trim();
        const password = document.getElementById('supervisorPasswordInput').value;
        const err = document.getElementById('supervisorLoginError');
        try { await DB.login(username, password); location.reload(); }
        catch (e) { err.textContent = e.message; err.style.display = 'block'; }
    }

    async handleSupervisorLogout() {
        await DB.request('logout', {}); location.reload();
    }

    async openSupervisorPanel() {
        if (DB.user.role !== 'admin') throw new Error('فقط سرپرست مجاز است.');
        const modal = document.getElementById('supervisorPanelModal');
        if (modal) modal.classList.add('open');
        await this.filterSupervisorCards(this.currentSupervisorFilter);
    }

    closeSupervisorPanel() {
        const modal = document.getElementById('supervisorPanelModal');
        if (modal) modal.classList.remove('open');
    }

    async filterSupervisorCards(filter) {
        if (this.currentSupervisorFilter !== filter) this.selectedRequests.clear();
        this.currentSupervisorFilter = filter;
        const tabs = [
            { pending: document.getElementById('supTabPending'), all: document.getElementById('supTabAll') },
            { pending: document.getElementById('supTabPendingMain'), all: document.getElementById('supTabAllMain') }
        ];

        tabs.forEach(t => {
            if (filter === 'pending') {
                t.pending?.classList.add('active');
                t.all?.classList.remove('active');
            } else {
                t.all?.classList.add('active');
                t.pending?.classList.remove('active');
            }
        });

        await this.renderSupervisorCards(filter);
    }

    async renderSupervisorCards(filter) {
        const container = document.getElementById('supervisorCardsContainer');
        const containerMain = document.getElementById('supervisorCardsContainerMain');
        const countBadge = document.getElementById('supPendingCount');
        const countBadgeMain = document.getElementById('supPendingCountMain');
        const navBadge = document.getElementById('navSupervisorBadge');
        const supPendingBadge = document.getElementById('supervisorPendingBadge');

        const version = ++this.supervisorRender;
        containerMain.replaceChildren();
        const [records,users,settings] = await Promise.all([DB.getAdminEntries(), DB.getUsers(), DB.getAllSettings()]);
        if (version !== this.supervisorRender) return;
        const employeeSelect = document.getElementById('supEmployeeFilterMain');
        const employees = new Map(records.map(e => [e.userId,e.employeeName]));
        for (const u of users.filter(u => u.role === 'employee')) employees.set(u.id,u.name);
        employeeSelect.replaceChildren(new Option('همه کارکنان',''));
        for (const [id,name] of employees) employeeSelect.add(new Option(name+' · '+Jalali.toPersianDigits(id),String(id)));
        employeeSelect.value = this.selectedSupervisorUser;
        const dates = document.getElementById('supervisorDate');
        const selectedDate = dates.value;
        dates.replaceChildren(new Option('همه تاریخ‌ها',''));
        for (const date of [...new Set(records.map(e=>e.date))].sort().reverse()) dates.add(new Option(Jalali.toPersianDigits(date),date));
        dates.value = selectedDate;
        const allEntries = records.filter(e => (!this.selectedSupervisorUser || String(e.userId) === this.selectedSupervisorUser) && (!selectedDate || e.date === selectedDate));
        const pendingEntries = allEntries.filter(e => e.status === 'completed' && e.approvalStatus === 'pending');

        const pendingText = Jalali.toPersianDigits(pendingEntries.length);
        if (countBadge) countBadge.textContent = pendingText;
        if (countBadgeMain) countBadgeMain.textContent = pendingText;
        if (navBadge) {
            navBadge.textContent = pendingText;
            navBadge.style.display = pendingEntries.length > 0 ? 'inline-block' : 'none';
        }
        if (supPendingBadge) {
            supPendingBadge.textContent = pendingText;
            supPendingBadge.style.display = pendingEntries.length > 0 ? 'inline-block' : 'none';
        }

        const eligible = new Set(pendingEntries.map(e=>e.id));
        for (const id of this.selectedRequests) if (!eligible.has(id)) this.selectedRequests.delete(id);
        await this.renderSupervisorSummary(pendingEntries, settings);
        this.updateBatchButton();
        await this.renderLivePresence();
        if (version !== this.supervisorRender) return;

        let displayEntries = [];
        if (filter === 'pending') {
            displayEntries = pendingEntries;
        } else {
            displayEntries = allEntries.filter(e => e.status === 'completed');
        }

        if (this.selectedSupervisorUser) {
            displayEntries = displayEntries.filter(e => String(e.userId) === this.selectedSupervisorUser);
        }

        const renderHtml = () => {
            if (displayEntries.length === 0) {
                return `
                    <div style="text-align: center; color: var(--text-muted); padding: 40px 10px;">
                        ${filter === 'pending' ? '✅ هیچ موردی در انتظار تأیید وجود ندارد.' : 'هیچ رکوردی یافت نشد.'}
                    </div>
                `;
            }

            let previousUser = null;
            displayEntries.sort((a,b)=>a.userId-b.userId || b.checkIn.localeCompare(a.checkIn));
            return displayEntries.map(item => {
                const group = previousUser !== item.userId
                    ? `<h3 class="person-heading">${escapeHtml(item.employeeName)} <small>· ${Jalali.toPersianDigits(item.userId)}</small></h3>` : '';
                previousUser = item.userId;
                const pending = item.approvalStatus === 'pending';
                const status = pending ? 'در انتظار بررسی' : item.approvalStatus === 'approved' ? 'تأیید شده' : item.approvalStatus === 'returned' ? 'برگشت برای اصلاح' : 'رد شده';
                const checkbox = pending ? `<label class="request-check"><input type="checkbox" data-request="${item.id}" ${this.selectedRequests.has(item.id)?'checked':''}> انتخاب</label>` : '';
                const partial = item.overtimeMinutes > 0 ? `<button data-partial="${item.id}">تأیید بخشی</button>` : '';
                const actions = item.approvalStatus === 'returned' ? '' : `<button onclick="window.App.quickApproveEntry(${item.id})">${pending?'تأیید':'تغییر به تأیید'}</button>
                    ${pending?partial:''}${pending ? `<button onclick="window.App.returnForCorrection(${item.id})">برگشت برای اصلاح</button>` : ''}<button onclick="window.App.handleRejectOvertime(${item.id})">${pending?'رد':'تغییر به رد'}</button>`;
                return `${group}<article class="request-row">
                    <header>${checkbox}<strong>${Jalali.formatJalaliStringReadable(item.date)}</strong><small>${status}</small></header>
                    <div class="request-time"><b>${Jalali.formatMinutes(item.overtimeMinutes)}</b> · ${Jalali.formatTime(new Date(item.checkIn))} تا ${Jalali.formatTime(new Date(item.checkOut))} · ${WORK_TYPES[item.workType] || WORK_TYPES.office}</div>
                    <p>دلیل اضافه‌کاری: ${escapeHtml(item.reason || 'ثبت نشده')}</p>
                    ${item.workDescription ? `<p>شرح شروع: ${escapeHtml(item.workDescription)}</p>`:''}
                    ${item.workReport && item.workReport !== item.reason ? `<p>گزارش: ${escapeHtml(item.workReport)}</p>`:''}
                    ${item.reviewReason ? `<p>درخواست بررسی: ${escapeHtml(item.reviewReason)}</p>`:''}
                    ${!pending ? `<p>${Jalali.formatMinutes(item.approvedMinutes || 0)} تأییدشده · ${escapeHtml(item.supervisorNote || '')}</p>`:''}
                    ${this.revisionHistory(item)}<div class="request-actions">${actions}${item.workType==='mission'?`<button onclick="window.App.showMissionRoute(${item.id})">مسیر مأموریت</button>`:''}</div></article>`;
            }).join('');
        };

        const htmlContent = renderHtml();
        if (container) container.innerHTML = htmlContent;
        if (containerMain) containerMain.innerHTML = htmlContent;
        for (const pane of [container,containerMain]) pane?.querySelectorAll('[data-partial]').forEach(button => {
            const item = records.find(e=>e.id===Number(button.dataset.partial));
            button.onclick = () => this.openCustomApproveModal(item.id,item.overtimeMinutes,item.employeeName);
        });
    }

    async quickApproveEntry(entryId) {
        try {
            const allEntries = await DB.getAdminEntries();
            const entry = allEntries.find(e => e.id === entryId);
            if (!entry) throw new Error('رکورد پیدا نشد.');
            const minutes = entry.overtimeMinutes || 0;
            await DB.approveOvertime(entryId, minutes, 'تأیید سرپرست');
            this.showToast('✓ با موفقیت تأیید شد.');
            await this.renderSupervisorCards(this.currentSupervisorFilter);
            await this.refreshDashboard();
        } catch (e) {
            this.showToast('خطا در تأیید: ' + e.message);
        }
    }

    openCustomApproveModal(entryId, maxMinutes, employeeName) {
        this.selectedApproveEntryId = entryId;
        const modal = document.getElementById('customApproveModal');
        const info = document.getElementById('customApproveInfo');
        const minInput = document.getElementById('customApproveMinutesInput');
        const noteInput = document.getElementById('customApproveNoteInput');

        if (info) info.textContent = `پرسنل: ${employeeName} — حداکثر اضافه‌کاری: ${maxMinutes} دقیقه`;
        if (minInput) {
            minInput.max = maxMinutes;
            minInput.value = maxMinutes;
        }
        if (noteInput) noteInput.value = '';
        if (modal) modal.classList.add('open');
    }

    async submitCustomApprove() {
        const modal = document.getElementById('customApproveModal');
        const minInput = document.getElementById('customApproveMinutesInput');
        const noteInput = document.getElementById('customApproveNoteInput');
        const entryId = this.selectedApproveEntryId;
        if (!entryId) return;

        const minutes = Number(minInput?.value);
        if (!Number.isFinite(minutes) || minutes < 0) {
            this.showToast('دقایق نامعتبر است.');
            return;
        }
        const note = noteInput?.value?.trim() || '';
        try {
            await DB.approveOvertime(entryId, minutes, note);
            this.showToast('✓ تأیید با موفقیت ثبت شد.');
            if (modal) modal.classList.remove('open');
            await this.renderSupervisorCards(this.currentSupervisorFilter);
            await this.refreshDashboard();
        } catch (e) {
            this.showToast('خطا: ' + e.message);
        }
    }

    async handleApproveOvertime(entryId, minutes) {
        return this.quickApproveEntry(entryId);
    }

    revisionHistory(item) {
        if (!item.revisions?.length) return '';
        return '<details><summary>سابقهٔ اصلاحات</summary>' + item.revisions.map(r =>
            `<p>${escapeHtml(r.by)} · ${escapeHtml(new Date(r.at).toLocaleString('fa-IR'))} · ${r.action === 'return' ? 'برگشت' : 'ارسال دوباره'}<br>شرح: ${escapeHtml(r.reason)}${r.note ? '<br>علت برگشت: '+escapeHtml(r.note) : ''}</p>`
        ).join('') + '</details>';
    }

    async returnForCorrection(id) {
        const note = prompt('برای کارمند بنویسید چه چیزی باید اصلاح شود:');
        if (note === null) return;
        try {
            await DB.request(`entries/${id}/return`,{note});
            await this.renderSupervisorCards(this.currentSupervisorFilter);
            this.showToast('درخواست برای اصلاح به کارمند برگشت.');
        } catch (err) { this.showToast(err.message); }
    }

    async handleRejectOvertime(entryId) {
        const reason = prompt('دلیل رد درخواست را بنویسید:');
        if (reason === null) return;
        try {
            await DB.rejectOvertime(entryId, reason);
            this.showToast('رکورد رد شد.');
            await this.renderSupervisorCards(this.currentSupervisorFilter);
            await this.refreshDashboard();
        } catch (e) {
            this.showToast('خطا: ' + e.message);
        }
    }

    // ==================== منطق دکمه بسیار بزرگ (ثبت تردد با دریافت لوکیشن کاربر) ====================
    async handleBigButtonClick() {
        if (this.punchBusy) return;
        this.punchBusy = true;
        const button = document.getElementById('bigPunchButton'); button.disabled = true;
        this.renderWorkControls();
        try {
            if (DB.user.role !== 'employee') throw new Error('برای ثبت تردد وارد حساب کارمند شوید.');
            const active = this.activeEntry;
            const now = new Date();
            if (active) {
                const shiftDurationHours = (now.getTime() - new Date(active.checkIn).getTime()) / (1000 * 3600);
                // فقط در صورتی که بیش از ۲۴ ساعت گذشته باشد، تردد باز فراموش‌شده محسوب می‌شود
                if (shiftDurationHours > 24) {
                    this.openStaleModal();
                    return;
                }
            }
            const workType = active ? (active.workType || 'office') : this.selectedWorkType;
            let description = '', report = '';
            if (workType === 'remote') {
                // دورکاری: کاملاً بدون نیاز به موقعیت مکانی GPS و بدون تاخیر
                const text = document.getElementById('workText')?.value.trim() || '';
                if (active) report = text;
                else description = text;
            } else if (workType === 'mission') {
                const text = document.getElementById('workText')?.value.trim() || '';
                const destination = document.getElementById('missionDestination')?.value.trim() || '';
                if (!active && Array.from(destination).length < 2) throw new Error('مقصد مأموریت را وارد کنید.');
                description = active ? '' : (destination ? `مقصد: ${destination}\n${text}` : text);
                report = active ? text : '';
            }
            if (!active) {
                this.dashboardVersion++;
                this.pendingStart = now.toISOString();
                this.renderSession();
                this.startLiveTicker();
                this.activeEntry = await DB.addCheckIn(Jalali.getTodayJalaliString(), this.pendingStart, {workType, description});
                this.pendingStart = null;
                this.dashboardVersion++;
                this.renderSession();
                this.showToast(`شروع ${WORK_TYPES[workType]} ثبت شد.`);
            } else {
                const elapsedMinutes = Math.max(0, Math.floor((now - new Date(active.checkIn)) / 60000));
                this.openReasonModalForPendingCheckout(active, elapsedMinutes, now.toISOString(), report);
                return;
            }
            this.refreshDashboard().catch(err => this.showToast(err.message));
        } catch (e) {
            this.showToast(e.message);
            if (this.pendingStart) {
                this.pendingStart = null;
                this.renderSession();
                await this.refreshDashboard().catch(() => {});
            }
        }
        finally { this.punchBusy = false; button.disabled = false; this.renderWorkControls(); }
    }

    async refreshDashboard() {
        const version = ++this.dashboardVersion;
        const metrics = await OvertimeEngine.getDashboardMetrics();
        if (version !== this.dashboardVersion || this.pendingStart) return;
        this.activeEntry = metrics.activeEntry;
        this.renderWorkControls();

        // به‌روزرسانی نشانگر سرپرست (Pending Badge)
        const supBadge = document.getElementById('supervisorPendingBadge');
        if (supBadge) {
            if (metrics.pendingApprovalCount > 0) {
                supBadge.style.display = 'inline-block';
                supBadge.textContent = Jalali.toPersianDigits(metrics.pendingApprovalCount);
            } else {
                supBadge.style.display = 'none';
            }
        }

        // بنر تاییدیه اضافه کاری امروز
        const todayBanner = document.getElementById('todayApprovalBanner');
        const todayBannerText = document.getElementById('todayApprovalText');
        if (todayBanner) {
            const todayEntries = metrics.todayEntries;
            const latestDoneWithOt = todayEntries.reverse().find(e => e.status === 'completed' && e.overtimeMinutes > 0);

            if (latestDoneWithOt) {
                todayBanner.style.display = 'flex';
                if (latestDoneWithOt.approvalStatus === 'approved') {
                    todayBanner.className = 'approval-status-banner approved';
                    todayBannerText.textContent = `✓ اضافه کاری امروز شما (${Jalali.formatMinutes(latestDoneWithOt.approvedMinutes ?? 0)}) توسط سرپرست کارگاه تایید شد.`;
                } else if (latestDoneWithOt.approvalStatus === 'returned') {
                    todayBanner.className = 'approval-status-banner pending';
                    todayBannerText.textContent = 'اضافه‌کاری برای اصلاح برگشته است. در کارتابل من، شرح را اصلاح و دوباره ارسال کنید.';
                } else if (latestDoneWithOt.approvalStatus === 'rejected') {
                    todayBanner.className = 'approval-status-banner rejected';
                    todayBannerText.textContent = `✕ اضافه کاری امروز توسط سرپرست رد شد${latestDoneWithOt.supervisorNote ? ` (علت: ${latestDoneWithOt.supervisorNote})` : ''}.`;
                } else {
                    todayBanner.className = 'approval-status-banner pending';
                    todayBannerText.textContent = `⏳ اضافه کاری امروز (${Jalali.formatMinutes(latestDoneWithOt.overtimeMinutes)}) ثبت شد و در انتظار تایید سرپرست است.`;
                }
            } else {
                todayBanner.style.display = 'none';
            }
        }

        // بررسی خروج فراموش‌شده از روز قبل
        const staleAlert = document.getElementById('staleCheckInAlert');
        if (metrics.staleCheckIn) {
            staleAlert.style.display = 'flex';
        } else {
            staleAlert.style.display = 'none';
        }

        // بررسی عنوان اضافه کاری ثبت‌نشده (کارت زرد هشدار)
        const missingAlert = document.getElementById('missingReasonAlert');
        const missingAlertText = document.getElementById('missingReasonAlertText');
        if (metrics.latestPendingReason) {
            this.selectedReasonEntryId = metrics.latestPendingReason.id;
            const otFormatted = Jalali.formatMinutes(metrics.latestPendingReason.overtimeMinutes);
            missingAlertText.textContent = `در تاریخ ${Jalali.formatJalaliStringReadable(metrics.latestPendingReason.date)}، ${otFormatted} اضافه کاری داشتی. برای چی بود؟`;
            missingAlert.style.display = 'flex';
        } else {
            missingAlert.style.display = 'none';
        }

        // به‌روزرسانی باکس درآمد و انگیزه مالی اضافه کاری (کانسپت ۳)
        const heroPayout = document.getElementById('heroPayoutValue');
        if (heroPayout) {
            heroPayout.textContent = `${Jalali.formatCurrency(metrics.estimatedPayout)} تومان`;
        }

        const heroTodayOt = document.getElementById('heroTodayOtBadge');
        if (heroTodayOt) {
            if (metrics.todayOvertimeMinutes > 0) {
                heroTodayOt.textContent = `+${Jalali.formatMinutes(metrics.todayOvertimeMinutes)} امروز`;
                heroTodayOt.className = 'earning-box-badge active';
            } else {
                heroTodayOt.textContent = '۰ دقیقه امروز';
                heroTodayOt.className = 'earning-box-badge';
            }
        }

        // تغییر ظاهر دکمه عریض ارگونومیک (کانسپت ۳)
        this.renderSession();

        // به‌روزرسانی کارت‌های متریک دوبل
        const todayWorkEl = document.getElementById('todayWorkTotalMinutes');
        if (todayWorkEl) todayWorkEl.textContent = Jalali.formatMinutes(metrics.todayWorkMinutes);

        const todayOtEl = document.getElementById('todayOvertimeValue');
        if (todayOtEl) {
            todayOtEl.textContent = `اضافه کاری: ${Jalali.formatMinutes(metrics.todayOvertimeMinutes)}`;
        }

        const todayWorkSub = document.getElementById('todayWorkTotalSub');
        if (todayWorkSub) todayWorkSub.textContent = `از مجموع ${Jalali.formatMinutes(metrics.todayWorkMinutes)} کارکرد`;

        // نمایش اضافه کاری تایید شده و کل این ماه
        document.getElementById('monthOvertimeValue').textContent = Jalali.formatMinutes(metrics.monthApprovedOvertimeMinutes);
        const pendingNote = metrics.monthPendingOvertimeMinutes > 0 
            ? ` (${Jalali.formatMinutes(metrics.monthPendingOvertimeMinutes)} در انتظار تایید)` 
            : '';
        document.getElementById('monthDaysCountSub').textContent = `در ${Jalali.toPersianDigits(metrics.daysWithOvertimeCount)} روز کاری${pendingNote}`;
    }

    // ==================== تایمر زنده و کرونومتر ====================
    renderSession() {
        const bigBtn = document.getElementById('bigPunchButton');
        const punchIcon = document.getElementById('punchIcon');
        const punchText = document.getElementById('punchText');
        const punchHint = document.getElementById('punchHint');
        const statusDot = document.getElementById('liveStatusDot');
        const statusText = document.getElementById('liveStatusText');

        if (this.pendingStart) {
            punchText.textContent = 'در حال ثبت شروع…';
            document.getElementById('sessionTitle').textContent = 'در حال ثبت شروع';
            this.updateStopwatch();
            return;
        }
        document.getElementById('sessionTitle').textContent = this.activeEntry ? 'نوبت در جریان' : 'ثبت امروز';
        if (this.activeEntry) {
            bigBtn.className = 'big-punch-button exec-punch-btn state-checkout';
            punchIcon.textContent = '⏸️';
            punchText.textContent = 'پایان اضافه‌کاری';
            punchHint.textContent = 'دلیل اضافه‌کاری را برای سرپرست ثبت کنید';

            statusDot.className = 'pulse-dot working';
            statusText.textContent = 'در حال حاضر سر کار هستید';
        } else {
            bigBtn.className = 'big-punch-button exec-punch-btn state-checkin';
            punchIcon.textContent = '▶️';
            punchText.textContent = 'شروع اضافه‌کاری';
            punchHint.textContent = 'ساعت ثبت از دستگاه شما خوانده می‌شود';

            statusDot.className = 'pulse-dot idle';
            statusText.textContent = 'در حال حاضر خارج از محل کار هستید';

        }

        this.updateStopwatch();
    }

    updateStopwatch() {
        const start = this.pendingStart || this.activeEntry?.checkIn;
        const seconds = start ? Math.max(0, Math.floor((Date.now() - Date.parse(start)) / 1000)) : 0;
        const time = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
            .map(value => String(value).padStart(2, '0')).join(':');
        const el = document.getElementById('liveStopwatchText');
        const text = Jalali.toPersianDigits(time);
        if (el.textContent !== text) el.textContent = text;
    }

    startLiveTicker() {
        clearInterval(this.liveTimerInterval);
        this.updateStopwatch();
        this.liveTimerInterval = setInterval(() => this.updateStopwatch(), 250);
    }

    // ==================== تغییر تب‌ها ====================
    async switchTab(tabId) {
        this.currentTab = tabId;
        document.querySelectorAll('.tab-content').forEach(tab => tab.classList.remove('active'));
        document.querySelectorAll('.nav-item').forEach(btn => btn.classList.remove('active'));

        const targetContent = document.getElementById(tabId);
        const targetBtn = document.querySelector(`.nav-item[data-tab="${tabId}"]`);
        if (targetContent) targetContent.classList.add('active');
        if (targetBtn) targetBtn.classList.add('active');

        if (tabId === 'tabHistory') {
            await this.renderHistory();
        } else if (tabId === 'tabReports') {
            await this.initReportsView();
        } else if (tabId === 'tabSettings') {
            await this.loadSettings();
        } else if (tabId === 'tabSupervisor') {
            await this.filterSupervisorCards(this.currentSupervisorFilter || 'pending');
        } else {
            await this.refreshDashboard();
        }
    }

    // ==================== مودال ثبت دلیل اضافه کاری ====================
    openReasonModalForPendingCheckout(active, elapsedMinutes, timestamp, report) {
        this.pendingCheckout = { active, timestamp, report };
        this.selectedReasonEntryId = null;
        const subText = document.getElementById('reasonModalSub');
        const input = document.getElementById('reasonTextInput');
        if (subText) {
            subText.textContent = `مدت این نوبت: ${Jalali.formatMinutes(elapsedMinutes)}. دلیل اضافه‌کاری را برای سرپرست بنویسید.`;
        }
        if (input) {
            input.value = document.getElementById('workText')?.value.trim() || '';
        }
        document.getElementById('reasonModal').classList.add('open');
        if (input) setTimeout(() => input.focus(), 150);
    }

    async openReasonModal(entryId, isMandatory = false) {
        this.pendingCheckout = null;
        this.selectedReasonEntryId = entryId;
        const all = await DB.getAllEntries();
        const entry = all.find(e => e.id === entryId);

        const subText = document.getElementById('reasonModalSub');
        const input = document.getElementById('reasonTextInput');

        this.resubmitting = entry?.approvalStatus === 'returned';
        if (entry) {
            subText.textContent = `در تاریخ ${Jalali.formatJalaliStringReadable(entry.date)} مقدار ${Jalali.formatMinutes(entry.overtimeMinutes)} اضافه‌کاری داشتید. ثبت شرح کار الزامی است:`;
            if (this.resubmitting) subText.textContent = 'علت برگشت: ' + entry.supervisorNote;
            input.value = entry.reason || '';
        } else {
            input.value = '';
        }

        document.getElementById('reasonModal').classList.add('open');
        if (input) setTimeout(() => input.focus(), 150);
    }

    closeReasonModal() {
        if (this.pendingCheckout) {
            this.showToast('⚠️ ثبت خروج اضافه‌کاری نیازمند وارد کردن شرح کار است.');
        }
        document.getElementById('reasonModal').classList.remove('open');
        this.selectedReasonEntryId = null;
        this.pendingCheckout = null;
    }

    async submitReason() {
        const input = document.getElementById('reasonTextInput');
        const reasonText = (input?.value || '').trim();

        if (!reasonText || reasonText.length < 3) {
            this.showToast('⚠️ ثبت شرح کار اضافه‌کاری الزامی است (حداقل ۳ حرف).');
            input?.focus();
            return;
        }

        if (this.pendingCheckout) {
            const { active, timestamp, report } = this.pendingCheckout;
            const settings = await DB.getAllSettings();
            await DB.addCheckOut(active.id, timestamp, settings.normalWorkHours, {
                reason: reasonText, report
            });
            this.showToast('✓ خروج و شرح اضافه‌کاری با موفقیت ثبت شد.');
            this.pendingCheckout = null;
            document.getElementById('reasonModal').classList.remove('open');
            await this.refreshDashboard();
            await this.switchTab('tabHistory');
            return;
        }

        if (this.selectedReasonEntryId) {
            if (this.resubmitting) await DB.request(`entries/${this.selectedReasonEntryId}/resubmit`,{reason:reasonText});
            else await DB.setOvertimeReason(this.selectedReasonEntryId, reasonText);
            this.showToast('شرح اضافه‌کاری ثبت شد ✓');
            this.closeReasonModal();
            await this.refreshDashboard();
            if (this.currentTab === 'tabHistory') await this.renderHistory();
            if (this.currentTab === 'tabReports') await this.initReportsView();
        }
    }

    // ==================== مودال حل خروج روز قبل ====================
    openStaleModal() {
        document.getElementById('staleModal').classList.add('open');
    }

    closeStaleModal() {
        document.getElementById('staleModal').classList.remove('open');
    }

    async submitStaleCheckOut() {
        const active = await DB.getActiveEntry();
        if (!active) throw new Error('تردد بازی برای بررسی وجود ندارد.');
        const time = document.getElementById('staleCheckOutTimeInput').value;
        if (!time) throw new Error('ساعت خروج پیشنهادی را وارد کنید.');
        const [h,m] = time.split(':').map(Number);
        const out = new Date(active.checkIn); out.setHours(h,m,0,0);
        const reason = document.getElementById('reviewReasonInput').value.trim();
        if (!reason) throw new Error('علت ثبت‌نشدن خروج را بنویسید.');
        if ((active.workType || 'office') !== 'office' && Array.from(reason).length < 15) throw new Error('علت درخواست بررسی دورکاری یا مأموریت باید حداقل ۱۵ کاراکتر باشد.');
        await DB.requestReview(active.id, out.toISOString(), reason, document.getElementById("reviewOvertimeReason").value.trim());
        this.closeStaleModal();
        this.showToast('درخواست بررسی ثبت شد؛ تا تأیید سرپرست قابل پرداخت نیست.');
        await this.refreshDashboard();
    }

    async openManualModal() {
        const active = await DB.getActiveEntry();
        if (active) {
            this.openStaleModal();
        } else {
            this.showToast('ثبت ساعت دستی مجاز نیست؛ ترددها باید به صورت زنده ثبت شوند.');
        }
    }

    closeManualModal() {
        document.getElementById('manualEntryModal')?.classList.remove('open');
    }

    async submitManualEntry() { 
        this.showToast('ثبت ساعت دستی مجاز نیست؛ ترددها باید به صورت زنده ثبت شوند.'); 
    }

    async renderHistory() {
        const listContainer = document.getElementById('historyListContainer');
        const entries = await DB.getAllEntries();

        document.getElementById('btnManualAdd').hidden = !entries.some(e=>e.status === 'active');
        if (entries.length === 0) {
            listContainer.innerHTML = `
                <div style="text-align: center; color: var(--text-muted); padding: 40px 0;">
                    هنوز رکوردی ثبت نشده است. برای شروع، در بخش ثبت روی «شروع اضافه‌کاری» بزنید.
                </div>
            `;
            return;
        }

        listContainer.innerHTML = entries.sort((a,b)=>b.checkIn.localeCompare(a.checkIn)).map(item => {
            const active = item.status === 'active';
            const pending = item.approvalStatus === 'pending';
            const status = active ? 'در جریان' : pending ? 'در انتظار بررسی' : item.approvalStatus === 'approved' ? 'تأیید شده' : item.approvalStatus === 'returned' ? 'برگشت برای اصلاح' : 'رد شده';
            const start = Jalali.formatTime(new Date(item.checkIn));
            const end = active ? 'در جریان' : Jalali.formatTime(new Date(item.checkOut));
            return `<article class="request-row">
                <header><strong>${Jalali.formatJalaliStringReadable(item.date)}</strong><small>${status}</small></header>
                <div class="request-time"><b>${Jalali.formatMinutes(item.overtimeMinutes || 0)}</b> · ${start} تا ${end} · ${WORK_TYPES[item.workType] || WORK_TYPES.office}</div>
                ${item.reason ? `<p>${escapeHtml(item.reason)}</p>` : ''}
                ${item.reviewReason ? `<p>درخواست بررسی: ${escapeHtml(item.reviewReason)}</p>` : ''}
                ${item.supervisorNote ? `<p>نظر سرپرست: ${escapeHtml(item.supervisorNote)}</p>` : ''}
                ${item.approvalStatus === 'approved' ? `<small>تأییدشده: ${Jalali.formatMinutes(item.approvedMinutes || 0)}</small>` : ''}
                ${this.revisionHistory(item)}
                ${!active && (pending || item.approvalStatus === 'returned') ? `<div class="request-actions"><button onclick="window.App.openReasonModal(${item.id})">${pending ? 'ویرایش دلیل' : 'اصلاح و ارسال دوباره'}</button></div>` : ''}
            </article>`;
        }).join('');
    }

    async deleteHistoryItem(id) {
        if (confirm('آیا از حذف این رکورد مطمئن هستید؟')) {
            await DB.deleteEntry(id);
            this.showToast('رکورد حذف شد.');
            await this.renderHistory();
            await this.refreshDashboard();
        }
    }

    // ==================== صفحه گزارش ماهانه ====================
    async initReportsView() {
        const select = document.getElementById('reportMonthSelect');
        const todayStr = Jalali.getTodayJalaliString();
        const currentMonthPrefix = todayStr.substring(0, 7);

        // تولید لیست ماه‌های اخیر برای دراپ‌داون
        const allEntries = await (DB.user.role === 'admin' ? DB.getAdminEntries() : DB.getAllEntries());
        const monthsSet = new Set();
        monthsSet.add(currentMonthPrefix);

        allEntries.forEach(e => {
            if (e.date && e.date.length >= 7) {
                monthsSet.add(e.date.substring(0, 7));
            }
        });

        const sortedMonths = Array.from(monthsSet).sort().reverse();

        select.innerHTML = sortedMonths.map(ym => {
            const [y, m] = ym.split('-');
            const mName = Jalali.monthNames[Number(m) - 1] || m;
            return `<option value="${ym}">${mName} ${Jalali.toPersianDigits(y)}</option>`;
        }).join('');

        await this.renderReports(select.value || currentMonthPrefix);
    }

    async renderReports(yearMonthStr) {
        const settings = await DB.getAllSettings();
        const entries = await DB.getEntriesByMonth(yearMonthStr);

        let totalWorkMinutes = 0;
        let totalOvertimeMinutes = 0;
        let approvedOvertimeMinutes = 0;
        let pendingOvertimeMinutes = 0;
        let daysWithOt = 0;

        entries.forEach(e => {
            if (e.status === 'completed') {
                totalWorkMinutes += (e.workMinutes || 0);
                totalOvertimeMinutes += (e.overtimeMinutes || 0);
                if (e.overtimeMinutes > 0) {
                    daysWithOt++;
                    if (e.approvalStatus === 'approved') {
                        approvedOvertimeMinutes += (e.approvedMinutes != null ? e.approvedMinutes : e.overtimeMinutes);
                    } else if (e.approvalStatus === 'pending') {
                        pendingOvertimeMinutes += e.overtimeMinutes;
                    }
                }
            }
        });

        // به‌روزرسانی کارت خلاصه گزارش
        document.getElementById('reportTotalDaysBadge').textContent = `${Jalali.toPersianDigits(entries.length)} روز ثبت شده`;
        document.getElementById('reportTotalWorkHours').textContent = Jalali.formatMinutes(totalWorkMinutes);
        
        // اضافه کاری مصوب و تایید شده
        document.getElementById('reportTotalOvertimeHours').textContent = Jalali.formatMinutes(approvedOvertimeMinutes);

        // محاسبه تخمین مبلغ قابل پرداخت بر مبنای اضافه کاری تایید شده
        const otHours = approvedOvertimeMinutes / 60;
        const payout = Math.round(otHours * settings.hourlyRate * settings.overtimeMultiplier);
        document.getElementById('reportPayoutEstimate').textContent = `${Jalali.formatCurrency(payout)} تومان`;

        // لیست ردیف‌های ماه
        const listContainer = document.getElementById('reportDetailsList');
        if (entries.length === 0) {
            listContainer.innerHTML = '<div style="color: var(--text-muted); text-align: center; padding: 20px;">در این ماه رکوردی موجود نیست.</div>';
            return;
        }

        listContainer.innerHTML = entries.map(item => {
            let statusBadge = '';
            if (item.overtimeMinutes > 0) {
                if (item.approvalStatus === 'approved') {
                    statusBadge = '<span class="sup-badge badge-approved" style="font-size:0.65rem;">تایید شده</span>';
                } else if (item.approvalStatus === 'returned') {
                    statusBadge = '<span>برگشت برای اصلاح</span>';
                } else if (item.approvalStatus === 'rejected') {
                    statusBadge = '<span class="sup-badge badge-rejected" style="font-size:0.65rem;">رد شده</span>';
                } else {
                    statusBadge = '<span class="sup-badge badge-pending" style="font-size:0.65rem;">در انتظار تایید</span>';
                }
            }

            return `
                <div class="history-item">
                    <div class="history-item-top">
                        <span class="history-date">${Jalali.formatJalaliStringReadable(item.date)}</span>
                        <div style="display: flex; gap: 6px; align-items: center;">
                            ${statusBadge}
                            <span class="history-ot-badge">${Jalali.formatMinutes(item.overtimeMinutes)}</span>
                        </div>
                    </div>
                    <div style="font-size: 0.8rem; color: var(--text-secondary); margin-top: 4px;">
                        علت: ${item.reason ? `دلیل اضافه‌کاری: ${escapeHtml(item.reason)}` : '<span style="color: var(--color-yellow);">ثبت نشده</span>'}
                    </div>
                </div>
            `;
        }).join('');
    }

    async handleExportCsv() {
        const select = document.getElementById('reportMonthSelect');
        const yearMonth = select.value || Jalali.getTodayJalaliString().substring(0, 7);
        const entries = await DB.getEntriesByMonth(yearMonth);
        const [y, m] = yearMonth.split('-');
        const monthTitle = `گزارش_اضافه_کاری_${Jalali.monthNames[Number(m)-1]}_${y}`;
        Exporter.downloadCsv(entries, monthTitle);
    }

    // ==================== تنظیمات ====================
    async loadSettings() {
        const admin = DB.user.role === 'admin';
        for (const id of ['setNormalHours','setHourlyRate','setOvertimeMultiplier']) document.getElementById(id).disabled = !admin;
        document.getElementById('setEmployeeName').disabled = true;
        document.getElementById('btnSaveSettings').hidden = !admin;

        const s = await DB.getAllSettings();
        document.getElementById('setEmployeeName').value = s.employeeName || '';
        document.getElementById('setNormalHours').value = s.normalWorkHours;
        document.getElementById('setNotifyTime').value = s.notifyTime;
        document.getElementById('setOvertimeMultiplier').value = s.overtimeMultiplier;
        document.getElementById('setHourlyRate').value = s.hourlyRate;
    }

    async saveSettings() {
        if (DB.user.role !== 'admin') throw new Error('تغییر تنظیمات فقط برای سرپرست مجاز است.');
        await DB.updateSettings({
            normalWorkHours:Number(document.getElementById('setNormalHours').value),
            hourlyRate:Number(document.getElementById('setHourlyRate').value),
            overtimeMultiplier:Number(document.getElementById('setOvertimeMultiplier').value)
        });
        this.showToast('تنظیمات شرکت ذخیره شد.'); await this.refreshDashboard();
    }


    async handlePushToggle() {
        try {
            await PushManager.subscribe();
            this.showToast('اعلان‌ها فعال شدند ✓');
        } catch (e) {
            alert(e.message || 'خطا در فعال‌سازی نوتیفیکیشن');
        }
    }

    // ==================== پخش صوت و نمایش Toast ====================
    showToast(message) {
        const toast = document.getElementById('toastFeedback');
        if (!toast) return;
        toast.textContent = message;
        toast.classList.add('show');
        setTimeout(() => toast.classList.remove('show'), 2600);
    }

    playFeedbackAudio() {
        try {
            const ctx = new (window.AudioContext || window.webkitAudioContext)();
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'sine';
            osc.frequency.setValueAtTime(587.33, ctx.currentTime); // D5
            osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.12); // A5
            gain.gain.setValueAtTime(0.12, ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.12);
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.start();
            osc.stop(ctx.currentTime + 0.13);
        } catch (e) {
            // صدا اختیاری است
        }
    }

    // بررسی پارامترهای باز شدن برنامه از روی نوتیفیکیشن
    async handleUrlActions() {
        const params = new URLSearchParams(window.location.search);
        const action = params.get('action');

        if (action === 'reason') {
            const metrics = await OvertimeEngine.getDashboardMetrics();
            if (metrics.latestPendingReason) {
                this.openReasonModal(metrics.latestPendingReason.id);
            }
        }
    }
}

// مقداردهی و اجرای مطمئن برنامه
function bootstrapApp() {
    if (!window.App) {
        window.App = new OvertimeApp();
        window.App.init();
        window.DB = DB;
    }
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrapApp);
} else {
    bootstrapApp();
}
