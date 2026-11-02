/**
 * بک‌اند سبک Cloudflare Worker برای ارسال اعلان‌های وب‌پوش شبانه
 * بدون ذخیره اطلاعات خصوصی کاربر (فقط آدرس endpoint اشتراک و ساعت اعلان)
 */
import webpush from 'web-push';

export default {
  // ۱. مدیریت درخواست‌های ذخیره اشتراک مرورگر
  async fetch(request, env) {
    const url = new URL(request.url);

    // پاسخ به درخواست‌های CORS
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        headers: {
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
        },
      });
    }

    // ثبت یا به‌روزرسانی اشتراک نوتیفیکیشن
    if (url.pathname === '/api/subscribe' && request.method === 'POST') {
      try {
        const data = await request.json();
        const { subscription, notifyTime = '21:00' } = data;

        if (!subscription || !subscription.endpoint) {
          return new Response(JSON.stringify({ error: 'اشتراک نامعتبر است' }), { status: 400 });
        }

        // ذخیره در Cloudflare KV (کلید بر مبنای هش اندپوئینت)
        const key = `sub_${btoa(subscription.endpoint).substring(0, 32)}`;
        await env.SUBSCRIPTIONS_KV.put(key, JSON.stringify({
          subscription,
          notifyTime,
          updatedAt: Date.now()
        }));

        return new Response(JSON.stringify({ success: true, message: 'اشتراک با موفقیت ثبت شد' }), {
          headers: {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*'
          }
        });
      } catch (err) {
        return new Response(JSON.stringify({ error: err.message }), { status: 500 });
      }
    }

    return new Response('سرویس اعلان اضافه کاری فعال است.', { status: 200 });
  },

  // ۲. کرون‌جاب زمان‌بندی‌شده (Cron Trigger)
  async scheduled(event, env, ctx) {
    // تنظیمات VAPID
    webpush.setVapidDetails(
      'mailto:admin@example.com',
      env.VAPID_PUBLIC_KEY,
      env.VAPID_PRIVATE_KEY
    );

    // دریافت لیست اشتراک‌ها از KV
    const list = await env.SUBSCRIPTIONS_KV.list({ prefix: 'sub_' });
    
    // زمان جاری به وقت تهران
    const now = new Date();
    const tehranHours = String((now.getUTCHours() + 3) % 24).padStart(2, '0');
    const tehranMinutes = String(now.getUTCMinutes()).padStart(2, '0');
    const currentTimeStr = `${tehranHours}:${tehranMinutes}`;

    for (const key of list.keys) {
      const recordStr = await env.SUBSCRIPTIONS_KV.get(key.name);
      if (!recordStr) continue;

      const record = JSON.parse(recordStr);
      // ارسال فقط در ساعت تعیین‌شده کاربر (مثلاً ۲۱:۰۰)
      if (record.notifyTime === currentTimeStr) {
        const payload = JSON.stringify({
          title: 'یادآوری اضافه کاری',
          body: 'امروز اضافه کاری ثبت شده داری. برای چی بود؟ لمس کن و بنویس.',
          action: 'reason'
        });

        try {
          await webpush.sendNotification(record.subscription, payload);
        } catch (e) {
          if (e.statusCode === 410 || e.statusCode === 404) {
            // حذف اشتراک‌های منقضی
            await env.SUBSCRIPTIONS_KV.delete(key.name);
          }
        }
      }
    }
  }
};
