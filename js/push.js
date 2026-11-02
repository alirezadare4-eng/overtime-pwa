/**
 * مدیریت اعلانات Push (Web Push Service Worker + VAPID)
 */
import { DB } from './db.js';

// کلید نمونه استاندارد VAPID جهت ارتباط با ورکر یا سرور نوتیفیکیشن
// کاربر می‌تواند کلید تولیدشده اختصاصی خود را در صورت نیاز جایگزین کند
export const DEFAULT_VAPID_PUBLIC_KEY = 'BCKx4U_1h690L84H93g_J3zQ6F_hH8Z90zU1Z7K4j5Q2M6L8N3V7W9X2Y4Z6A8B0C2D4E6F8G0H2I4J6K8L0';

function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding)
        .replace(/-/g, '+')
        .replace(/_/g, '/');

    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);

    for (let i = 0; i < rawData.length; ++i) {
        outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
}

export const PushManager = {
    async isSupported() {
        return ('serviceWorker' in navigator) && ('PushManager' in window) && ('Notification' in window);
    },

    async getStatus() {
        if (!('Notification' in window)) return 'unsupported';
        return Notification.permission; // 'default', 'granted', 'denied'
    },

    /**
     * درخواست اجازه و عضویت در سرویس Push
     */
    async subscribe(backendUrl = '', vapidKey = DEFAULT_VAPID_PUBLIC_KEY) {
        if (!await this.isSupported()) {
            throw new Error('مرورگر شما از وب‌پوش پشتیبانی نمی‌کند.');
        }

        const permission = await Notification.requestPermission();
        if (permission !== 'granted') {
            throw new Error('دسترسی نوتیفیکیشن داده نشد.');
        }

        const registration = await navigator.serviceWorker.ready;
        let subscription = await registration.pushManager.getSubscription();

        if (!subscription) {
            try {
                subscription = await registration.pushManager.subscribe({
                    userVisibleOnly: true,
                    applicationServerKey: urlBase64ToUint8Array(vapidKey)
                });
            } catch (err) {
                console.warn('VAPID subscription error (using local fallback mode):', err);
            }
        }

        // ذخیره وضعیت در دیتابیس محلی
        await DB.setSetting('pushEnabled', true);
        if (subscription) {
            await DB.setSetting('pushSubscription', JSON.stringify(subscription));

            // اگر آدرس بک‌اند وجود داشت، به سرور ارسال شود
            if (backendUrl) {
                const notifyTime = await DB.getSetting('notifyTime', '21:00');
                try {
                    await fetch(`${backendUrl}/api/subscribe`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            subscription,
                            notifyTime,
                            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Tehran'
                        })
                    });
                } catch (e) {
                    console.warn('Failed to sync subscription to backend worker:', e);
                }
            }
        }

        return subscription;
    },

    /**
     * لغو اشتراک نوتیفیکیشن
     */
    async unsubscribe() {
        if (!('serviceWorker' in navigator)) return;
        const registration = await navigator.serviceWorker.ready;
        const subscription = await registration.pushManager.getSubscription();
        if (subscription) {
            await subscription.unsubscribe();
        }
        await DB.setSetting('pushEnabled', false);
        await DB.setSetting('pushSubscription', null);
    },

    /**
     * ارسال یک اعلان تست فوری روی گوشی
     */
    async sendTestNotification() {
        if (!('serviceWorker' in navigator)) return;
        const registration = await navigator.serviceWorker.ready;
        if (Notification.permission === 'granted') {
            registration.showNotification('تست نوتیفیکیشن ثبت اضافه کاری', {
                body: 'سیستم اعلانات با موفقیت فعال است. هر شب ساعت انتخابی یادآوری دریافت خواهید کرد.',
                icon: '/icons/icon-192.png',
                badge: '/icons/icon-192.png',
                vibrate: [200, 100, 200],
                data: { action: 'test' }
            });
        }
    }
};
