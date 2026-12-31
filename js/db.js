/** Server-owned attendance records. Legacy IndexedDB remains untouched. */
export const DB = {
    user: null,
    settingsCache: null,
    async request(path, body) {
        let response;
        try {
            response = await fetch('/api/' + path, {
                method: body === undefined ? 'GET' : 'POST',
                credentials: 'same-origin', cache: 'no-store',
                headers: { 'Content-Type': 'application/json', 'X-Overtime-Request': '1' },
                ...(body === undefined ? {} : { body: JSON.stringify(body) })
            });
        } catch {
            throw new Error('ارتباط با سرور قطع است؛ ثبت انجام نشد. پس از اتصال دوباره تلاش کنید یا درخواست بررسی بفرستید.');
        }
        const rawText = await response.text();
        let result = {};
        try {
            result = rawText ? JSON.parse(rawText) : {};
        } catch {
            throw new Error('سرور بک‌اند در این آدرس فعال نیست (مثلاً روی GitHub Pages). برای ورود و ذخیره واقعی، برنامه را روی سرور Python (localhost:5000) یا Cloudflare اجرا کنید.');
        }
        if (!response.ok) {
            if (response.status === 401 && path !== 'login') window.dispatchEvent(new Event('session-expired'));
            throw new Error(result.error || 'عملیات انجام نشد.');
        }
        return result;
    },
    async login(username, password) {
        this.user = await this.request('login', { username, password });
        this.settingsCache = null;
        return this.user;
    },
    async init() { this.user = await this.request('me'); return this.user; },
    async getAllSettings() {
        if (!this.settingsCache) this.settingsCache = await this.request('settings');
        return { ...this.settingsCache };
    },
    async getSetting(key, fallback = null) { return (await this.getAllSettings())[key] ?? fallback; },
    async setSetting(key, value) {
        if (['notifyTime', 'pushEnabled', 'pushSubscription'].includes(key)) return;
        throw new Error('تنظیمات فقط از حساب سرپرست قابل تغییر است.');
    },
    async updateSettings(values) { this.settingsCache = await this.request('settings', values); },
    async getAllEntries() { return this.request('entries'); },
    async getAdminEntries() { return this.request('admin/entries'); },
    async getEntriesByMonth(month) { return (await (this.user.role === 'admin' ? this.getAdminEntries() : this.getAllEntries())).filter(e => e.date.startsWith(month)); },
    async getEntriesByDate(date) { return (await this.getAllEntries()).filter(e => e.date === date); },
    async getActiveEntry() { return (await this.getAllEntries()).find(e => e.status === 'active') || null; },
    async getPendingOvertimeEntries() { return (await this.getAllEntries()).filter(e => e.status === 'completed' && e.approvalStatus === 'pending'); },
    async addCheckIn(date, timestamp, meta = {}) { return this.request('check-in', { date, timestamp, overtimeSession: true, workType: meta.workType ?? 'office', description: meta.description }); },
    async addCheckOut(id, timestamp, hours, meta = {}) { return this.request(`entries/${id}/checkout`, { timestamp, report: meta.report, reason: meta.reason }); },
    async requestReview(id, timestamp, reason, overtimeReason) { return this.request(`entries/${id}/review-request`, { timestamp, reason, overtimeReason }); },
    async approveOvertime(id, minutes, note = '') { return this.request(`entries/${id}/approve`, { minutes, note }); },
    async rejectOvertime(id, note = '') { return this.request(`entries/${id}/reject`, { note }); },
    async setOvertimeReason(id, reason) { return this.request(`entries/${id}/reason`, { reason }); },
    async getUsers() { return this.request('users'); },
    async createUser(name, username, password, role, department) { return this.request('users', { name, username, password, role, department }); },
    async deleteUser(userId) { return this.request(`users/${userId}/delete`, {}); },
    async resetUserPassword(userId, newPassword) { return this.request('password', { userId, newPassword }); },
    async getPresence() { return this.request('admin/presence'); },
    async batchApprove(entryIds = null) { return this.request('admin/batch-approve', { entryIds }); },
    async saveEntry() { throw new Error('ثبت ساعت دستی مجاز نیست؛ برای تردد باز، درخواست بررسی بفرستید.'); },
    async deleteEntry() { throw new Error('سوابق ثبت‌شده قابل حذف نیستند.'); }
};
