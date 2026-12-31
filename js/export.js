/**
 * ماژول صدور گزارش‌های CSV با انکودینگ UTF-8 BOM مخصوص اکسل فارسی و نسخه پرینت PDF
 * شامل نام پرسنل، نوع محل کار، وضعیت تایید سرپرست و جزئیات تردد
 */
import { Jalali } from './jalali.js';
const safeCell = value => { const s = String(value || ''); return (/^[\s]*[=+@-]/.test(s) ? "'" + s : s).replace(/"/g, '""'); };

const WORK_TYPES = { office: 'شرکت', remote: 'دورکاری', mission: 'مأموریت' };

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
            'نام پرسنل',
            'نوع محل کار',
            'تاریخ شمسی',
            'روز هفته',
            'ساعت ورود',
            'ساعت خروج',
            'مجموع کارکرد (ساعت)',
            'ساعت اضافه کاری',
            'وضعیت تایید سرپرست',
            'ساعت اضافه کاری مصوب',
            'شرح / علت اضافه کاری',
            'گزارش پایان کار / مأموریت'
        ];

        const rows = entries.map((e, index) => {
            const inTime = e.checkIn ? new Date(e.checkIn) : null;
            const outTime = e.checkOut ? new Date(e.checkOut) : null;

            const timeInStr = inTime ? `${String(inTime.getHours()).padStart(2, '0')}:${String(inTime.getMinutes()).padStart(2, '0')}` : '-';
            const timeOutStr = outTime ? `${String(outTime.getHours()).padStart(2, '0')}:${String(outTime.getMinutes()).padStart(2, '0')}` : '-';

            const workHours = (e.workMinutes ? (e.workMinutes / 60).toFixed(2) : '0.00');
            const otHours = (e.overtimeMinutes ? (e.overtimeMinutes / 60).toFixed(2) : '0.00');

            const dayName = inTime ? Jalali.weekDayNames[inTime.getDay()] : '-';

            const workTypeStr = WORK_TYPES[e.workType] || WORK_TYPES.office;

            // برچسب وضعیت تایید سرپرست
            let statusText = 'عادی';
            if (e.approvalStatus === 'approved') statusText = 'تایید شده ✓';
            else if (e.approvalStatus === 'returned') statusText = 'برگشت برای اصلاح';
            else if (e.approvalStatus === 'rejected') statusText = 'رد شده ✕';
            else statusText = 'در انتظار تایید ⏳';

            const approvedOtHours = e.approvedMinutes != null ? (e.approvedMinutes / 60).toFixed(2) : (e.approvalStatus === 'approved' ? otHours : '0.00');
            const empName = e.employeeName ? `"${safeCell(e.employeeName)}"` : '"پرسنل"';

            const reasonDesc = e.reason || e.workDescription || '';
            const reportDesc = e.workReport || '';

            return [
                index + 1,
                empName,
                `"${workTypeStr}"`,
                e.date,
                dayName,
                timeInStr,
                timeOutStr,
                workHours,
                otHours,
                `"${statusText}"`,
                approvedOtHours,
                `"${safeCell(reasonDesc)}"`,
                `"${safeCell(reportDesc)}"`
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
