/**
 * سرور سبک Node.js جهت مدیریت Push Notifications با کتابخانه web-push
 * قابلیت اجرا روی هر سرور لینوکسی یا ویندوزی شخصی با node
 */
const express = require('express');
const cors = require('cors');
const webpush = require('web-push');
const cron = require('node-cron');
const fs = require('fs');
const path = require('path');

const app = express();
app.use(cors());
app.use(express.json());

const DB_FILE = path.join(__dirname, 'subscriptions.json');

// کلیدهای VAPID (تولید با npx web-push generate-vapid-keys)
const VAPID_PUBLIC_KEY = process.env.VAPID_PUBLIC_KEY || 'BCKx4U_1h690L84H93g_J3zQ6F_hH8Z90zU1Z7K4j5Q2M6L8N3V7W9X2Y4Z6A8B0C2D4E6F8G0H2I4J6K8L0';
const VAPID_PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY || 'YOUR_PRIVATE_VAPID_KEY';

webpush.setVapidDetails(
    'mailto:support@sepehryar.com',
    VAPID_PUBLIC_KEY,
    VAPID_PRIVATE_KEY
);

// خواندن اشتراک‌ها
function getSubscriptions() {
    if (!fs.existsSync(DB_FILE)) return [];
    try {
        return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    } catch {
        return [];
    }
}

// ذخیره اشتراک‌ها
function saveSubscriptions(subs) {
    fs.writeFileSync(DB_FILE, JSON.stringify(subs, null, 2), 'utf8');
}

// اندپوئینت ثبت اشتراک نوتیفیکیشن
app.post('/api/subscribe', (req, res) => {
    const { subscription, notifyTime = '21:00' } = req.body;
    if (!subscription || !subscription.endpoint) {
        return res.status(400).json({ error: 'اشتراک نامعتبر است' });
    }

    const subs = getSubscriptions();
    const existingIndex = subs.findIndex(s => s.subscription.endpoint === subscription.endpoint);

    if (existingIndex >= 0) {
        subs[existingIndex] = { subscription, notifyTime, updatedAt: new Date().toISOString() };
    } else {
        subs.push({ subscription, notifyTime, updatedAt: new Date().toISOString() });
    }

    saveSubscriptions(subs);
    res.json({ success: true, message: 'اشتراک ثبت شد.' });
});

// کرون‌جاب بررسی دقیقه‌ای برای ارسال نوتیفیکیشن شبانه
cron.schedule('* * * * *', async () => {
    const now = new Date();
    // ساعت فعلی محلی ایران (HH:MM)
    const tehranTime = now.toLocaleTimeString('en-GB', { timeZone: 'Asia/Tehran', hour: '2-digit', minute: '2-digit' });

    const subs = getSubscriptions();
    for (let i = subs.length - 1; i >= 0; i--) {
        const item = subs[i];
        if (item.notifyTime === tehranTime) {
            const payload = JSON.stringify({
                title: 'یادآوری اضافه کاری',
                body: 'امروز اضافه کاری ثبت شده داری. برای چی بود؟ لمس کن و بنویس.',
                action: 'reason'
            });

            try {
                await webpush.sendNotification(item.subscription, payload);
                console.log(`Notification sent at ${tehranTime} to endpoint`);
            } catch (err) {
                if (err.statusCode === 410 || err.statusCode === 404) {
                    // حذف اشتراک نامعتبر
                    subs.splice(i, 1);
                    saveSubscriptions(subs);
                }
            }
        }
    }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log(`Web Push Notification Server running on port ${PORT}`);
});
