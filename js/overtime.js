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
        const activeEntry = allEntries.find(entry => entry.status === 'active') || null;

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
        const regularBefore = todayEntries.filter(e => e.status === 'completed' && e.approvalStatus !== 'rejected' && !e.overtimeSession).reduce((total,e) => total + e.workMinutes,0);
        const liveMinutes = activeEntry?.overtimeSession ? currentShiftMinutes : Math.max(0,regularBefore+currentShiftMinutes-normalMinutes)-Math.max(0,regularBefore-normalMinutes);
        const todayTotalOvertime = todayCompletedOvertimeMinutes + liveMinutes;

        // رکوردهای ماه جاری
        const monthEntries = allEntries.filter(e => e.date && e.date.startsWith(currentMonthPrefix));
        let monthTotalWorkMinutes = 0;
        let monthTotalOvertimeMinutes = 0;
        let monthApprovedOvertimeMinutes = 0;
        let monthPendingOvertimeMinutes = 0;
        let daysWithOvertimeCount = 0;

        for (const e of monthEntries) {
            if (e.status === 'completed') {
                monthTotalWorkMinutes += (e.workMinutes || 0);
                const ot = (e.overtimeMinutes || 0);
                monthTotalOvertimeMinutes += ot;
                if (ot > 0) {
                    daysWithOvertimeCount++;
                    if (e.approvalStatus === 'approved') {
                        monthApprovedOvertimeMinutes += (e.approvedMinutes !== undefined ? e.approvedMinutes : ot);
                    } else if (e.approvalStatus === 'pending' || !e.approvalStatus) {
                        monthPendingOvertimeMinutes += ot;
                    }
                }
            }
        }

        // افزودن اضافه کاری زنده امروز به ماه در صورت وجود شیفت فعال
        if (isCurrentlyWorking && todayTotalOvertime > todayCompletedOvertimeMinutes) {
            monthTotalOvertimeMinutes += (todayTotalOvertime - todayCompletedOvertimeMinutes);
            monthPendingOvertimeMinutes += (todayTotalOvertime - todayCompletedOvertimeMinutes);
        }

        // کل رکوردهای در انتظار تایید سرپرست
        const pendingApprovalEntries = allEntries.filter(e => 
            e.status === 'completed' &&
            (e.overtimeMinutes > 0 || (e.workType && e.workType !== 'office') || e.needsReview) &&
            (e.approvalStatus === 'pending' || !e.approvalStatus)
        );

        // بررسی رکوردهایی که اضافه کاری دارند اما عنوان/علت آن‌ها هنوز ثبت نشده است
        const missingReasonEntries = allEntries.filter(e => 
            e.status === 'completed' &&
            e.overtimeMinutes > 0 &&
            (!e.reason || e.reason.trim() === '') && !e.workReport && !e.reviewReason
        );

        // پیدا کردن جدیدترین رکوردی که دلیل می‌خواهد
        const latestPendingReason = missingReasonEntries.length > 0 ? missingReasonEntries[0] : null;

        // محاسبه تخمین ریالی / تومانی مبلغ اضافه کاری ماه (فقط بر اساس ساعات تایید شده توسط سرپرست)
        // تا تأیید سرپرست، هیچ مبلغی قابل پرداخت نیست.
        const payableOvertimeMinutes = monthApprovedOvertimeMinutes;
        const overtimeHoursDecimal = payableOvertimeMinutes / 60;
        const estimatedPayout = Math.round(
            overtimeHoursDecimal * settings.hourlyRate * settings.overtimeMultiplier
        );

        return {
            settings,
            todayEntries,
            activeEntry,
            staleCheckIn,
            isCurrentlyWorking,
            currentShiftMinutes,
            todayWorkMinutes: todayTotalEstimatedWork,
            todayOvertimeMinutes: todayTotalOvertime,
            monthWorkMinutes: monthTotalWorkMinutes,
            monthTotalOvertimeMinutes,
            monthApprovedOvertimeMinutes,
            monthPendingOvertimeMinutes,
            pendingApprovalCount: pendingApprovalEntries.length,
            pendingApprovalEntries,
            daysWithOvertimeCount,
            estimatedPayout,
            isEstimatedUnapproved: monthApprovedOvertimeMinutes === 0 && monthPendingOvertimeMinutes > 0,
            latestPendingReason,
            missingReasonCount: missingReasonEntries.length
        };
    },

    /**
     * ماژول ضد تقلب مکانی با GPS (Geofencing)
     */
    GeoShield: {
        /**
         * محاسبه دقیق فاصله دو نقطه بر روی کره زمین به متر (فرمول Haversine)
         */
        calculateDistanceMeters(lat1, lon1, lat2, lon2) {
            const R = 6371e3; // شعاع زمین به متر
            const phi1 = lat1 * Math.PI / 180;
            const phi2 = lat2 * Math.PI / 180;
            const deltaPhi = (lat2 - lat1) * Math.PI / 180;
            const deltaLambda = (lon2 - lon1) * Math.PI / 180;

            const a = Math.sin(deltaPhi / 2) * Math.sin(deltaPhi / 2) +
                      Math.cos(phi1) * Math.cos(phi2) *
                      Math.sin(deltaLambda / 2) * Math.sin(deltaLambda / 2);
            const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

            return Math.round(R * c);
        },

        /**
         * دریافت موقعیت مکانی فعلی دستگاه با دقت بالا
         */
        async getCurrentPosition() {
            if (!window.isSecureContext) throw new Error('برای دریافت موقعیت گوشی، برنامه باید با HTTPS معتبر باز شود.');
            if (!('geolocation' in navigator)) {
                throw new Error('مرورگر شما از GPS پشتیبانی نمی‌کند.');
            }

            return new Promise((resolve, reject) => {
                navigator.geolocation.getCurrentPosition(
                    (pos) => {
                        resolve({
                            lat: pos.coords.latitude,
                            lng: pos.coords.longitude,
                            accuracy: pos.coords.accuracy,
                            capturedAt: new Date(pos.timestamp).toISOString()
                        });
                    },
                    (err) => {
                        let msg = 'دسترسی به موقعیت مکانی ناموفق بود.';
                        if (err.code === 1) msg = 'دسترسی به GPS توسط کاربر رد شد. برای ثبت، دسترسی لوکیشن را مجاز کنید.';
                        else if (err.code === 2) msg = 'موقعیت مکانی در دسترس نیست. لطفاً GPS گوشی را روشن کنید.';
                        else if (err.code === 3) msg = 'زمان دریافت موقعیت مکانی به پایان رسید (Timeout).';
                        reject(new Error(msg));
                    },
                    {
                        enableHighAccuracy: true,
                        timeout: 8000,
                        maximumAge: 0
                    }
                );
            });
        },

        /**
         * بررسی اینکه آیا کاربر داخل محدوده مجاز شرکت قرار دارد یا خیر
         */
        async verifyInOffice(settings) {
            try {
                const pos = await this.getCurrentPosition();
                const distance = this.calculateDistanceMeters(
                    pos.lat,
                    pos.lng,
                    settings.companyLat,
                    settings.companyLng
                );
                const allowedRadius = settings.geoRadius || 75;
                const maxAcc = settings.maxAccuracy || 200;
                const inRadius = Number.isFinite(pos.accuracy) && pos.accuracy <= maxAcc && distance <= allowedRadius;
                const locObj = { lat: pos.lat, lng: pos.lng, distance: distance, accuracy: pos.accuracy, capturedAt: pos.capturedAt };

                return {
                    allowed: inRadius,
                    inRadius: inRadius,
                    distance: distance,
                    distanceMeters: distance,
                    allowedRadius: allowedRadius,
                    lat: pos.lat,
                    lng: pos.lng,
                    location: locObj,
                    accuracy: pos.accuracy,
                    message: inRadius 
                        ? `موقعیت در محدوده مجاز شرکت تایید شد (فاصله: ${distance} متر)`
                        : (distance > allowedRadius 
                            ? `فاصله شما از شرکت ${distance} متر است (شعاع مجاز: ${allowedRadius} متر).` 
                            : `خطای GPS دستگاه شما ${Math.round(pos.accuracy)} متر است (حداکثر مجاز: ${maxAcc} متر). لطفاً نزدیک پنجره یا فضای باز امتحان کنید.`)
                };
            } catch (err) {
                console.warn('GeoShield check failed:', err);
                return {
                    allowed: false,
                    inRadius: false,
                    distance: 999999,
                    distanceMeters: 999999,
                    allowedRadius: settings.geoRadius,
                    lat: null,
                    lng: null,
                    location: null,
                    error: err.message,
                    message: err.message || 'خطا در دریافت موقعیت مکانی GPS'
                };
            }
        }
    },

    /**
     * ماژول ضد تقلب زمانی و بستن خودکار شیفت‌ها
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
