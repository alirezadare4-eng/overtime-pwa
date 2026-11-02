/**
 * منطق و محاسبات تخصصی کارکرد و اضافه کاری
 */
import { DB } from './db.js';
import { Jalali } from './jalali.js';

export const OvertimeEngine = {
    /**
     * محاسبه زنده خلاصه وضعیت امروز و ماه جاری
     */
    async getDashboardMetrics() {
        const settings = await DB.getAllSettings();
        const todayStr = Jalali.getTodayJalaliString();
        const currentMonthPrefix = todayStr.substring(0, 7); // YYYY-MM

        const allEntries = await DB.getAllEntries();
        const activeEntry = await DB.getActiveEntry();

        // بررسی اینکه آیا کاربر خروج دیروز (یا روزهای قبل) را فراموش کرده است؟
        let staleCheckIn = null;
        if (activeEntry && activeEntry.date !== todayStr) {
            staleCheckIn = activeEntry;
        }

        // رکوردهای امروز
        const todayEntries = allEntries.filter(e => e.date === todayStr);

        // محاسبه مجموع کارکرد امروز (شامل رکورد جاری در صورت فعال بودن)
        let todayCompletedWorkMinutes = 0;
        let todayCompletedOvertimeMinutes = 0;

        for (const e of todayEntries) {
            if (e.status === 'completed') {
                todayCompletedWorkMinutes += (e.workMinutes || 0);
                todayCompletedOvertimeMinutes += (e.overtimeMinutes || 0);
            }
        }

        // اگر الان سرکار است و رکورد باز مال امروز است:
        let isCurrentlyWorking = false;
        let currentShiftMinutes = 0;
        if (activeEntry && activeEntry.date === todayStr) {
            isCurrentlyWorking = true;
            const inTime = new Date(activeEntry.checkIn).getTime();
            const now = Date.now();
            currentShiftMinutes = Math.max(0, Math.floor((now - inTime) / 60000));
        }

        const todayTotalEstimatedWork = todayCompletedWorkMinutes + currentShiftMinutes;
        const normalMinutes = settings.normalWorkHours * 60;
        const todayTotalOvertime = Math.max(0, todayTotalEstimatedWork - normalMinutes);

        // رکوردهای ماه جاری
        const monthEntries = allEntries.filter(e => e.date && e.date.startsWith(currentMonthPrefix));
        let monthTotalWorkMinutes = 0;
        let monthTotalOvertimeMinutes = 0;
        let daysWithOvertimeCount = 0;

        for (const e of monthEntries) {
            if (e.status === 'completed') {
                monthTotalWorkMinutes += (e.workMinutes || 0);
                const ot = (e.overtimeMinutes || 0);
                monthTotalOvertimeMinutes += ot;
                if (ot > 0) daysWithOvertimeCount++;
            }
        }

        // افزودن اضافه کاری زنده امروز به ماه در صورت وجود شیفت فعال
        if (isCurrentlyWorking && todayTotalOvertime > todayCompletedOvertimeMinutes) {
            monthTotalOvertimeMinutes += (todayTotalOvertime - todayCompletedOvertimeMinutes);
        }

        // بررسی رکوردهایی که اضافه کاری دارند اما عنوان/علت آن‌ها هنوز ثبت نشده است
        // مخصوصاً دیروز یا روزهای اخیر
        const missingReasonEntries = allEntries.filter(e => 
            e.status === 'completed' &&
            e.overtimeMinutes > 0 &&
            (!e.reason || e.reason.trim() === '')
        );

        // پیدا کردن جدیدترین رکوردی که دلیل می‌خواهد
        const latestPendingReason = missingReasonEntries.length > 0 ? missingReasonEntries[0] : null;

        // محاسبه تخمین ریالی / تومانی مبلغ اضافه کاری ماه
        // فرمول: (کل ساعات اضافه کاری) × (دستمزد ساعتی عادی) × (ضریب اضافه کاری مثلاً 1.4)
        const overtimeHoursDecimal = monthTotalOvertimeMinutes / 60;
        const estimatedPayout = Math.round(
            overtimeHoursDecimal * settings.hourlyRate * settings.overtimeMultiplier
        );

        return {
            settings,
            activeEntry,
            staleCheckIn,
            isCurrentlyWorking,
            currentShiftMinutes,
            todayWorkMinutes: todayTotalEstimatedWork,
            todayOvertimeMinutes: todayTotalOvertime,
            monthWorkMinutes: monthTotalWorkMinutes,
            monthOvertimeMinutes: monthTotalOvertimeMinutes,
            daysWithOvertimeCount,
            estimatedPayout,
            latestPendingReason,
            missingReasonCount: missingReasonEntries.length
        };
    },

    /**
     * محاسبه کارکرد و اضافه کاری برای یک روز خاص با ساعات دستی
     */
    computeWorkAndOvertime(checkInIso, checkOutIso, normalHours = 8) {
        if (!checkInIso || !checkOutIso) return { workMinutes: 0, overtimeMinutes: 0 };
        const inTime = new Date(checkInIso).getTime();
        const outTime = new Date(checkOutIso).getTime();
        const diffMs = Math.max(0, outTime - inTime);
        const workMinutes = Math.floor(diffMs / 60000);
        const normalMinutes = normalHours * 60;
        const overtimeMinutes = Math.max(0, workMinutes - normalMinutes);
        return { workMinutes, overtimeMinutes };
    }
};
