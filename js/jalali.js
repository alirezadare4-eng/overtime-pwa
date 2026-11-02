/**
 * ماژول تقویم شمسی (جلالی) و تبدیل تاریخ کاملاً آفلاین و مستقل
 */
export const Jalali = {
    monthNames: [
        'فروردین', 'اردیبهشت', 'خرداد',
        'تیر', 'مرداد', 'شهریور',
        'مهر', 'آبان', 'آذر',
        'دی', 'بهمن', 'اسفند'
    ],

    weekDayNames: [
        'یکشنبه', 'دوشنبه', 'سه‌شنبه',
        'چهارشنبه', 'پنج‌شنبه', 'جمعه', 'شنبه'
    ],

    /**
     * تبدیل ارقام انگلیسی به فارسی
     */
    toPersianDigits(str) {
        if (str === null || str === undefined) return '';
        const persianDigits = ['۰', '۱', '۲', '۳', '۴', '۵', '۶', '۷', '۸', '۹'];
        return String(str).replace(/[0-9]/g, w => persianDigits[+w]);
    },

    /**
     * تبدیل ارقام فارسی به انگلیسی
     */
    toEnglishDigits(str) {
        if (!str) return '';
        return String(str)
            .replace(/[۰-۹]/g, d => d.charCodeAt(0) - 1776)
            .replace(/[٠-٩]/g, d => d.charCodeAt(0) - 1632);
    },

    /**
     * تبدیل میلادی به شمسی
     */
    toJalali(gy, gm, gd) {
        const g_d_m = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
        let jy = (gy <= 1600) ? 0 : 979;
        gy -= (gy <= 1600) ? 621 : 1600;
        const gy2 = (gm > 2) ? (gy + 1) : gy;
        let days = (365 * gy) + Math.floor((gy2 + 3) / 4) - Math.floor((gy2 + 99) / 100) +
            Math.floor((gy2 + 399) / 400) - 80 + gd + g_d_m[gm - 1];
        jy += 33 * Math.floor(days / 12053);
        days %= 12053;
        jy += 4 * Math.floor(days / 1461);
        days %= 1461;
        jy += Math.floor((days - 1) / 365);
        if (days > 0) days = (days - 1) % 365;
        let jm, jd;
        if (days < 186) {
            jm = 1 + Math.floor(days / 31);
            jd = 1 + (days % 31);
        } else {
            jm = 7 + Math.floor((days - 186) / 30);
            jd = 1 + ((days - 186) % 30);
        }
        return { jy, jm, jd };
    },

    /**
     * تبدیل شمسی به میلادی
     */
    toGregorian(jy, jm, jd) {
        let gy = (jy <= 979) ? 621 : 1600;
        jy -= (jy <= 979) ? 0 : 979;
        let days = (365 * jy) + (Math.floor(jy / 33) * 8) + Math.floor(((jy % 33) + 3) / 4) +
            78 + jd + ((jm < 7) ? (jm - 1) * 31 : ((jm - 7) * 30) + 186);
        gy += 400 * Math.floor(days / 146097);
        days %= 146097;
        if (days > 36524) {
            gy += 100 * Math.floor(--days / 36524);
            days %= 36524;
            if (days >= 365) days++;
        }
        gy += 4 * Math.floor(days / 1461);
        days %= 1461;
        gy += Math.floor((days - 1) / 365);
        if (days > 0) days = (days - 1) % 365;
        const sal_a = [0, 31, ((gy % 4 === 0 && gy % 100 !== 0) || (gy % 400 === 0)) ? 29 : 28,
            31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
        let gm;
        for (gm = 0; gm < 13; gm++) {
            const v = sal_a[gm];
            if (days < v) break;
            days -= v;
        }
        const gd = days + 1;
        return { gy, gm, gd };
    },

    /**
     * تاریخ امروز به فرمت YYYY-MM-DD شمسی (با ارقام انگلیسی برای کلید ایندکس)
     */
    getTodayJalaliString(dateObj = new Date()) {
        const j = this.toJalali(dateObj.getFullYear(), dateObj.getMonth() + 1, dateObj.getDate());
        const mm = String(j.jm).padStart(2, '0');
        const dd = String(j.jd).padStart(2, '0');
        return `${j.jy}-${mm}-${dd}`;
    },

    /**
     * متن خوانا به زبان فارسی، مثل: دوشنبه ۱۲ آبان ۱۴۰۵
     */
    formatJalaliDateFull(dateObj = new Date()) {
        const j = this.toJalali(dateObj.getFullYear(), dateObj.getMonth() + 1, dateObj.getDate());
        const dayName = this.weekDayNames[dateObj.getDay()];
        const monthName = this.monthNames[j.jm - 1];
        return `${dayName} ${this.toPersianDigits(j.jd)} ${monthName} ${this.toPersianDigits(j.jy)}`;
    },

    /**
     * فرمت تاریخ از روی رشته YYYY-MM-DD
     */
    formatJalaliStringReadable(jalaliStr) {
        if (!jalaliStr) return '';
        const parts = jalaliStr.split('-').map(Number);
        if (parts.length !== 3) return jalaliStr;
        const [jy, jm, jd] = parts;
        const monthName = this.monthNames[jm - 1] || '';
        return `${this.toPersianDigits(jd)} ${monthName} ${this.toPersianDigits(jy)}`;
    },

    /**
     * فرمت ساعت دو رقمی فارسی: ۰۸:۱۵
     */
    formatTime(dateObj = new Date()) {
        const h = String(dateObj.getHours()).padStart(2, '0');
        const m = String(dateObj.getMinutes()).padStart(2, '0');
        return this.toPersianDigits(`${h}:${m}`);
    },

    /**
     * تبدیل دقیقه به فرمت ساعت و دقیقه فارسی
     * مثال: 95 دقیقه -> ۱ ساعت و ۳۵ دقیقه
     */
    formatMinutes(minutes) {
        if (!minutes || minutes <= 0) return '۰ دقیقه';
        const h = Math.floor(minutes / 60);
        const m = Math.round(minutes % 60);
        if (h === 0) return `${this.toPersianDigits(m)} دقیقه`;
        if (m === 0) return `${this.toPersianDigits(h)} ساعت`;
        return `${this.toPersianDigits(h)} ساعت و ${this.toPersianDigits(m)} دقیقه`;
    },

    /**
     * فرمت کوتاه ساعت و دقیقه: ۰۱:۳۵
     */
    formatMinutesShort(minutes) {
        if (!minutes || minutes <= 0) return '۰۰:۰۰';
        const h = String(Math.floor(minutes / 60)).padStart(2, '0');
        const m = String(Math.round(minutes % 60)).padStart(2, '0');
        return this.toPersianDigits(`${h}:${m}`);
    },

    /**
     * فرمت سه‌رقمی قیمت با کاما و تبدیل به فارسی
     */
    formatCurrency(amount) {
        if (!amount || isNaN(amount)) return '۰';
        const formatted = Math.round(amount).toLocaleString('en-US');
        return this.toPersianDigits(formatted);
    }
};
