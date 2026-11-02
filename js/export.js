/**
 * ماژول صدور گزارش‌های CSV با انکودینگ UTF-8 BOM مخصوص اکسل فارسی و نسخه پرینت PDF
 */
import { Jalali } from './jalali.js';

export const Exporter = {
    /**
     * خروجی فایل اکسل / CSV با انکودینگ استاندارد UTF-8 BOM
     */
    downloadCsv(entries, monthTitle = 'گزارش اضافه کاری') {
        if (!entries || entries.length === 0) {
            alert('رکوردی برای صدور فایل اکسل یافت نشد.');
            return;
        }

        const headers = [
            'ردیف',
            'تاریخ شمسی',
            'روز هفته',
            'ساعت ورود',
            'ساعت خروج',
            'مجموع کارکرد',
            'ساعت اضافه کاری',
            'عنوان / علت اضافه کاری'
        ];

        const rows = entries.map((e, index) => {
            const inTime = e.checkIn ? new Date(e.checkIn) : null;
            const outTime = e.checkOut ? new Date(e.checkOut) : null;

            const timeInStr = inTime ? `${String(inTime.getHours()).padStart(2, '0')}:${String(inTime.getMinutes()).padStart(2, '0')}` : '-';
            const timeOutStr = outTime ? `${String(outTime.getHours()).padStart(2, '0')}:${String(outTime.getMinutes()).padStart(2, '0')}` : '-';

            const workHours = (e.workMinutes ? (e.workMinutes / 60).toFixed(2) : '0.00');
            const otHours = (e.overtimeMinutes ? (e.overtimeMinutes / 60).toFixed(2) : '0.00');

            const dayName = inTime ? Jalali.weekDayNames[inTime.getDay()] : '-';

            return [
                index + 1,
                e.date,
                dayName,
                timeInStr,
                timeOutStr,
                workHours,
                otHours,
                `"${(e.reason || '').replace(/"/g, '""')}"`
            ];
        });

        // افزودن BOM برای اینکه اکسل ویندوز متون فارسی را بدون مشکل باز کند
        const BOM = '\uFEFF';
        const csvContent = BOM + [
            headers.join(','),
            ...rows.map(r => r.join(','))
        ].join('\r\n');

        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
        const link = document.createElement('a');
        const url = URL.createObjectURL(blob);
        const filename = `${monthTitle.replace(/\s+/g, '_')}_${Date.now()}.csv`;

        link.setAttribute('href', url);
        link.setAttribute('download', filename);
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
    },

    /**
     * پیش‌نمایش و آماده‌سازی صفحه برای پرینت / ذخیره مستقیم به صورت PDF
     */
    printMonthlyReport(monthTitle, stats, entries) {
        window.print();
    }
};
