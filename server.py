"""Attendance API. Device timestamps are intentional; authorization lives on the server."""
from contextlib import contextmanager
import argparse
import hashlib
import hmac
import json
import math
import os
import re
import secrets
import sqlite3
import ssl
import time
from datetime import datetime, timezone, timedelta
from http.cookies import SimpleCookie
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit, unquote

ROOT = Path(__file__).resolve().parent
DB_PATH = Path(os.environ.get('OVERTIME_DB', str(ROOT / 'private' / 'attendance.sqlite3')))
DEFAULTS = dict(normalWorkHours=8, hourlyRate=0,
                overtimeMultiplier=1.4, geoFenceEnabled=True, companyLat=31.8432448,
                companyLng=54.3574002, geoRadius=75, maxAccuracy=30,
                notifyTime='21:00', pushEnabled=False, autoCutoffTime='20:30')
IRAN = timezone(timedelta(hours=3, minutes=30))

class ApiError(Exception):
    def __init__(self, message, status=400):
        self.status, self.message = status, message


@contextmanager
def connect():
    db = sqlite3.connect(DB_PATH, timeout=15)
    db.row_factory = sqlite3.Row
    try:
        with db:
            yield db
    finally:
        db.close()


def password_hash(password, salt=None):
    salt = salt or secrets.token_hex(16)
    return salt + ':' + hashlib.pbkdf2_hmac('sha256', password.encode(), bytes.fromhex(salt), 260000).hex()


def check_password(password, stored):
    return hmac.compare_digest(password_hash(password, stored.split(':')[0]), stored)


DEPARTMENTS = ('اداری', 'برنامه‌نویسی', 'پشتیبانی', 'سپکام')

def init_db():
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    with connect() as db:
        db.executescript('''
        CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL,
          name TEXT NOT NULL, password TEXT NOT NULL, role TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS mission_points(entry_id INTEGER, captured REAL, lat REAL, lng REAL, accuracy REAL,
          PRIMARY KEY(entry_id,captured));
        CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER, expires REAL);
        CREATE TABLE IF NOT EXISTS entries(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, payload TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY, user_id INTEGER, action TEXT, detail TEXT, recorded_at REAL);
        CREATE TABLE IF NOT EXISTS login_attempts(key TEXT PRIMARY KEY, count INTEGER, started REAL);
        ''')
        db.execute('BEGIN IMMEDIATE')
        for table in ('users','entries'):
            if 'department' not in {r['name'] for r in db.execute(f'PRAGMA table_info({table})')}:
                db.execute(f"ALTER TABLE {table} ADD COLUMN department TEXT NOT NULL DEFAULT ''")
        db.execute('CREATE TABLE IF NOT EXISTS unit_settings(department TEXT,key TEXT,value TEXT,PRIMARY KEY(department,key))')
        db.execute("DELETE FROM settings WHERE key='maxDailyOvertimeHours'")
        db.execute('''UPDATE entries SET payload=json_set(payload,'$.overtimeMinutes',json_extract(payload,'$.workMinutes'))
                      WHERE json_extract(payload,'$.overtimeSession')=1 AND json_extract(payload,'$.status')='completed'
                      AND json_extract(payload,'$.approvalStatus')='pending'
                      AND json_extract(payload,'$.overtimeMinutes')<json_extract(payload,'$.workMinutes')''')
        for key, value in DEFAULTS.items():
            db.execute('INSERT OR IGNORE INTO settings VALUES (?,?)', (key, json.dumps(value)))


def public_user(row):
    return {k: row[k] for k in ('id', 'username', 'name', 'role','department')}


def audit(db, user, action, detail):
    db.execute('INSERT INTO audit(user_id,action,detail,recorded_at) VALUES (?,?,?,?)',
               (user['id'], action, json.dumps(detail, ensure_ascii=False), time.time()))


def settings(db,department):
    values = {r['key']: json.loads(r['value']) for r in db.execute('SELECT * FROM settings')}
    values.update({r['key']:json.loads(r['value']) for r in db.execute('SELECT * FROM unit_settings WHERE department=?',(department,))})
    return values


def require_admin(user):
    if user['role'] != 'admin':
        raise ApiError('این عملیات فقط برای سرپرست مجاز است.', 403)


