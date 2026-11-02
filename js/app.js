/**
 * کنترلر مرکزی اپلیکیشن PWA ثبت ساعت و اضافه کاری
 */
import { DB } from './db.js';
import { Jalali } from './jalali.js';
import { OvertimeEngine } from './overtime.js';
import { PushManager } from './push.js';
import { Exporter } from './export.js';

class OvertimeApp {
    constructor() {
        this.currentTab = 'tabHome';
        this.activeEntry = null;
        this.liveTimerInterval = null;
        this.selectedReasonEntryId = null;
        this.editingEntryId = null;
    }

    async init() {
        // ثبت سرویس ورکر برای کش آفلاین و Push
        if ('serviceWorker' in navigator) {
            try {
                await navigator.serviceWorker.register('/sw.js');
                console.log('Service Worker Registered.');
            } catch (err) {
                console.warn('SW registration failed:', err);
            }
        }

        // نمایش تاریخ جاری در هدر
        const headerDate = document.getElementById('headerDateText');
        if (headerDate) {
            headerDate.textContent = Jalali.formatJalaliDateFull(new Date());
        }

        // راه‌اندازی رویدادهای کاربر
        this.bindEvents();

        // بارگذاری اولیه داشبورد
        await this.refreshDashboard();

        // شروع تایمر زنده هر ۱ ثانیه
        this.startLiveTicker();

        // بررسی پارامترهای آدرس (مثلاً باز شدن از روی نوتیفیکیشن یا میانبر گوشی)
        this.handleUrlActions();
    }

    // ==================== اتصال رویدادها (Event Listeners) ====================
    bindEvents() {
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

        // ۳. هشدارهای بالای صفحه اصلی
        document.getElementById('btnOpenMissingReason')?.addEventListener('click', () => {
            this.openReasonModal(this.selectedReasonEntryId);
        });

        document.getElementById('btnResolveStaleCheckIn')?.addEventListener('click', () => {
            this.openStaleModal();
        });

        // ۴. مودال ثبت دلیل اضافه کاری
        document.getElementById('btnCloseReasonModal')?.addEventListener('click', () => this.closeReasonModal());
        document.getElementById('btnSubmitReason')?.addEventListener('click', () => this.submitReason());

        // کلیک روی تگ‌های آماده دلیل
        document.querySelectorAll('.quick-tag').forEach(tag => {
            tag.addEventListener('click', () => {
                const text = tag.getAttribute('data-tag');
                const input = document.getElementById('reasonTextInput');
                if (input) input.value = text;
            });
        });

        // ۵. مودال ثبت دستی تردد
        document.getElementById('btnManualAdd')?.addEventListener('click', () => this.openManualModal());
        document.getElementById('btnCloseManualModal')?.addEventListener('click', () => this.closeManualModal());
        document.getElementById('btnSubmitManualEntry')?.addEventListener('click', () => this.submitManualEntry());

        // ۶. مودال حل تردد فراموش‌شده روز قبل
        document.getElementById('btnCloseStaleModal')?.addEventListener('click', () => this.closeStaleModal());
        document.getElementById('btnSubmitStaleCheckOut')?.addEventListener('click', () => this.submitStaleCheckOut());

        // ۷. بخش گزارش ماهانه و فیلتر
        document.getElementById('reportMonthSelect')?.addEventListener('change', (e) => {
            this.renderReports(e.target.value);
        });

        document.getElementById('btnExportCsv')?.addEventListener('click', () => this.handleExportCsv());
        document.getElementById('btnPrintReport')?.addEventListener('click', () => Exporter.printMonthlyReport());

        // ۸. بخش تنظیمات
        document.getElementById('btnSaveSettings')?.addEventListener('click', () => this.saveSettings());
        document.getElementById('btnEnablePush')?.addEventListener('click', () => this.handlePushToggle());
        document.getElementById('btnTestPush')?.addEventListener('click', () => PushManager.sendTestNotification());
    }

    // ==================== منطق دکمه بسیار بزرگ ====================
    async handleBigButtonClick() {
        this.playFeedbackAudio();
        if (navigator.vibrate) navigator.vibrate([50, 40, 50]);

        const settings = await DB.getAllSettings();
        const active = await DB.getActiveEntry();
        const todayStr = Jalali.getTodayJalaliString();
        const now = new Date();

        if (!active) {
            // ۱. ثبت ورود
            const newRecord = await DB.addCheckIn(todayStr, now.toISOString());
            this.showToast(`ورود ثبت شد ✓ ساعت ${Jalali.formatTime(now)}`);
        } else {
            // ۲. ثبت خروج
            const closedRecord = await DB.addCheckOut(active.id, now.toISOString(), settings.normalWorkHours);
            this.showToast(`خروج ثبت شد ✓ ساعت ${Jalali.formatTime(now)}`);

            // اگر اضافه کاری داشت و هنوز دلیل ثبت نشده، بلافاصله مودال دلیل باز شود
            if (closedRecord.overtimeMinutes > 0 && !closedRecord.reason) {
                setTimeout(() => {
                    this.openReasonModal(closedRecord.id);
                }, 500);
            }
        }

        await this.refreshDashboard();
    }

