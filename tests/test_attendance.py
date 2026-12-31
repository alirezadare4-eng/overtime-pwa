import http.cookiejar
import json
import tempfile
import threading
import unittest
import urllib.request
import urllib.error
from pathlib import Path
import server

class AttendanceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp=tempfile.TemporaryDirectory()
        server.DB_PATH=Path(cls.tmp.name)/'test.sqlite3'
        server.init_db()
        cls.http=server.ThreadingHTTPServer(('127.0.0.1',0),server.Handler)
        cls.base='http://127.0.0.1:'+str(cls.http.server_port)
        cls.thread=threading.Thread(target=cls.http.serve_forever,daemon=True); cls.thread.start()
    @classmethod
    def tearDownClass(cls):
        cls.http.shutdown(); cls.http.server_close(); cls.tmp.cleanup()
    def setUp(self):
        with server.connect() as db:
            for table in ('users','entries','sessions','audit','login_attempts'):
                db.execute('DELETE FROM '+table)
            for name,role in [('worker','employee'),('other','employee'),('boss','admin')]:
                db.execute('INSERT INTO users(username,name,password,role,department) VALUES (?,?,?,?,?)',(name,name,server.password_hash('test-secret'),role,'اداری'))
        self.worker=self.client(); self.boss=self.client(); self.other=self.client()
        for client,name in [(self.worker,'worker'),(self.boss,'boss'),(self.other,'other')]:
            self.call(client,'login',{'username':name,'password':'test-secret'})
    def client(self): return urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
    def call(self,client,path,body=None,headers=None):
        h={'Content-Type':'application/json','X-Overtime-Request':'1'}
        if headers: h.update(headers)
        request=urllib.request.Request(self.base+'/api/'+path,data=None if body is None else json.dumps(body).encode(),headers=h)
        try:
            with client.open(request) as response: return response.status,json.load(response)
        except urllib.error.HTTPError as error: return error.code,json.load(error)
    def loc(self,t='2026-11-03T04:30:00Z',**kw):
        return dict(lat=31.8432448,lng=54.3574002,accuracy=5,capturedAt=t,**kw)
    def punch(self,t='2026-11-03T04:30:00Z',loc=None):
        return self.call(self.worker,'check-in',{'date':'1405-08-12','timestamp':t})
    def completed(self):
        code,e=self.punch(); self.assertEqual(code,200)
        t='2026-11-03T14:30:00Z'
        self.assertEqual(self.call(self.worker,f"entries/{e['id']}/checkout",{'timestamp':t})[0],400)
        code,e=self.call(self.worker,f"entries/{e['id']}/checkout",{'timestamp':t,'reason':'inventory'})
        self.assertEqual(code,200); return e
    def test_login_required_and_bad_password(self):
        self.assertEqual(self.call(self.client(),'entries')[0],401)
        self.assertEqual(self.call(self.client(),'login',{'username':'worker','password':'wrong'})[0],401)
    def test_employee_cannot_admin_or_change_settings(self):
        self.assertEqual(self.call(self.worker,'admin/entries')[0],403)
        self.assertEqual(self.call(self.worker,'settings',{'geoRadius':300})[0],403)
        self.assertEqual(self.call(self.worker,'users',{'name':'x'})[0],403)
    def test_legacy_coordinates_ignored(self):
        code,e=self.call(self.worker,'check-in',{'date':'1405-08-12','timestamp':'2026-11-03T04:30:00Z','location':self.loc()})
        self.assertEqual(code,200)
        self.assertNotIn('checkInLocation',e)
    def test_duplicate_checkin_rejected(self):
        self.assertEqual(self.punch()[0],200); self.assertEqual(self.punch()[0],409)
    def test_checkout_ignores_location_and_enforces_owner(self):
        _,e=self.punch(); path=f"entries/{e['id']}/checkout"
        body={'timestamp':'2026-11-03T14:30:00Z','reason':'inventory','location':dict(self.loc('2026-11-03T14:30:00Z'),lat=32)}
        self.assertEqual(self.call(self.other,path,body)[0],403)
        code,entry=self.call(self.worker,path,body)
        self.assertEqual(code,200)
        self.assertNotIn('checkOutLocation',entry)
        self.assertEqual(self.call(self.other,'entries')[1],[])
    def test_pending_then_admin_approval(self):
        e=self.completed(); self.assertEqual(e['overtimeMinutes'],120)
        self.assertEqual(e['approvedMinutes'],0); self.assertFalse(e['serverTimeVerified'])
        path=f"entries/{e['id']}"
        self.assertEqual(self.call(self.worker,path+'/approve',{'minutes':120})[0],403)
        self.assertEqual(e['reason'],'inventory')
        self.call(self.worker,path+'/reason',{'reason':'inventory'})
        self.assertEqual(self.call(self.boss,path+'/approve',{'minutes':90})[0],400)
        status,result=self.call(self.boss,path+'/approve',{'minutes':90,'note':'partial approval'})
        self.assertEqual(status,200); self.assertEqual(result['approvedMinutes'],90)
        self.assertEqual(self.call(self.worker,path+'/reason',{'reason':'changed'})[0],409)
    def test_rejection_never_paid(self):
        e=self.completed()
        _,r=self.call(self.boss,f"entries/{e['id']}/reject",{'note':'not approved'})
        self.assertEqual(r['approvedMinutes'],0); self.assertEqual(r['approvalStatus'],'rejected')
    def test_forgotten_checkout_is_review_only(self):
        _,e=self.punch()
        _,result=self.call(self.worker,f"entries/{e['id']}/review-request",{'timestamp':'2026-11-03T14:30:00Z','reason':'offline','overtimeReason':'inventory'})
        self.assertTrue(result['needsReview']); self.assertEqual(result['approvedMinutes'],0)
        self.assertEqual(result['approvalStatus'],'pending'); self.assertNotIn('checkOutLocation',result)
    def test_next_day_requires_review(self):
        _,e=self.punch(); t='2026-11-04T00:30:00Z'
        self.assertEqual(self.call(self.worker,f"entries/{e['id']}/checkout",{'timestamp':t})[0],400)
    def test_admin_create_employee_and_reset_password(self):
        status,u=self.call(self.boss,'users',{'username':'new-person','name':'New person','password':'12345','role':'employee','department':'اداری'})
        self.assertEqual(status,200); self.assertEqual(u['role'],'employee')
        c=self.client(); self.assertEqual(self.call(c,'login',{'username':'new-person','password':'12345'})[0],200)
        self.assertEqual(self.call(self.boss,'password',{'userId':u['id'],'newPassword':'67890'})[0],200)
        self.assertEqual(self.call(c,'entries')[0],401)
        self.assertEqual(self.call(c,'login',{'username':'new-person','password':'12345'})[0],401)
        self.assertEqual(self.call(c,'login',{'username':'new-person','password':'67890'})[0],200)
    def test_employee_password_requires_current_and_revokes_session(self):
        self.assertEqual(self.call(self.worker,'password',{'currentPassword':'wrong','newPassword':'new-pass'})[0],403)
        self.assertEqual(self.call(self.worker,'password',{'currentPassword':'test-secret','newPassword':'new-pass'})[0],200)
        self.assertEqual(self.call(self.worker,'entries')[0],401)
    def test_multiple_shifts_daily_overtime(self):
        _,e=self.punch(); t='2026-11-03T08:30:00Z'
        self.call(self.worker,f"entries/{e['id']}/checkout",{'timestamp':t})
        t='2026-11-03T09:30:00Z'; _,e=self.punch(t)
        t='2026-11-03T14:30:00Z'
        _,e=self.call(self.worker,f"entries/{e['id']}/checkout",{'timestamp':t,'reason':'inventory'})
        self.assertEqual(e['overtimeMinutes'],60)
    def test_mission_tracking(self):
        now=server.datetime.now(server.timezone.utc).isoformat()
        code,e=self.call(self.worker,'check-in',{'timestamp':now,'date':'1405-08-12','workType':'mission','description':'مقصد: انبار'})
        self.assertEqual(code,200)
        route=f"entries/{e['id']}/track"
        point=dict(lat=31,lng=54,accuracy=8,capturedAt=now)
        self.assertEqual(self.call(self.other,route,point)[0],403)
        self.assertEqual(self.call(self.worker,route,point)[0],200)
        self.assertEqual(self.call(self.other,route)[0],403)
        self.assertEqual(self.call(self.boss,route)[1][0]['lat'],31)
        with server.connect() as db:
            db.execute("UPDATE entries SET payload=json_set(payload,'$.status','completed') WHERE id=?",(e['id'],))
        self.assertEqual(self.call(self.worker,route,point)[0],409)
    def test_two_personal_overtime_inboxes(self):
        start={'date':'1405-08-12','timestamp':'2026-11-03T04:30:00Z','overtimeSession':True}
        _,first=self.call(self.worker,'check-in',start)
        _,second=self.call(self.other,'check-in',start)
        path=f"entries/{first['id']}/checkout"
        stop={'timestamp':'2026-11-03T05:15:00Z'}
        self.assertEqual(self.call(self.worker,path,stop)[0],400)
        self.assertEqual(self.call(self.other,path,dict(stop,reason='unrelated'))[0],403)
        for client,entry,end,reason,minutes in [
            (self.worker,first,'05:15','inventory',45),(self.other,second,'04:40','support',10)]:
            code,record=self.call(client,f"entries/{entry['id']}/checkout",{
                'timestamp':f'2026-11-03T{end}:00Z','reason':reason})
            self.assertEqual(code,200)
            self.assertEqual(record['overtimeMinutes'],minutes)
            inbox=self.call(client,'entries')[1]
            self.assertEqual([(r['id'],r['reason']) for r in inbox],[(entry['id'],reason)])
        records=self.call(self.boss,'admin/entries')[1]
        self.assertEqual({(r['id'],r['reason']) for r in records},
                         {(first['id'],'inventory'),(second['id'],'support')})
    def test_batch_approves_only_selected_and_rolls_back_conflicts(self):
        first=self.completed()
        start={'timestamp':'2026-11-03T04:30:00Z','date':'1405-08-12','overtimeSession':True}
        _,second=self.call(self.other,'check-in',start)
        self.call(self.other,f"entries/{second['id']}/checkout",{'timestamp':'2026-11-03T05:00:00Z','reason':'support'})
        route='admin/batch-approve'
        for body in [{},{'entryIds':[]},{'entryIds':[True]}]:
            self.assertEqual(self.call(self.boss,route,body)[0],400)
        self.assertEqual(self.call(self.worker,route,{'entryIds':[first['id']]})[0],403)
        self.assertEqual(self.call(self.boss,route,{'entryIds':[first['id'],999999]})[0],409)
        self.assertEqual(self.call(self.worker,'entries')[1][0]['approvalStatus'],'pending')
        self.assertEqual(self.call(self.boss,route,{'entryIds':[first['id']]})[1]['approvedCount'],1)
        self.assertEqual(self.call(self.other,'entries')[1][0]['approvalStatus'],'pending')
    def test_uncapped_and_correction_round_trip(self):
        _,e=self.call(self.worker,'check-in',{'timestamp':'2026-11-03T04:30:00Z','date':'1405-08-12','overtimeSession':True})
        path=f"entries/{e['id']}"
        _,e=self.call(self.worker,path+'/checkout',{'timestamp':'2026-11-03T10:30:00Z','reason':'inventory'})
        self.assertEqual(e['overtimeMinutes'],360)
        self.assertEqual(self.call(self.boss,path+'/return',{'note':''})[0],400)
        _,e=self.call(self.boss,path+'/return',{'note':'specify section'})
        self.assertEqual(e['approvalStatus'],'returned')
        self.assertEqual(self.call(self.boss,path+'/approve',{})[0],409)
        self.assertEqual(self.call(self.other,path+'/resubmit',{'reason':'inventory hall'})[0],403)
        _,e=self.call(self.worker,path+'/resubmit',{'reason':'inventory hall'})
        self.assertEqual(e['approvalStatus'],'pending')
        self.assertEqual(e['revisions'][0]['reason'],'inventory')
        self.assertEqual(e['revisions'][1]['reason'],'inventory hall')
        self.assertEqual(self.call(self.boss,path+'/reject',{})[0],400)
        self.assertEqual(self.call(self.boss,path+'/approve',{})[1]['approvedMinutes'],360)
    def test_department_isolation(self):
        with server.connect() as db:
            db.execute("UPDATE users SET department='پشتیبانی' WHERE username='other'")
        record=self.completed()
        route=f"entries/{record['id']}"
        self.assertEqual(self.call(self.client(),'public-users')[0],401)
        self.assertEqual(self.call(self.worker,'users',{'role':'admin'})[0],403)
        create=dict(username='unit-lead',name='Lead',password='strong123',role='admin',department='پشتیبانی')
        self.assertEqual(self.call(self.boss,'users',create)[0],403)
        with server.connect() as db:
            db.execute("UPDATE users SET role='admin' WHERE username='other'")
        code,new=self.call(self.other,'users',create)
        self.assertEqual(code,200)
        self.assertEqual((new['role'],new['department']),('admin','پشتیبانی'))
        self.assertEqual(self.call(self.other,'admin/entries')[1],[])
        self.assertEqual(self.call(self.other,'admin/presence')[1],[])
        self.assertEqual({u['department'] for u in self.call(self.other,'users')[1]},{'پشتیبانی'})
        self.assertEqual(self.call(self.other,route+'/track')[0],403)
        self.assertNotEqual(self.call(self.other,route+'/approve',{})[0],200)
        self.assertNotEqual(self.call(self.other,'admin/batch-approve',{'entryIds':[record['id']]})[0],200)
        target=self.call(self.worker,'me')[1]['id']
        self.assertNotEqual(self.call(self.other,'password',{'userId':target,'newPassword':'hacked'})[0],200)
        self.assertNotEqual(self.call(self.other,f'users/{target}/delete',{})[0],200)
        self.assertEqual(self.call(self.worker,'entries')[1][0]['approvalStatus'],'pending')
        self.call(self.other,'settings',{'hourlyRate':1234})
        self.assertNotEqual(self.call(self.boss,'settings')[1]['hourlyRate'],1234)
    def test_private_files_are_not_served(self):
        for path in ['/private/attendance.sqlite3','/server.py','/.git/config','/js/../server.py']:
            with self.assertRaises(urllib.error.HTTPError) as ctx: self.worker.open(self.base+path)
            self.assertEqual(ctx.exception.code,404)
    def test_cross_origin_and_unbounded_approval_rejected(self):
        self.assertEqual(self.call(self.worker,'logout',{},headers={'Origin':'https://evil.example'})[0],403)
        e=self.completed(); self.call(self.worker,f"entries/{e['id']}/reason",{'reason':'work'})
        self.assertEqual(self.call(self.boss,f"entries/{e['id']}/approve",{'minutes':10000})[0],400)

if __name__=='__main__': unittest.main()
