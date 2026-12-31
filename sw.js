const CACHE_NAME = 'ez-overtime-v14-units';
const ASSETS_TO_CACHE = [
    '/',
    '/index.html',
    '/manifest.json',
    '/css/style.css',
    '/css/Vazirmatn-Regular.woff2',
    '/css/Vazirmatn-Medium.woff2',
    '/css/Vazirmatn-Bold.woff2',
    '/js/app.js',
    '/js/db.js',
    '/js/accounts.js',
    '/js/jalali.js',
    '/js/overtime.js',
    '/js/push.js',
    '/js/export.js',
    '/icons/icon-192.png',
    '/icons/icon-512.png',
    '/icons/favicon.svg'
];

// نصب سرویس ورکر و کش کردن فایل‌های استاتیک
self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME).then((cache) => {
            return cache.addAll(ASSETS_TO_CACHE);
        }).then(() => self.skipWaiting())
    );
});

// فعال‌سازی و پاکسازی کش‌های قدیمی
self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys().then((keys) => {
            return Promise.all(
                keys.map((key) => {
                    if (key !== CACHE_NAME) {
                        return caches.delete(key);
                    }
                })
            );
        }).then(() => self.clients.claim())
    );
});

// پاسخ به درخواست‌های شبکه با استراتژی Network-First (همیشه دریافت آخرین نسخه و استفاده از کش در زمان آفلاین بودن)
self.addEventListener('fetch', (event) => {
    // فقط درخواست‌های GET با مبدا یکسان کش شوند
    const url = new URL(event.request.url);
    if (event.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

    event.respondWith(
        fetch(event.request)
            .then((networkResponse) => {
                if (networkResponse && networkResponse.status === 200 && networkResponse.type === 'basic') {
                    const responseToCache = networkResponse.clone();
                    caches.open(CACHE_NAME).then((cache) => {
                        cache.put(event.request, responseToCache);
                    });
                }
                return networkResponse;
            })
            .catch(() => {
                return caches.match(event.request).then((cachedResponse) => {
                    if (cachedResponse) {
                        return cachedResponse;
                    }
                    if (event.request.mode === 'navigate') {
                        return caches.match('/index.html');
                    }
                });
            })
    );
});

// دریافت رویداد Push از سرور
self.addEventListener('push', (event) => {
    let data = {
        title: 'یادآوری اضافه کاری',
        body: 'اضافه کاری ثبت شده شما هنوز عنوانی ندارد. لطفاً علت آن را مشخص کنید.',
        action: 'reason',
        date: ''
    };

    if (event.data) {
        try {
            data = Object.assign(data, event.data.json());
        } catch (e) {
            data.body = event.data.text();
        }
    }

    const options = {
        body: data.body,
        icon: '/icons/icon-192.png',
        badge: '/icons/icon-192.png',
        vibrate: [150, 50, 150],
        tag: 'overtime-reminder',
        renotify: true,
        data: {
            url: `/?action=reason&date=${encodeURIComponent(data.date || '')}`
        }
    };

    event.waitUntil(
        self.registration.showNotification(data.title, options)
    );
});

// کلیک روی اعلان و باز شدن مستقیم روی فرم ثبت دلیل
self.addEventListener('notificationclick', (event) => {
    event.notification.close();

    const targetUrl = event.notification.data && event.notification.data.url
        ? event.notification.data.url
        : '/?action=reason';

    event.waitUntil(
        clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
            for (let client of windowClients) {
                if ('focus' in client) {
                    client.navigate(targetUrl);
                    return client.focus();
                }
            }
            if (clients.openWindow) {
                return clients.openWindow(targetUrl);
            }
        })
    );
});