    // ==================== به‌روزرسانی داشبورد و وضعیت زنده ====================
    async refreshDashboard() {
        const metrics = await OvertimeEngine.getDashboardMetrics();
        this.activeEntry = metrics.activeEntry;

        const bigBtn = document.getElementById('bigPunchButton');
        const punchIcon = document.getElementById('punchIcon');
        const punchText = document.getElementById('punchText');
        const punchHint = document.getElementById('punchHint');
        const statusDot = document.getElementById('liveStatusDot');
        const statusText = document.getElementById('liveStatusText');
        const stopwatch = document.getElementById('liveStopwatchText');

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

        // تغییر ظاهر دکمه با توجه به وضعیت ورود یا خروج
        if (metrics.isCurrentlyWorking) {
            bigBtn.className = 'big-punch-button state-checkout';
            punchIcon.textContent = '🔴';
            punchText.textContent = 'ثبت خروج';
            punchHint.textContent = 'پایان شیفت کاری';

            statusDot.className = 'pulse-dot working';
            statusText.textContent = 'در حال حاضر سر کار هستید';
        } else {
            bigBtn.className = 'big-punch-button state-checkin';
            punchIcon.textContent = '🟢';
            punchText.textContent = 'ثبت ورود';
            punchHint.textContent = 'برای شروع شیفت لمس کنید';

            statusDot.className = 'pulse-dot idle';
            statusText.textContent = 'در حال حاضر خارج از محل کار هستید';
            stopwatch.textContent = '';
        }

        // به‌روزرسانی کارت‌های متریک
        document.getElementById('todayOvertimeValue').textContent = Jalali.formatMinutes(metrics.todayOvertimeMinutes);
        document.getElementById('todayWorkTotalSub').textContent = `از مجموع ${Jalali.formatMinutes(metrics.todayWorkMinutes)} کارکرد`;

        document.getElementById('monthOvertimeValue').textContent = Jalali.formatMinutes(metrics.monthOvertimeMinutes);
        document.getElementById('monthDaysCountSub').textContent = `در ${Jalali.toPersianDigits(metrics.daysWithOvertimeCount)} روز کاری`;
    }