def number(value, low, high):
    if isinstance(value, bool):
        raise ApiError('عدد نامعتبر است.')
    try:
        value = float(value)
    except (ValueError, TypeError):
        raise ApiError('عدد نامعتبر است.')
    if not math.isfinite(value) or not low <= value <= high:
        raise ApiError('عدد خارج از محدوده مجاز است.')
    return value


def stamp(value):
    try:
        d = datetime.fromisoformat(value.replace('Z', '+00:00'))
        if not d.tzinfo:
            raise ValueError()
        return d
    except (AttributeError, ValueError, TypeError):
        raise ApiError('زمان ثبت نامعتبر است.')


def location_details(data, cfg, device_time):
    if not isinstance(data, dict):
        raise ApiError('موقعیت معتبر لازم است؛ GPS و دسترسی مرورگر را فعال کنید.')
    lat, lng = number(data.get('lat'), -90, 90), number(data.get('lng'), -180, 180)
    accuracy = number(data.get('accuracy'), 0, 10000)
    captured = stamp(data.get('capturedAt'))
    if abs((stamp(device_time) - captured).total_seconds()) > 30:
        raise ApiError('موقعیت قدیمی است؛ دوباره موقعیت را دریافت کنید.')
    p1, p2 = math.radians(lat), math.radians(cfg['companyLat'])
    a = math.sin((p2-p1)/2)**2 + math.cos(p1)*math.cos(p2)*math.sin(math.radians(cfg['companyLng']-lng)/2)**2
    distance = 6371000 * 2 * math.atan2(math.sqrt(a), math.sqrt(max(0, 1-a)))
    return dict(lat=lat, lng=lng, accuracy=accuracy, distance=distance,
                inOffice=distance <= cfg['geoRadius'], capturedAt=data['capturedAt'])


def location(data, cfg, device_time):
    result = location_details(data,cfg,device_time)
    if result['accuracy'] > cfg['maxAccuracy']:
        raise ApiError('دقت موقعیت کافی نیست؛ نزدیک پنجره یا فضای باز دوباره تلاش کنید.')
    # Require the reported uncertainty circle to fit inside the permitted radius.
    if not result['inOffice']:
        raise ApiError('موقعیت شما با دقت فعلی داخل محدوده شرکت تأیید نشد.')
    result['distance'] = round(result['distance'])
    return result


def soft_location(data, cfg, device_time):
    # Invalid/stale coordinates are never represented as a verified position.
    try:
        result = location_details(data,cfg,device_time)
    except ApiError:
        return dict(status='missing', lat=None, lng=None, accuracy=None,
                    distance=None, inOffice=False, capturedAt=None)
    result.update(status='recorded', distance=round(result['distance']))
    return result


def work_text(value, minimum, label):
    if not isinstance(value,str) or len(value.strip()) < minimum or len(value.strip()) > 1000:
        raise ApiError(f'{label} باید بین {minimum} و ۱۰۰۰ کاراکتر باشد.')
    return value.strip()


def has_work_report(e):
    return any(isinstance(e.get(key),str) and len(e[key].strip()) >= 15
               for key in ('workReport','reviewReason'))


def all_entries(db, user_id=None, department=None):
    if department is not None:
        rows = db.execute('SELECT * FROM entries WHERE department=?',(department,))
    else:
        rows = db.execute('SELECT * FROM entries WHERE user_id=?',(user_id,))
    result = []
    for row in rows:
        e = json.loads(row['payload'])
        e.update(id=row['id'], userId=row['user_id'])
        e.setdefault('workType','office')
        e.setdefault('workDescription','')
        e.setdefault('workReport','')
        result.append(e)
    return sorted(result, key=lambda e: e['checkIn'], reverse=True)


def save(db, user_id, e):
    if e.get('id'):
        db.execute('UPDATE entries SET payload=? WHERE id=?', (json.dumps(e, ensure_ascii=False), e['id']))
    else:
        e['id'] = db.execute('INSERT INTO entries(user_id,payload,department) VALUES (?,?,(SELECT department FROM users WHERE id=?))',
                            (user_id, json.dumps(e, ensure_ascii=False),user_id)).lastrowid
    return e


