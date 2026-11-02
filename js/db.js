/**
 * مدیریت دیتابیس محلی آفلاین IndexedDB
 * امنیت داده: تمام داده‌ها به صورت ۱۰۰٪ آفلاین روی حافظه مرورگر کاربر ذخیره می‌شوند.
 */
const DB_NAME = 'EzOvertimeDB';
const DB_VERSION = 1;

export const DB = {
    _db: null,

    async init() {
        if (this._db) return this._db;
        return new Promise((resolve, reject) => {
            const request = indexedDB.open(DB_NAME, DB_VERSION);

            request.onupgradeneeded = (event) => {
                const db = event.target.result;

                // جدول رکوردهای تردد و کارکرد
                if (!db.objectStoreNames.contains('entries')) {
                    const entriesStore = db.createObjectStore('entries', { keyPath: 'id', autoIncrement: true });
                    entriesStore.createIndex('date', 'date', { unique: false });
                    entriesStore.createIndex('status', 'status', { unique: false });
                }

                // جدول تنظیمات برنامه
                if (!db.objectStoreNames.contains('settings')) {
                    db.createObjectStore('settings', { keyPath: 'key' });
                }
            };

            request.onsuccess = (event) => {
                this._db = event.target.result;
                resolve(this._db);
            };

            request.onerror = (event) => {
                console.error('IndexedDB open error:', event.target.error);
                reject(event.target.error);
            };
        });
    },

    // ==================== تنظیمات (Settings) ====================

    async getSetting(key, defaultValue = null) {
        const db = await this.init();
        return new Promise((resolve) => {
            const tx = db.transaction('settings', 'readonly');
            const store = tx.objectStore('settings');
            const req = store.get(key);
            req.onsuccess = () => {
                if (req.result !== undefined) {
                    resolve(req.result.value);
                } else {
                    resolve(defaultValue);
                }
            };
            req.onerror = () => resolve(defaultValue);
        });
    },

    async setSetting(key, value) {
        const db = await this.init();
        return new Promise((resolve, reject) => {
            const tx = db.transaction('settings', 'readwrite');
            const store = tx.objectStore('settings');
            const req = store.put({ key, value });
            req.onsuccess = () => resolve(true);
            req.onerror = (e) => reject(e.target.error);
        });
    },

    async getAllSettings() {
        const normalHours = await this.getSetting('normalWorkHours', 8);
        const notifyTime = await this.getSetting('notifyTime', '21:00');
        const multiplier = await this.getSetting('overtimeMultiplier', 1.4);
        const hourlyRate = await this.getSetting('hourlyRate', 0);
        const pushEnabled = await this.getSetting('pushEnabled', false);

        return {
            normalWorkHours: Number(normalHours) || 8,
            notifyTime: notifyTime || '21:00',
            overtimeMultiplier: Number(multiplier) || 1.4,
            hourlyRate: Number(hourlyRate) || 0,
            pushEnabled: !!pushEnabled
        };
    },

    // ==================== رکوردها (Entries) ====================

    /**
     * دریافت آخرین رکوردی که هنوز خروج آن ثبت نشده است (در وضعیت active)
     */
    async getActiveEntry() {
        const db = await this.init();
        return new Promise((resolve) => {
            const tx = db.transaction('entries', 'readonly');
            const store = tx.objectStore('entries');
            const index = store.index('status');
            const req = index.getAll('active');

            req.onsuccess = () => {
                const results = req.result;
                if (results && results.length > 0) {
                    // آخرین مورد باز
                    resolve(results[results.length - 1]);
                } else {
                    resolve(null);
                }
            };
            req.onerror = () => resolve(null);
        });
    },

    /**
     * ثبت ورود جدید
     */
    async addCheckIn(dateString, timestamp = new Date().toISOString()) {
        const db = await this.init();
        return new Promise((resolve, reject) => {
            const tx = db.transaction('entries', 'readwrite');
            const store = tx.objectStore('entries');
            const newRecord = {
                date: dateString, // YYYY-MM-DD Jalali
                checkIn: timestamp,
                checkOut: null,
                workMinutes: 0,
                overtimeMinutes: 0,
                reason: '',
                status: 'active'
            };
            const req = store.add(newRecord);
            req.onsuccess = () => {
                newRecord.id = req.result;
                resolve(newRecord);
            };
            req.onerror = (e) => reject(e.target.error);
        });
    },

    /**
     * ثبت خروج برای یک رکورد
     */
    async addCheckOut(entryId, checkOutTimestamp = new Date().toISOString(), normalWorkHours = 8) {
        const db = await this.init();
        return new Promise((resolve, reject) => {
            const tx = db.transaction('entries', 'readwrite');
            const store = tx.objectStore('entries');
            const getReq = store.get(entryId);

            getReq.onsuccess = () => {
                const record = getReq.result;
                if (!record) {
                    reject(new Error('رکورد یافت نشد'));
                    return;
                }

                record.checkOut = checkOutTimestamp;
                record.status = 'completed';

                // محاسبه دقایق کارکرد
                const inTime = new Date(record.checkIn).getTime();
                const outTime = new Date(checkOutTimestamp).getTime();
                const diffMs = Math.max(0, outTime - inTime);
                const totalMinutes = Math.floor(diffMs / 60000);

                record.workMinutes = totalMinutes;

                // محاسبه اضافه کاری (دقایق مازاد بر ساعت استاندارد)
                const normalMinutes = normalWorkHours * 60;
                record.overtimeMinutes = Math.max(0, totalMinutes - normalMinutes);

                const putReq = store.put(record);
                putReq.onsuccess = () => resolve(record);
                putReq.onerror = (e) => reject(e.target.error);
            };

            getReq.onerror = (e) => reject(e.target.error);
        });
    },

    /**
     * به‌روزرسانی یا ذخیره مستقیم یک رکورد
     */
    async saveEntry(entry) {
        const db = await this.init();
        return new Promise((resolve, reject) => {
            const tx = db.transaction('entries', 'readwrite');
            const store = tx.objectStore('entries');
            const req = store.put(entry);
            req.onsuccess = () => resolve(entry);
            req.onerror = (e) => reject(e.target.error);
        });
    },

    /**
     * ثبت یا ویرایش دلیل/عنوان اضافه کاری
     */
    async setOvertimeReason(entryId, reasonText) {
        const db = await this.init();
        return new Promise((resolve, reject) => {
            const tx = db.transaction('entries', 'readwrite');
            const store = tx.objectStore('entries');
            const getReq = store.get(entryId);

            getReq.onsuccess = () => {
                const record = getReq.result;
                if (!record) {
                    reject(new Error('رکورد پیدا نشد'));
                    return;
                }
                record.reason = (reasonText || '').trim();
                const putReq = store.put(record);
                putReq.onsuccess = () => resolve(record);
                putReq.onerror = (e) => reject(e.target.error);
            };
            getReq.onerror = (e) => reject(e.target.error);
        });
    },

    /**
     * حذف یک رکورد
     */
    async deleteEntry(entryId) {
        const db = await this.init();
        return new Promise((resolve, reject) => {
            const tx = db.transaction('entries', 'readwrite');
            const store = tx.objectStore('entries');
            const req = store.delete(entryId);
            req.onsuccess = () => resolve(true);
            req.onerror = (e) => reject(e.target.error);
        });
    },

    /**
     * دریافت تمام رکوردهای ثبت شده به ترتیب نزولی (جدیدترین به قدیمی‌ترین)
     */
    async getAllEntries() {
        const db = await this.init();
        return new Promise((resolve) => {
            const tx = db.transaction('entries', 'readonly');
            const store = tx.objectStore('entries');
            const req = store.getAll();
            req.onsuccess = () => {
                const list = (req.result || []).sort((a, b) => {
                    const timeA = new Date(a.checkIn).getTime();
                    const timeB = new Date(b.checkIn).getTime();
                    return timeB - timeA;
                });
                resolve(list);
            };
            req.onerror = () => resolve([]);
        });
    },

    /**
     * دریافت رکوردهای یک ماه خاص شمسی (مثلاً "1405-08")
     */
    async getEntriesByMonth(jalaliYearMonth) {
        const all = await this.getAllEntries();
        return all.filter(item => item.date && item.date.startsWith(jalaliYearMonth));
    },

    /**
     * دریافت رکوردهای امروز
     */
    async getEntriesByDate(jalaliDateStr) {
        const all = await this.getAllEntries();
        return all.filter(item => item.date === jalaliDateStr);
    }
};