    // ==================== تایمر زنده و کرونومتر ====================
    startLiveTicker() {
        if (this.liveTimerInterval) clearInterval(this.liveTimerInterval);

        this.liveTimerInterval = setInterval(() => {
            if (this.activeEntry && this.activeEntry.checkIn) {
                const inTime = new Date(this.activeEntry.checkIn).getTime();
                const now = Date.now();
                const diffSec = Math.max(0, Math.floor((now - inTime) / 1000));

                const h = String(Math.floor(diffSec / 3600)).padStart(2, '0');
                const m = String(Math.floor((diffSec % 3600) / 60)).padStart(2, '0');
                const s = String(diffSec % 60).padStart(2, '0');

                const stopwatchEl = document.getElementById('liveStopwatchText');
                if (stopwatchEl) {
                    stopwatchEl.textContent = `⏱️ زمان سپری‌شده: ${Jalali.toPersianDigits(`${h}:${m}:${s}`)}`;
                }
            }
        }, 1000);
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
        } else {
            await this.refreshDashboard();
        }
    }

    // ==================== مودال ثبت دلیل اضافه کاری ====================
    async openReasonModal(entryId) {
        this.selectedReasonEntryId = entryId;
        const all = await DB.getAllEntries();
        const entry = all.find(e => e.id === entryId);

        const subText = document.getElementById('reasonModalSub');
        const input = document.getElementById('reasonTextInput');

        if (entry) {
            subText.textContent = `در تاریخ ${Jalali.formatJalaliStringReadable(entry.date)} مقدار ${Jalali.formatMinutes(entry.overtimeMinutes)} اضافه کاری داشتید:`;
            input.value = entry.reason || '';
        } else {
            input.value = '';
        }

        document.getElementById('reasonModal').classList.add('open');
        input.focus();
    }

    closeReasonModal() {
        document.getElementById('reasonModal').classList.remove('open');
        this.selectedReasonEntryId = null;
    }

    async submitReason() {
        const input = document.getElementById('reasonTextInput');
        const reasonText = (input.value || '').trim();

        if (this.selectedReasonEntryId) {
            await DB.setOvertimeReason(this.selectedReasonEntryId, reasonText);
            this.showToast('عنوان اضافه کاری ثبت شد ✓');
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
        const timeInput = document.getElementById('staleCheckOutTimeInput').value || '17:00';
        const active = await DB.getActiveEntry();
        if (!active) {
            this.closeStaleModal();
            return;
        }

        const settings = await DB.getAllSettings();
        const inDate = new Date(active.checkIn);
        const [h, m] = timeInput.split(':').map(Number);
        
        // تنظیم ساعت خروج در همان روز ورود
        const outDate = new Date(inDate);
        outDate.setHours(h, m, 0, 0);

        await DB.addCheckOut(active.id, outDate.toISOString(), settings.normalWorkHours);
        this.showToast('خروج روز قبل با موفقیت ثبت شد ✓');
        this.closeStaleModal();
        await this.refreshDashboard();
    }

    // ==================== مودال ثبت دستی ====================
    openManualModal() {
        const todayStr = Jalali.getTodayJalaliString();
        document.getElementById('manualDateInput').value = todayStr;
        document.getElementById('manualCheckInInput').value = '08:00';
        document.getElementById('manualCheckOutInput').value = '18:30';
        document.getElementById('manualReasonInput').value = '';
        document.getElementById('manualEntryModal').classList.add('open');
    }

    closeManualModal() {
        document.getElementById('manualEntryModal').classList.remove('open');
    }

    async submitManualEntry() {
        const dateStr = document.getElementById('manualDateInput').value.trim();
        const inTimeStr = document.getElementById('manualCheckInInput').value;
        const outTimeStr = document.getElementById('manualCheckOutInput').value;
        const reason = document.getElementById('manualReasonInput').value.trim();

        if (!dateStr || !inTimeStr || !outTimeStr) {
            alert('لطفاً تاریخ و ساعت ورود و خروج را مشخص کنید.');
            return;
        }

        const settings = await DB.getAllSettings();
        
        // تبدیل تاریخ شمسی به شیء Date میلادی
        const parts = Jalali.toEnglishDigits(dateStr).split('-').map(Number);
        const g = Jalali.toGregorian(parts[0], parts[1], parts[2]);

        const [inH, inM] = inTimeStr.split(':').map(Number);
        const [outH, outM] = outTimeStr.split(':').map(Number);

        const checkInDate = new Date(g.gy, g.gm - 1, g.gd, inH, inM, 0);
        const checkOutDate = new Date(g.gy, g.gm - 1, g.gd, outH, outM, 0);

        const diffMinutes = Math.max(0, Math.floor((checkOutDate.getTime() - checkInDate.getTime()) / 60000));
        const normalMinutes = settings.normalWorkHours * 60;
        const overtimeMinutes = Math.max(0, diffMinutes - normalMinutes);

        const entry = {
            date: dateStr,
            checkIn: checkInDate.toISOString(),
            checkOut: checkOutDate.toISOString(),
            workMinutes: diffMinutes,
            overtimeMinutes: overtimeMinutes,
            reason: reason,
            status: 'completed'
        };

        await DB.saveEntry(entry);
        this.showToast('رکورد دستی ذخیره شد ✓');
        this.closeManualModal();
        await this.renderHistory();
        await this.refreshDashboard();
    }

    // ==================== صفحه تاریخچه ====================
    async renderHistory() {
        const listContainer = document.getElementById('historyListContainer');
        const entries = await DB.getAllEntries();

        if (entries.length === 0) {
            listContainer.innerHTML = `
                <div style="text-align: center; color: var(--text-muted); padding: 40px 0;">
                    هنوز رکوردی ثبت نشده است. با زدن دکمه بزرگ در صفحه اصلی یا دکمه «ثبت دستی» شروع کنید!
                </div>
            `;
            return;
        }

        listContainer.innerHTML = entries.map(item => {
            const inTime = item.checkIn ? new Date(item.checkIn) : null;
            const outTime = item.checkOut ? new Date(item.checkOut) : null;

            const timeInFormatted = inTime ? Jalali.formatTime(inTime) : '-';
            const timeOutFormatted = outTime ? Jalali.formatTime(outTime) : (item.status === 'active' ? 'در حال کار...' : '-');

            const hasOt = item.overtimeMinutes > 0;
            const otFormatted = hasOt ? Jalali.formatMinutes(item.overtimeMinutes) : 'ندارد';
            const workFormatted = Jalali.formatMinutes(item.workMinutes);

            const reasonDisplay = item.reason 
                ? `<span class="history-reason-text">✍️ ${item.reason}</span>`
                : (hasOt ? `<span class="history-reason-missing">⚠️ بدون عنوان (برای ثبت کلیک کنید)</span>` : `<span style="color: var(--text-muted);">عادی</span>`);

            return `
                <div class="history-item">
                    <div class="history-item-top">
                        <span class="history-date">${Jalali.formatJalaliStringReadable(item.date)}</span>
                        <div class="history-actions">
                            ${hasOt ? `<button class="icon-btn" onclick="window.App.openReasonModal(${item.id})" title="ثبت عنوان">✏️</button>` : ''}
                            <button class="icon-btn delete" onclick="window.App.deleteHistoryItem(${item.id})" title="حذف رکورد">🗑️</button>
                        </div>
                    </div>
                    <div class="history-item-body">
                        <div>
                            <span class="history-field-label">ورود:</span>
                            <span class="history-field-val">${timeInFormatted}</span>
                        </div>
                        <div>
                            <span class="history-field-label">خروج:</span>
                            <span class="history-field-val">${timeOutFormatted}</span>
                        </div>
                        <div>
                            <span class="history-field-label">اضافه کاری:</span>
                            <span class="${hasOt ? 'history-ot-badge' : 'history-field-val'}">${otFormatted}</span>
                        </div>
                    </div>
                    <div class="history-reason-box" onclick="window.App.openReasonModal(${item.id})">
                        <span>علت اضافه کاری:</span>
                        ${reasonDisplay}
                    </div>
                </div>
            `;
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
        const allEntries = await DB.getAllEntries();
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
        let daysWithOt = 0;

        entries.forEach(e => {
            if (e.status === 'completed') {
                totalWorkMinutes += (e.workMinutes || 0);
                totalOvertimeMinutes += (e.overtimeMinutes || 0);
                if (e.overtimeMinutes > 0) daysWithOt++;
            }
        });

        // به‌روزرسانی کارت خلاصه گزارش
        document.getElementById('reportTotalDaysBadge').textContent = `${Jalali.toPersianDigits(entries.length)} روز ثبت شده`;
        document.getElementById('reportTotalWorkHours').textContent = Jalali.formatMinutes(totalWorkMinutes);
        document.getElementById('reportTotalOvertimeHours').textContent = Jalali.formatMinutes(totalOvertimeMinutes);

        // محاسبه تخمین مبلغ
        const otHours = totalOvertimeMinutes / 60;
        const payout = Math.round(otHours * settings.hourlyRate * settings.overtimeMultiplier);
        document.getElementById('reportPayoutEstimate').textContent = `${Jalali.formatCurrency(payout)} تومان`;

        // لیست ردیف‌های ماه
        const listContainer = document.getElementById('reportDetailsList');
        if (entries.length === 0) {
            listContainer.innerHTML = '<div style="color: var(--text-muted); text-align: center; padding: 20px;">در این ماه رکوردی موجود نیست.</div>';
            return;
        }

        listContainer.innerHTML = entries.map(item => {
            return `
                <div class="history-item">
                    <div class="history-item-top">
                        <span class="history-date">${Jalali.formatJalaliStringReadable(item.date)}</span>
                        <span class="history-ot-badge">${Jalali.formatMinutes(item.overtimeMinutes)}</span>
                    </div>
                    <div style="font-size: 0.8rem; color: var(--text-secondary); margin-top: 4px;">
                        علت: ${item.reason ? `✍️ ${item.reason}` : '<span style="color: var(--color-yellow);">ثبت نشده</span>'}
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
        const s = await DB.getAllSettings();
        document.getElementById('setNormalHours').value = s.normalWorkHours;
        document.getElementById('setNotifyTime').value = s.notifyTime;
        document.getElementById('setOvertimeMultiplier').value = s.overtimeMultiplier;
        document.getElementById('setHourlyRate').value = s.hourlyRate;
    }

    async saveSettings() {
        const normalHours = Number(document.getElementById('setNormalHours').value) || 8;
        const notifyTime = document.getElementById('setNotifyTime').value || '21:00';
        const multiplier = Number(document.getElementById('setOvertimeMultiplier').value) || 1.4;
        const hourlyRate = Number(document.getElementById('setHourlyRate').value) || 0;

        await DB.setSetting('normalWorkHours', normalHours);
        await DB.setSetting('notifyTime', notifyTime);
        await DB.setSetting('overtimeMultiplier', multiplier);
        await DB.setSetting('hourlyRate', hourlyRate);

        this.showToast('تنظیمات ذخیره شد ✓');
        await this.refreshDashboard();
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

// مقداردهی و اجرای برنامه
window.addEventListener('DOMContentLoaded', () => {
    window.App = new OvertimeApp();
    window.App.init();
});