def calculate(db, user_id, e, cfg):
    start, end = stamp(e['checkIn']), stamp(e['checkOut'])
    minutes = math.floor((end-start).total_seconds()/60)
    if minutes < 0 or minutes > 24*60:
        raise ApiError('خروج باید بعد از ورود و حداکثر ۲۴ ساعت پس از آن باشد.')
    others = [r for r in all_entries(db, user_id) if r['id'] != e.get('id')]
    for r in others:
        if r.get('checkOut') and start < stamp(r['checkOut']) and end > stamp(r['checkIn']):
            raise ApiError('این بازه با تردد قبلی هم‌پوشانی دارد.')
    same_day = [r for r in others if stamp(r['checkIn']).astimezone(IRAN).date() == start.astimezone(IRAN).date()
                and r['status'] == 'completed' and r.get('approvalStatus') != 'rejected']
    normal = cfg['normalWorkHours']*60
    regular_before = sum(r['workMinutes'] for r in same_day if not r.get('overtimeSession'))
    incremental = minutes if e.get('overtimeSession') else max(0, regular_before+minutes-normal)-max(0, regular_before-normal)
    e.update(workMinutes=minutes, overtimeMinutes=int(incremental),
             approvedMinutes=0, approvalStatus='pending', serverTimeVerified=False)


def dispatch(db, user, method, path, data):
    route = re.fullmatch(r'/api/entries/(\d+)/track', path)
    if route:
        eid = int(route[1])
        row = db.execute('SELECT * FROM entries WHERE id=? AND department=?',(eid,user['department'])).fetchone()
        if not row or (user['id'] != row['user_id'] and (method != 'GET' or user['role'] != 'admin')):
            raise ApiError('دسترسی به مسیر مجاز نیست.',403)
        entry = json.loads(row['payload'])
        if entry.get('workType') != 'mission':
            raise ApiError('ردیابی فقط برای مأموریت فعال است.')
        if method == 'GET':
            return [dict(p) for p in db.execute('SELECT captured,lat,lng,accuracy FROM mission_points WHERE entry_id=? ORDER BY captured',(eid,))]
        if entry['status'] != 'active':
            raise ApiError('مأموریت پایان یافته است.',409)
        captured = stamp(data.get('capturedAt')).timestamp()
        if captured < stamp(entry['checkIn']).timestamp()-1 or abs(time.time()-captured)>120:
            raise ApiError('زمان موقعیت معتبر نیست.')
        db.execute('INSERT OR IGNORE INTO mission_points VALUES (?,?,?,?,?)',
                   (eid,captured,number(data.get('lat'),-90,90),number(data.get('lng'),-180,180),number(data.get('accuracy'),0,100000)))
        return {'ok':True}

    cfg = settings(db,user['department'])
    if method == 'GET':
        if path == '/api/me': return public_user(user)
        if path == '/api/settings': return dict(cfg, employeeName=user['name'])
        if path == '/api/entries': return all_entries(db, user['id'])
        if path == '/api/admin/entries':
            require_admin(user)
            return all_entries(db,department=user['department'])
        if path == '/api/admin/presence':
            require_admin(user)
            users_list = [public_user(r) for r in db.execute("SELECT * FROM users WHERE role='employee' AND department=? ORDER BY name",(user['department'],))]
            active_map = {}
            for row in db.execute('SELECT * FROM entries WHERE department=?',(user['department'],)).fetchall():
                p = json.loads(row['payload'])
                if p.get('status') == 'active':
                    p['id'] = row['id']
                    active_map[row['user_id']] = p
            presence = []
            for u in users_list:
                act = active_map.get(u['id'])
                presence.append({
                    'id': u['id'],
                    'name': u['name'],
                    'username': u['username'],
                    'active': act is not None, 'entryId': act['id'] if act else None,
                    'status': act.get('workType','office') if act else 'offline',
                    'workType': act.get('workType', 'office') if act else None,
                    'checkIn': act.get('checkIn') if act else None,
                    'workDescription': act.get('workDescription', '') if act else None
                })
            return presence
        if path == '/api/users':
            require_admin(user)
            return [public_user(r) for r in db.execute('SELECT * FROM users WHERE department=? ORDER BY id',(user['department'],))]
        raise ApiError('مسیر پیدا نشد.', 404)
    if path == '/api/settings':
        require_admin(user)
        allowed = {'companyLat':(-90,90), 'companyLng':(-180,180), 'geoRadius':(10,300),
                   'maxAccuracy':(1,500), 'normalWorkHours':(1,16),
                   'hourlyRate':(0,1e10), 'overtimeMultiplier':(1,5)}
        for k,v in data.items():
            if k not in allowed: raise ApiError('این تنظیم قابل تغییر نیست.')
            number(v, *allowed[k])
        for k,v in data.items(): db.execute('INSERT OR REPLACE INTO unit_settings VALUES (?,?,?)',(user['department'],k,json.dumps(float(v))))
        audit(db,user,'settings',data)
        return dict(settings(db,user['department']), employeeName=user['name'])
    if path == '/api/users':
        require_admin(user)
        name, username, password = str(data.get('name','')).strip(), str(data.get('username','')).strip(), str(data.get('password',''))
        if not name or len(name)>100 or not re.fullmatch(r'[a-zA-Z0-9_.-]{3,40}', username) or not 4 <= len(password) <= 128:
            raise ApiError('نام، نام کاربری لاتین (حداقل ۳ کاراکتر) و رمز حداقل ۴ کاراکتری لازم است.')
        department = data.get('department')
        role = data.get('role')
        if department not in DEPARTMENTS or role not in ('admin','employee'):
            raise ApiError('نقش و واحد سازمانی معتبر انتخاب کنید.')
        if user['department'] and department != user['department']:
            raise ApiError('ساخت حساب فقط در واحد خودتان مجاز است.',403)
        try:
            uid = db.execute('INSERT INTO users(id,username,name,password,role,department) VALUES ((SELECT COALESCE(MAX(uid),0)+1 FROM (SELECT id AS uid FROM users UNION ALL SELECT user_id FROM entries)),?,?,?,?,?)',
                (username,name,password_hash(password),role,department)).lastrowid
        except sqlite3.IntegrityError: raise ApiError('این نام کاربری قابل استفاده نیست.',409)
        audit(db,user,'create_user',{'id':uid,'role':role,'department':department})
        return public_user(db.execute('SELECT * FROM users WHERE id=?',(uid,)).fetchone())
    assign = re.fullmatch(r'/api/users/(\d+)/assign',path)
    if assign:
        require_admin(user)
        if user['department']: raise ApiError('تخصیص حساب قبلی مجاز نیست.',403)
        uid = int(assign[1])
        department = data.get('department')
        if department not in DEPARTMENTS: raise ApiError('واحد سازمانی نامعتبر است.')
        changed = db.execute("UPDATE users SET department=? WHERE id=? AND department='' AND role='employee'",(department,uid))
        if not changed.rowcount: raise ApiError('این حساب قابل تخصیص نیست.',409)
        db.execute('UPDATE entries SET department=? WHERE user_id=?',(department,uid))
        db.execute('DELETE FROM sessions WHERE user_id=?',(uid,))
        audit(db,user,'assign_department',{'id':uid,'department':department})
        return {'ok':True}
    if path == '/api/password':
        uid = int(data.get('userId',user['id']))
        if uid != user['id']: require_admin(user)
        elif not check_password(str(data.get('currentPassword','')),user['password']):
            raise ApiError('رمز فعلی اشتباه است.',403)
        password = str(data.get('newPassword',''))
        if not 4 <= len(password) <= 128: raise ApiError('رمز باید بین ۴ و ۱۲۸ کاراکتر باشد.')
        if not db.execute('SELECT id FROM users WHERE id=? AND department=?',(uid,user['department'])).fetchone(): raise ApiError('حساب یافت نشد.',404)
        db.execute('UPDATE users SET password=? WHERE id=?',(password_hash(password),uid))
        db.execute('DELETE FROM sessions WHERE user_id=?',(uid,))
        audit(db,user,'password_changed',{'id':uid})
        return {'ok':True}
    if path == '/api/admin/batch-approve':
        require_admin(user)
        entry_ids = data.get('entryIds')
        if not isinstance(entry_ids,list) or not entry_ids or any(type(i) is not int or i <= 0 for i in entry_ids):
            raise ApiError('حداقل یک درخواست را انتخاب کنید.')
        ids = set(entry_ids)
        for eid in ids:
            row = db.execute('SELECT * FROM entries WHERE id=? AND department=?',(eid,user['department'])).fetchone()
            if not row:
                raise ApiError('یکی از درخواست‌ها دیگر موجود نیست.',409)
            e = json.loads(row['payload'])
            if e.get('status') != 'completed' or e.get('approvalStatus') != 'pending':
                raise ApiError('وضعیت درخواست تغییر کرده است. فهرست را دوباره بررسی کنید.',409)
            if (e.get('overtimeMinutes') or e.get('overtimeSession')) and not str(e.get('reason') or '').strip():
                raise ApiError('برای تأیید، دلیل اضافه‌کاری کارمند لازم است.')
            e.update(id=eid,approvalStatus='approved',approvedMinutes=e['overtimeMinutes'],
                     supervisorNote='تأیید گروهی',reviewedBy=user['name'],reviewedAt=datetime.now(timezone.utc).isoformat())
            save(db,row['user_id'],e)
            audit(db,user,'approve',{'id':eid,'status':'approved'})
        return {'ok':True,'approvedCount':len(ids),'count':len(ids)}
    match_del = re.fullmatch(r'/api/users/(\d+)/delete', path)
    if match_del:
        require_admin(user)
        target_uid = int(match_del[1])
        if target_uid == user['id']:
            raise ApiError('نمی‌توانید حساب کاربری خودتان را حذف کنید.', 400)
        if not db.execute("SELECT id FROM users WHERE id=? AND department=? AND role='employee'",(target_uid,user['department'])).fetchone(): raise ApiError('حساب قابل حذف نیست.',403)
        db.execute('DELETE FROM users WHERE id=?', (target_uid,))
        db.execute('DELETE FROM sessions WHERE user_id=?', (target_uid,))
        audit(db, user, 'delete_employee', {'id': target_uid})
        return {'ok': True}
    if path == '/api/check-in':
        if user['role'] != 'employee': raise ApiError('ثبت تردد فقط با حساب کارمند انجام می‌شود.',403)
        if any(e['status']=='active' for e in all_entries(db,user['id'])): raise ApiError('ابتدا تردد باز قبلی را تعیین تکلیف کنید.',409)
        at = data.get('timestamp'); stamp(at)
        if not re.fullmatch(r'\d{4}-\d{2}-\d{2}',str(data.get('date',''))): raise ApiError('تاریخ نامعتبر است.')
        work_type = data.get('workType','office')
        if work_type not in ('office','remote','mission'):
            raise ApiError('نوع محل کار نامعتبر است.')
        description = ''
        if work_type == 'mission':
            description = work_text(data.get('description'),2,'شرح کار')
            destination = re.search(r'(?:^|\n)\s*مقصد\s*[:：]\s*([^\r\n]+)',description)
            if not destination or len(destination[1].strip()) < 2:
                raise ApiError('برای مأموریت، مقصد را در سطر «مقصد: ...» بنویسید.')
        elif work_type == 'remote':
            description = str(data.get('description','')).strip()[:1000]
        e = dict(date=data['date'],checkIn=at,checkOut=None,employeeName=user['name'],
                 status='active',reason='',workMinutes=0,overtimeMinutes=0,approvedMinutes=0,
                 approvalStatus='pending',serverTimeVerified=False,
                 overtimeSession=data.get('overtimeSession') is True,workType=work_type,workDescription=description,workReport='')
        save(db,user['id'],e); audit(db,user,'check_in',{'id':e['id'],'workType':work_type})
        return e
    match = re.fullmatch(r'/api/entries/(\d+)/(checkout|review-request|reason|return|resubmit|approve|reject)',path)
    if not match: raise ApiError('مسیر پیدا نشد.',404)
    eid, action = int(match[1]), match[2]
    row = db.execute('SELECT * FROM entries WHERE id=? AND department=?',(eid,user['department'])).fetchone()
    if not row: raise ApiError('رکورد پیدا نشد.',404)
    e = json.loads(row['payload']); e['id']=eid
    owner = row['user_id'] == user['id']
    if action in ('approve','reject','return'): require_admin(user)
    elif not owner: raise ApiError('این رکورد متعلق به شما نیست.',403)
    work_type = e.get('workType','office')
    if 'workType' in data and data['workType'] != work_type:
        raise ApiError('نوع محل کار پس از شروع قابل تغییر نیست.')
    if action in ('checkout','review-request'):
        if e['status'] != 'active': raise ApiError('این تردد قبلاً بسته شده است.',409)
        at = data.get('timestamp'); stamp(at)
        if action == 'checkout':
            if stamp(at).astimezone(IRAN).date() != stamp(e['checkIn']).astimezone(IRAN).date():
                raise ApiError('خروج روز قبل باید برای بررسی سرپرست ارسال شود.')
            if work_type != 'office':
                e['workReport'] = str(data.get('report','')).strip()[:1000]
            if data.get('reason'):
                e['reason'] = str(data['reason']).strip()[:1000]
        else:
            if not str(data.get('reason','')).strip(): raise ApiError('علت درخواست بررسی را بنویسید.')
            e['reviewReason'] = (work_text(data.get('reason'),15,'علت درخواست بررسی')
                                 if work_type != 'office' else str(data['reason'])[:1000])
            e['needsReview']=True
        e['checkOut']=at
        calculate(db,row['user_id'],e,cfg)
        if e.get('overtimeSession') or e['overtimeMinutes'] > 0:
            e['reason'] = work_text(data.get('reason') if action == 'checkout' else data.get('overtimeReason'),3,'شرح اضافه‌کاری')
        e['status']='completed'
    elif action in ('return','resubmit'):
        returning = action == 'return'
        expected = 'pending' if returning else 'returned'
        if e['status'] != 'completed' or e['approvalStatus'] != expected:
            raise ApiError('وضعیت درخواست تغییر کرده است.',409)
        note = work_text(data.get('note' if returning else 'reason'),3,'علت برگشت' if returning else 'شرح اصلاح‌شده')
        if not returning and note == e.get('reason'):
            raise ApiError('شرح را پیش از ارسال دوباره اصلاح کنید.')
        e.setdefault('revisions',[]).append(dict(action=action,by=user['name'],at=datetime.now(timezone.utc).isoformat(),
                                                  reason=e.get('reason','') if returning else note,note=note if returning else ''))
        if returning:
            e.update(approvalStatus='returned',supervisorNote=note,approvedMinutes=0)
        else:
            e.update(approvalStatus='pending',reason=note,supervisorNote='')
    elif action == 'reason':
        if e['approvalStatus'] != 'pending': raise ApiError('رکورد بررسی‌شده قابل ویرایش نیست.',409)
        r_text = work_text(data.get('reason'),3,'شرح اضافه‌کاری')
        if not r_text:
            raise ApiError('ثبت شرح و علت اضافه‌کاری الزامی است.')
        e['reason']=r_text[:1000]
    else:
        if e['status'] != 'completed': raise ApiError('ابتدا خروج یا درخواست بررسی ثبت شود.')
        if action == 'approve' and e['overtimeMinutes'] > 0 and not (e.get('reason') or '').strip():
            raise ApiError('پیش از تأیید باید علت کار یا درخواست ثبت شود.')
        if e['approvalStatus'] == 'returned': raise ApiError('در انتظار ارسال دوباره کارمند است.',409)
        approved = number(data.get('minutes',e['overtimeMinutes']),0,e['overtimeMinutes']) if action=='approve' else 0
        if action == 'reject' or approved < e['overtimeMinutes']:
            work_text(data.get('note'),3,'دلیل تصمیم سرپرست')
        e.update(approvalStatus='approved' if action=='approve' else 'rejected',approvedMinutes=int(approved),
                 supervisorNote=str(data.get('note',''))[:1000],reviewedBy=user['name'],reviewedAt=datetime.now(timezone.utc).isoformat())
    save(db,row['user_id'],e)
    audit(db,user,action,{'id':eid,'status':e['approvalStatus'],'workType':work_type})
    return e


class Handler(SimpleHTTPRequestHandler):
    def __init__(self,*args,**kwargs): super().__init__(*args,directory=str(ROOT),**kwargs)
    def end_headers(self):
        self.send_header('Cache-Control','no-store')
        self.send_header('X-Content-Type-Options','nosniff')
        self.send_header('Referrer-Policy','same-origin')
        self.send_header('X-Frame-Options','DENY')
        super().end_headers()
    def json_response(self,value,status=200,cookie=None):
        payload=json.dumps(value,ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header('Content-Type','application/json; charset=utf-8')
        self.send_header('Content-Length',str(len(payload)))
        if cookie: self.send_header('Set-Cookie',cookie)
        self.end_headers(); self.wfile.write(payload)
    def session_token(self):
        try:
            c=SimpleCookie(self.headers.get('Cookie',''))
            return c['ot_session'].value if 'ot_session' in c else ''
        except Exception: return ''
    def api(self):
        cookie=None
        try:
            path=urlsplit(self.path).path
            data={}
            if self.command=='POST':
                if self.headers.get('X-Overtime-Request')!='1': raise ApiError('درخواست نامعتبر است.',403)
                origin=self.headers.get('Origin')
                if origin and urlsplit(origin).netloc != self.headers.get('Host'): raise ApiError('مبدأ نامعتبر است.',403)
                length=int(self.headers.get('Content-Length','0'))
                if not 0 < length <= 16384: raise ApiError('اندازه درخواست نامعتبر است.')
                data=json.loads(self.rfile.read(length))
                if not isinstance(data,dict): raise ApiError('درخواست نامعتبر است.')
            with connect() as db:
                db.execute('BEGIN IMMEDIATE')
                if path=='/api/login' and self.command=='POST':
                    username=str(data.get('username','')).strip()
                    key=self.client_address[0]
                    attempt=db.execute('SELECT * FROM login_attempts WHERE key=?',(key,)).fetchone()
                    if attempt and attempt['count']>=10 and time.time()-attempt['started']<300:
                        raise ApiError('تلاش زیاد؛ پنج دقیقه دیگر امتحان کنید.',429)
                    row=db.execute('SELECT * FROM users WHERE username=?',(username,)).fetchone()
                    if not row or not check_password(str(data.get('password','')),row['password']):
                        count=attempt['count']+1 if attempt and time.time()-attempt['started']<300 else 1
                        started=attempt['started'] if count>1 else time.time()
                        db.execute('INSERT OR REPLACE INTO login_attempts VALUES (?,?,?)',(key,count,started)); db.commit()
                        raise ApiError('نام کاربری یا رمز اشتباه است.',401)
                    db.execute('DELETE FROM login_attempts WHERE key=?',(key,))
                    token=secrets.token_urlsafe(32)
                    db.execute('INSERT INTO sessions VALUES (?,?,?)',(hashlib.sha256(token.encode()).hexdigest(),row['id'],time.time()+28800))
                    cookie='ot_session='+token+'; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800'
                    if isinstance(self.connection,ssl.SSLSocket) or self.headers.get('X-Forwarded-Proto')=='https': cookie+='; Secure'
                    value=public_user(row)
                else:
                    token=hashlib.sha256(self.session_token().encode()).hexdigest()
                    user=db.execute('SELECT u.* FROM users u JOIN sessions s ON s.user_id=u.id WHERE s.token=? AND s.expires>?',(token,time.time())).fetchone()
                    if not user: raise ApiError('ابتدا وارد حساب شوید.',401)
                    if path=='/api/logout' and self.command=='POST':
                        db.execute('DELETE FROM sessions WHERE token=?',(token,))
                        value={'ok':True}; cookie='ot_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'
                    else: value=dispatch(db,user,self.command,path,data)
            self.json_response(value,cookie=cookie)
        except ApiError as e: self.json_response({'error':e.message},e.status)
        except (ValueError,TypeError,KeyError,OverflowError): self.json_response({'error':'اطلاعات درخواست نامعتبر است.'},400)
        except Exception as e:
            print('API error:',type(e).__name__,flush=True)
            self.json_response({'error':'خطای سرور؛ عملیات ثبت نشد.'},500)
    def static_allowed(self):
        path=unquote(urlsplit(self.path).path)
        target=(ROOT / path.lstrip('/')).resolve()
        if path=='/': return True
        if not target.is_relative_to(ROOT) or not target.is_file(): return False
        if path in ('/index.html','/manifest.json','/sw.js'): return True
        return path.startswith(('/js/','/css/','/icons/')) and target.suffix in ('.js','.css','.png','.svg','.woff','.woff2','.ttf')
    def do_GET(self):
        if urlsplit(self.path).path.startswith('/api/'): return self.api()
        if not self.static_allowed(): return self.send_error(404)
        return super().do_GET()
    def do_HEAD(self):
        if not self.static_allowed(): return self.send_error(404)
        return super().do_HEAD()
    def do_POST(self): return self.api()


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--port',type=int,default=5000)
    parser.add_argument('--host',default='0.0.0.0')
    parser.add_argument('--cert'); parser.add_argument('--key')
    args=parser.parse_args(); init_db()
    server=ThreadingHTTPServer((args.host,args.port),Handler)
    if args.cert and args.key:
        context=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); context.load_cert_chain(args.cert,args.key)
        server.socket=context.wrap_socket(server.socket,server_side=True)
    print(f'Attendance server: {"https" if args.cert else "http"}://localhost:{args.port}',flush=True)
    print('Device time is used for attendance.',flush=True)
    try: server.serve_forever()
    except KeyboardInterrupt: server.server_close()
