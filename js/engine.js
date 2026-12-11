/* ScanQC Web · 엔진
   - 내 PC 폴더(로그인 없이): 브라우저가 폴더를 직접 읽고 씀. 이미지는 어디로도 전송되지 않음
   - 팀 작업(로그인): Supabase 저장소의 작업 묶음 · 배정 · 잠금 · 기록
   - 사용 통계: 폴더·파일 이름과 처리 건수만 기록 (관리자 페이지에서 확인) */
(function () {
  'use strict';
  const CFG_DEF = { preview: 1200, auto_mode: 'balance', margin_mm: 10, skew_warn: 0.3, backup: true, prefetch: 2, on_load: 'hp', trim_px: 2, trim_unit: 'mm', label_rot: false, text_rot: false, num_check: false, auto_sec: 3, cfgv: 5 };
  const LS = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { } },
    del(k) { try { localStorage.removeItem(k); } catch (e) { } }
  };
  const natcmp = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); }));
  /* 경로 순서: 한 폴더 안에서는 파일 먼저, 그다음 하위 폴더를 이름 순으로 (탐색기에서 폴더를 하나씩 들어가며 보는 순서) */
  const pathcmp = (a, b) => {
    const A = a.split('/'), B = b.split('/');
    for (let i = 0; ; i++) {
      const fa = i === A.length - 1, fb = i === B.length - 1;
      if (fa !== fb) return fa ? -1 : 1;
      const c = natcmp(A[i], B[i]); if (c || fa) return c;
    }
  };
  const stemOf = n => n.replace(/\.[^.]+$/, '').toLowerCase();
  const bkName = n => n.replace(/\//g, '__');  /* 백업은 한 폴더에: 하위 경로의 / 를 __ 로 */
  const MIME = { '.tif': 'image/tiff', '.tiff': 'image/tiff', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.bmp': 'image/bmp' };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  function uaShort() {
    const u = navigator.userAgent;
    const b = /Edg\//.test(u) ? 'Edge' : /Whale\//.test(u) ? 'Whale' : /Chrome\//.test(u) ? 'Chrome' : /Firefox\//.test(u) ? 'Firefox' : /Safari\//.test(u) ? 'Safari' : 'Browser';
    const o = /Windows/.test(u) ? 'Windows' : /Mac OS/.test(u) ? 'macOS' : /Android/.test(u) ? 'Android' : /Linux/.test(u) ? 'Linux' : '';
    return `${b} · ${o}`;
  }

  /* ================================================================ IndexedDB (최근 폴더 · 진행 상황) */
  const IDB = {
    db: null,
    open() {
      if (this.db) return this.db;
      this.db = new Promise((res, rej) => {
        const r = indexedDB.open('scanqc', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('folders', { keyPath: 'id' });
        r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
      });
      return this.db;
    },
    async tx(mode, fn) {
      const db = await this.open();
      return new Promise((res, rej) => { const t = db.transaction('folders', mode), st = t.objectStore('folders'), q = fn(st); t.oncomplete = () => res(q && q.result); t.onerror = () => rej(t.error); });
    },
    all() { return this.tx('readonly', s => s.getAll()).then(r => r || []); },
    put(v) { return this.tx('readwrite', s => s.put(v)); },
    del(id) { return this.tx('readwrite', s => s.delete(id)); }
  };

  /* ================================================================ 클라우드 (Supabase) */
  const Cloud = {
    ok: false, sb: null, user: null, profile: null, token: null, cfg: null,
    init() {
      const c = window.SCANQC_CONFIG || {};
      if (!c.supabaseUrl || !c.supabaseKey || !window.supabase) return false;
      this.cfg = c;
      this.sb = window.supabase.createClient(c.supabaseUrl, c.supabaseKey, { auth: { persistSession: true, autoRefreshToken: true, storageKey: 'scanqc-auth' } });
      this.sb.auth.onAuthStateChange((_e, s) => { this.token = s ? s.access_token : null; this.user = s ? s.user : null; });
      this.ok = true; return true;
    },
    email(id) { id = (id || '').trim(); return id.includes('@') ? id : `${id.toLowerCase()}@scanqc.local`; },
    ko(err) {
      const m = (err && err.message) || String(err);
      if (/Invalid login/i.test(m)) return '아이디 또는 비밀번호가 맞지 않습니다';
      if (/already registered|already exists/i.test(m)) return '이미 있는 아이디입니다';
      if (/Password should be|at least 6/i.test(m)) return '비밀번호는 6자 이상이어야 합니다';
      if (/Email not confirmed/i.test(m)) return '이메일 인증이 꺼져 있어야 합니다 · 관리자에게 Supabase 설정(Confirm email 끄기)을 요청하세요';
      if (/rate limit/i.test(m)) return '잠시 후 다시 시도해 주세요';
      if (/Failed to fetch|NetworkError/i.test(m)) return '서버에 연결할 수 없습니다';
      return m;
    },
    async session() {
      if (!this.ok) return null;
      const { data } = await this.sb.auth.getSession();
      this.token = data.session ? data.session.access_token : null; this.user = data.session ? data.session.user : null;
      if (this.user) await this.loadProfile(); else this.profile = null;
      return this.user;
    },
    async loadProfile() {
      const { data } = await this.sb.from('profiles').select('*').eq('id', this.user.id).maybeSingle();
      this.profile = data || null; return this.profile;
    },
    async signIn(id, pw) {
      const { error } = await this.sb.auth.signInWithPassword({ email: this.email(id), password: pw });
      if (error) throw new Error(this.ko(error));
      await this.session(); return this.profile;
    },
    async signUp(id, name, pw) {
      const login = (id || '').trim().toLowerCase();
      if (!/^[a-z0-9._@-]{2,40}$/.test(login)) throw new Error('아이디는 영문 소문자·숫자 2자 이상으로 정해 주세요');
      const { data, error } = await this.sb.auth.signUp({ email: this.email(login), password: pw, options: { data: { login: login.split('@')[0], name: (name || '').trim() } } });
      if (error) throw new Error(this.ko(error));
      if (!data.session) throw new Error('가입은 됐지만 바로 로그인할 수 없어요 · Supabase 의 이메일 인증(Confirm email)을 꺼 주세요');
      await this.session(); return this.profile;
    },
    async signOut() { if (this.ok) await this.sb.auth.signOut(); this.user = null; this.profile = null; this.token = null; },
    get member() { return !!(this.profile && this.profile.approved); },
    get admin() { return !!(this.profile && this.profile.approved && this.profile.role === 'admin'); },
    async rpc(name, args) { const { data, error } = await this.sb.rpc(name, args); if (error) throw new Error(this.ko(error)); return data; },
    /* 창을 닫는 순간에도 전송되도록 (keepalive) */
    rpcBeacon(name, args) {
      if (!this.ok) return Promise.resolve();
      return fetch(`${this.cfg.supabaseUrl}/rest/v1/rpc/${name}`, {
        method: 'POST', keepalive: true,
        headers: { 'Content-Type': 'application/json', apikey: this.cfg.supabaseKey, Authorization: 'Bearer ' + (this.token || this.cfg.supabaseKey) },
        body: JSON.stringify(args)
      });
    },
    async all(build) { // 1000행 제한을 넘는 목록
      const out = []; for (let from = 0; ; from += 1000) {
        const { data, error } = await build().range(from, from + 999); if (error) throw new Error(this.ko(error));
        out.push(...data); if (data.length < 1000) break;
      } return out;
    },
    async projects() { const { data, error } = await this.sb.from('projects').select('id,name,note,cfg,archived,created_at').eq('archived', false).order('created_at', { ascending: false }); if (error) throw new Error(this.ko(error)); return data; }
  };

  /* ================================================================ 사용 통계 */
  const Usage = {
    sid: null, session: null, q: [], seen: new Set(), t: null,
    anon() { let a = LS.get('scanqc:anon'); if (!a) { a = uuid(); LS.set('scanqc:anon', a); } return a; },
    start(info) {
      this.flush(); this.sid = uuid(); this.seen = new Set();
      this.session = Object.assign({ id: this.sid, anon_id: this.anon(), ua: uaShort() }, info);
      this.track('open');
    },
    track(action, file, status, detail) {
      if (!this.sid || !Cloud.ok) return;
      if (action === 'view') { if (this.seen.has(file)) return; this.seen.add(file); }
      const e = { id: uuid(), action, at: new Date().toISOString() }; if (file) e.file = file; if (status) e.status = status; if (detail) e.detail = detail;
      this.q.push(e); this.keep(); clearTimeout(this.t); this.t = setTimeout(() => this.flush(), 2000);
    },
    /* 보내기 전 기록은 브라우저에 보관 → 창이 갑자기 닫혀도 다음 방문 때 마저 보냄 (기록마다 id 가 있어 두 번 세지 않음) */
    keep() { const all = LS.get('scanqc:usage_pending', []).filter(x => x.session.id !== this.sid); if (this.q.length) all.push({ session: this.session, events: this.q.slice(-500) }); LS.set('scanqc:usage_pending', all.slice(-20)); },
    flush(beacon) {
      clearTimeout(this.t);
      if (!this.q.length || !this.session || !Cloud.ok) return;
      const events = this.q.slice(0, 300), body = { p: { session: this.session, events } };
      if (beacon) { Cloud.rpcBeacon('usage_track', body).catch(() => { }); return; }
      Cloud.rpc('usage_track', body).then(() => { const ids = new Set(events.map(e => e.id)); this.q = this.q.filter(e => !ids.has(e.id)); this.keep(); }).catch(() => { });
    },
    async resend() {
      if (!Cloud.ok) return;
      const all = LS.get('scanqc:usage_pending', []); if (!all.length) return;
      LS.del('scanqc:usage_pending');
      for (const b of all) { try { await Cloud.rpc('usage_track', { p: b }); } catch (e) { } }
    }
  };

  /* ================================================================ 파일 한 장 */
  class FileRec {
    constructor(o) { Object.assign(this, { hpVer: 0, origVer: 0, hasBackup: false, qc: null, status: '' }, o); }
    has(side) { return side === 'hp' ? !!this.hpName : !!this.origName; }
    get target() { return this.hpName || this.hpTo || this.origName; }
  }

  /* ================================================================ 내 PC 폴더 */
  class LocalSource {
    constructor(origDir, hpDir, rec) { this.kind = 'local'; this.o = origDir; this.h = hpDir; this.rec = rec; this.persistT = null; this.one = !!(rec && rec.one); this.same = !!(rec && rec.same); }
    get label() { return { mode: 'local', orig_folder: this.o.name, hp_folder: this.one ? this.h.name + ' (한 폴더)' : this.h.name }; }
    get title() { return this.same ? `${this.rec.hpPath || this.h.name} (폴더 하나만 보정 · 덮어쓰기)` : this.one ? `${this.rec.origPath || this.o.name} (원본·보정본 자동 찾기)` : `${this.rec.origPath || this.o.name} → ${this.rec.hpPath || this.h.name}`; }
    /* 상위 폴더 하나로 열기: 경로 중 '원본'·'보정본' 같은 이름의 폴더로 어느 쪽인지 가림
       예) 0001/원본/a.tif ↔ 0001/보정본/a.tif · 원본/0001/a.tif ↔ 보정본/0001/a.tif */
    static sideOf(seg) {
      const o = /원본|^orig|^org$|^raw$|^src$|^source$/i.test(seg), h = /보정|수정본|검수본|완료|^hp|^result|^edit|^out|^final|^fixed/i.test(seg);
      return o === h ? null : o ? 'orig' : 'hp';
    }
    static async listOne(root) {
      const O = new Map(), H = new Map(), hpSeg = new Map(), loose = [];
      const walk = async (d, segs) => {
        for await (const [n, hd] of d.entries()) {
          if (n.startsWith('.') || n.startsWith('~')) continue;
          if (hd.kind === 'directory') { await walk(hd, [...segs, n]); continue; }
          if (!Codec.EXTS.includes(Codec.extOf(n))) continue;
          const k = segs.findLastIndex(x => LocalSource.sideOf(x));
          if (k < 0) { loose.push(segs.concat(n).join('/')); continue; }
          const side = LocalSource.sideOf(segs[k]), rel = segs.concat(n).join('/'), key = stemOf([...segs.slice(0, k), ...segs.slice(k + 1), n].join('/')), par = segs.slice(0, k).join('/');
          if (side === 'hp' && !hpSeg.has(par)) hpSeg.set(par, segs[k]);
          const m = side === 'hp' ? H : O; if (!m.has(key)) m.set(key, { name: rel, h: hd, segs, k, n });
        }
      };
      await walk(root, []);
      const anyHp = [...hpSeg.values()][0] || '보정본';
      for (const [key, o] of O) if (!H.has(key)) { const s = o.segs.slice(); s[o.k] = hpSeg.get(s.slice(0, o.k).join('/')) || anyHp; o.hpTo = s.concat(o.n).join('/'); }
      return { O, H, loose };
    }
    /* 하위 폴더까지 모두 찾음 · 이름 = 하위 경로 (예: 0001/0001-001.tif) · 다른 쪽 폴더가 안에 들어 있으면 건너뜀 */
    static async list(dir, skip) {
      const m = new Map(), walk = async (d, pre) => {
        for await (const [n, hd] of d.entries()) {
          if (n.startsWith('.') || n.startsWith('~')) continue;
          if (hd.kind === 'directory') { if (skip && hd.isSameEntry && await hd.isSameEntry(skip).catch(() => false)) continue; await walk(hd, pre + n + '/'); continue; }
          if (!Codec.EXTS.includes(Codec.extOf(n))) continue;
          const r = pre + n, s = stemOf(r); if (!m.has(s)) m.set(s, { name: r, h: hd });
        }
      };
      await walk(dir, '');
      return m;
    }
    /* 하위 경로로 파일 핸들 얻기 (없으면 폴더까지 만들기) */
    static async fileAt(root, rel, create) {
      const parts = rel.split('/'), fn = parts.pop(); let d = root;
      for (const p of parts) d = await d.getDirectoryHandle(p, { create });
      return d.getFileHandle(fn, { create });
    }
    async open() {
      if (!(await IDB.all().then(() => true, () => false))) await this.loadFromFolder();
      let H, O;
      if (this.one) {
        const r = await LocalSource.listOne(this.o); H = r.H; O = r.O; this.loose = r.loose;
        if (!H.size && !O.size) { const e = new Error(r.loose.length ? `'원본'·'보정본' 이름의 하위 폴더를 못 찾았어요 (이미지 ${r.loose.length}장은 어느 쪽인지 몰라 뺐어요) · 원본·보정본 폴더를 따로 정해 주세요` : '이 폴더와 하위 폴더에 이미지 파일이 없어요'); throw e; }
      } else if (this.same) { H = O = await LocalSource.list(this.h); }
      else[H, O] = await Promise.all([LocalSource.list(this.h, this.o), LocalSource.list(this.o, this.h)]);
      const stems = [...new Set([...H.keys(), ...O.keys()])].sort(pathcmp), st = this.rec.statuses || {};
      this.files = stems.map(s => {
        const h = H.get(s), o = O.get(s), name = (h || o).name;
        return new FileRec({ name, stem: s, hpName: h ? h.name : null, hpTo: !h && o && o.hpTo || null, origName: o ? o.name : null, hpH: h ? h.h : null, origH: o ? o.h : null, status: st[name] || '' });
      });
      this.by = new Map(this.files.map(f => [f.name, f]));
      let resume = this.files.findIndex(f => f.name === this.rec.last);
      if (resume < 0) resume = Math.max(0, this.files.findIndex(f => !f.status));
      this.rec.updated = Date.now(); this.persist();
      return resume;
    }
    file(n) { return this.by.get(n); }
    async stat(name, side) {
      if (this.same && side === 'orig') { try { const d = await this.backupDir(false); return await (await d.getFileHandle(bkName(this.file(name).hpName))).getFile(); } catch (e) { } }  /* 폴더 하나만 보정: 원본 = 처음 모습(백업), 백업 전이면 지금 파일 */
      const f = this.file(name), file = await (side === 'hp' ? f.hpH : f.origH).getFile(); return file; }
    async ver(name, side) { const file = await this.stat(name, side); return file.lastModified + '_' + file.size; }
    async read(name, side) { const file = await this.stat(name, side); return { buf: await file.arrayBuffer(), ver: file.lastModified + '_' + file.size }; }
    /* 백업 위치: 브라우저 안 저장소. 파일을 직접 열어(file://) 그게 막혀 있으면 보정본 폴더 안 .scanqc 폴더 */
    async backupDir(create) {
      try { const root = await navigator.storage.getDirectory(), b = await root.getDirectoryHandle('backup', { create: true }); return await b.getDirectoryHandle(this.rec.id, { create }); }
      catch (e) { if (e && e.name === 'NotFoundError') throw e; const d = await this.h.getDirectoryHandle('.scanqc', { create: true }); return d.getDirectoryHandle('backup', { create }); }
    }
    async hasBackup(name) {
      const f = this.file(name); if (!f || !f.hpName) return false;
      try { const d = await this.backupDir(false); await d.getFileHandle(bkName(f.hpName)); return true; } catch (e) { return false; }
    }
    async backup(name) {
      const f = this.file(name), d = await this.backupDir(true), src = await f.hpH.getFile();
      const w = await (await d.getFileHandle(bkName(f.hpName), { create: true })).createWritable(); await w.write(src); await w.close();
    }
    async writeOrig(name, bytes) {
      if (this.same) { const f = this.file(name); if (!(await this.hasBackup(name))) await this.backup(name); const d = await this.backupDir(false), w = await (await d.getFileHandle(bkName(f.hpName))).createWritable(); await w.write(bytes); await w.close(); return; }
      const f = this.file(name), w = await f.origH.createWritable(); await w.write(bytes); await w.close(); }
    async writeHP(name, bytes, status, log) {
      const f = this.file(name), target = f.target;
      if ((Engine.cfg.backup || this.same) && f.hpH && !(await this.hasBackup(name))) { try { await this.backup(name); } catch (e) { console.warn('backup', e); } }
      const hd = (f.hpH && f.hpName === target) ? f.hpH : await LocalSource.fileAt(this.h, target, true);
      const w = await hd.createWritable(); await w.write(bytes); await w.close();
      f.hpH = hd; f.hpName = target;
      this.setStatus(name, status, log && log.action, log && log.detail);
    }
    async restore(name) {
      const f = this.file(name), d = await this.backupDir(false), src = await (await d.getFileHandle(bkName(f.hpName))).getFile();
      const w = await f.hpH.createWritable(); await w.write(src); await w.close();
      this.setStatus(name, '', 'restore');
    }
    setStatus(name, status, action, detail) {
      const f = this.file(name); if (!f) return; f.status = status;
      this.rec.statuses = this.rec.statuses || {}; this.rec.statuses[name] = status;
      const logs = this.rec.logs = this.rec.logs || [];
      logs.push([new Date().toISOString(), name, action || 'status', status || '', detail ? JSON.stringify(detail) : '']);
      if (logs.length > 20000) logs.splice(0, logs.length - 20000);
      this.persist();
    }
    setLast(name) { this.rec.last = name; this.persist(); }
    persist() {
      clearTimeout(this.persistT);
      this.persistT = setTimeout(() => IDB.put(this.rec).catch(() => this.saveInFolder()), 500);
    }
    /* 브라우저 저장소를 못 쓸 때(파일 직접 열기): 진행 상황을 보정본 폴더 안 .scanqc/session.json 에 */
    async saveInFolder() {
      try {
        const d = await this.h.getDirectoryHandle('.scanqc', { create: true }), w = await (await d.getFileHandle('session.json', { create: true })).createWritable();
        const { orig, hp, ...plain } = this.rec; await w.write(JSON.stringify(plain)); await w.close();
      } catch (e) { console.warn('session save', e); }
    }
    async loadFromFolder() {
      try { const d = await this.h.getDirectoryHandle('.scanqc'), t = await (await (await d.getFileHandle('session.json')).getFile()).text(), v = JSON.parse(t);
        if (!Object.keys(this.rec.statuses || {}).length) { this.rec.statuses = v.statuses || {}; this.rec.last = v.last; this.rec.logs = v.logs || []; if (v.id) this.rec.id = v.id; } } catch (e) { }
    }
    async claim() { return { ok: true }; }
    async release() { }
    setQc() { }
    draftKey() { return 'scanqc:drafts:' + this.rec.id; }
    draft(name, edits, status, beacon, ver) { const d = LS.get(this.draftKey(), {}); if (edits) d[name] = { edits, status, ver: ver || '' }; else delete d[name]; LS.set(this.draftKey(), d); }
    drafts() { const d = LS.get(this.draftKey(), {}); return Object.keys(d).filter(n => this.by.has(n)).map(n => ({ name: n, edits: d[n].edits, status: d[n].status, ver: d[n].ver })); }
    logsCsv() {
      const q = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
      return '﻿' + [['time', 'hp_folder', 'file', 'action', 'status', 'detail'], ...(this.rec.logs || []).map(r => [r[0], this.h.name, r[1], r[2], r[3], r[4]])].map(r => r.map(q).join(',')).join('\r\n');
    }
  }

  /* ================================================================ 팀 작업 (클라우드 묶음) */
  class CloudSource {
    constructor(project) { this.kind = 'cloud'; this.p = project; this.pid = project.id; this.hb = null; this.held = new Set(); }
    get label() { return { mode: 'cloud', project_id: this.pid, orig_folder: this.p.name, hp_folder: this.p.name }; }
    get title() { return this.p.name; }
    get st() { return Cloud.sb.storage.from('scans'); }
    path(side, n) { return `${this.pid}/${side}/${n}`; }
    async open() {
      const rows = await Cloud.all(() => Cloud.sb.from('files').select('id,stem,name,orig_name,hp_name,orig_ver,hp_ver,has_backup,status,qc,assignee,draft,draft_status,draft_by,seq').eq('project_id', this.pid).order('seq'));
      this.files = rows.map(r => new FileRec({ id: r.id, name: r.name, stem: r.stem, hpName: r.hp_name, origName: r.orig_name, hpVer: r.hp_ver, origVer: r.orig_ver,
        hasBackup: r.has_backup, status: r.status || '', qc: r.qc, assignee: r.assignee, draft: r.draft_by === (Cloud.user && Cloud.user.id) ? r.draft : null, draftStatus: r.draft_status }));
      this.by = new Map(this.files.map(f => [f.name, f]));
      const me = Cloud.user && Cloud.user.id;
      let resume = this.files.findIndex(f => !f.status && (!f.assignee || f.assignee === me));
      return Math.max(0, resume);
    }
    file(n) { return this.by.get(n); }
    async ver(name, side) { const f = this.file(name); return String(side === 'hp' ? f.hpVer : f.origVer); }
    async read(name, side) {
      const f = this.file(name), n = side === 'hp' ? f.hpName : f.origName;
      const { data, error } = await this.st.download(this.path(side, n));
      if (error) throw new Error('파일을 내려받지 못했습니다 · ' + (error.message || n));
      return { buf: await data.arrayBuffer(), ver: String(side === 'hp' ? f.hpVer : f.origVer) };
    }
    async hasBackup(name) { const f = this.file(name); return !!(f && f.hasBackup); }
    async writeHP(name, bytes, status, log) {
      const f = this.file(name), target = f.target; let backed = false;
      if (Engine.cfg.backup && f.hpName && !f.hasBackup) {
        const { error } = await this.st.copy(this.path('hp', f.hpName), this.path('backup', f.hpName));
        backed = !error || /exist|duplicate/i.test(error.message || '');
      }
      const { error } = await this.st.upload(this.path('hp', target), new Blob([bytes], { type: MIME[Codec.extOf(target)] || 'application/octet-stream' }), { upsert: true, contentType: MIME[Codec.extOf(target)], cacheControl: '0' });
      if (error) throw new Error('업로드 실패 · ' + (error.message || '') + (/row-level|security/i.test(error.message || '') ? ' (다른 사람이 작업 중이거나 잠금이 풀렸어요)' : ''));
      const r = await Cloud.rpc('file_saved', { p_id: f.id, p_status: status, p_hp_name: target, p_hp_bytes: bytes.length, p_backup: backed, p_action: (log && log.action) || 'save', p_detail: (log && log.detail) || null });
      f.hpName = target; f.hpVer = r.hp_ver; f.hasBackup = r.has_backup; f.status = status; f.draft = null;
    }
    async restore(name) {
      const f = this.file(name);
      const { data, error } = await this.st.download(this.path('backup', f.hpName)); if (error) throw new Error('백업이 없습니다');
      const up = await this.st.upload(this.path('hp', f.hpName), data, { upsert: true, cacheControl: '0' }); if (up.error) throw new Error(up.error.message);
      await Cloud.rpc('set_file_status', { p_id: f.id, p_status: '', p_action: 'restore' }); f.hpVer++; f.status = '';
    }
    setStatus(name, status, action) { const f = this.file(name); f.status = status; return Cloud.rpc('set_file_status', { p_id: f.id, p_status: status, p_action: action || 'status' }); }
    setLast() { }
    async claim(name) {
      const f = this.file(name); const r = await Cloud.rpc('claim_file', { p_id: f.id });
      if (r.ok) {
        this.held.add(name);
        if (r.hp_ver !== f.hpVer || r.orig_ver !== f.origVer) { f.hpVer = r.hp_ver; f.origVer = r.orig_ver; Engine.forget(name); }
        f.status = r.status || ''; f.hasBackup = r.has_backup;
        if (r.draft) { f.draft = r.draft; f.draftStatus = r.draft_status; }
        clearInterval(this.hb); this.hb = setInterval(() => { if (this.held.has(name)) Cloud.rpc('claim_file', { p_id: f.id }).catch(() => { }); }, 30000);
      }
      return r;
    }
    async release(name) { const f = this.file(name); if (!f || !this.held.has(name)) return; this.held.delete(name); await Cloud.rpc('release_file', { p_id: f.id }).catch(() => { }); }
    setQc(name, qc) { const f = this.file(name); if (!f || (f.qc || null) === (qc || null)) return; f.qc = qc || null; Cloud.rpc('set_qc', { p_id: f.id, p_qc: qc || '' }).catch(() => { }); }
    draftKey() { return 'scanqc:cdrafts:' + this.pid; }
    draft(name, edits, status, beacon) {
      const f = this.file(name); if (!f) return;
      const d = LS.get(this.draftKey(), {}); if (edits) d[name] = { edits, status, ver: String(f.hpVer) }; else delete d[name]; LS.set(this.draftKey(), d);
      f.draft = edits || null;
      const args = { p_id: f.id, p_edits: edits || null, p_status: status || 'edited' };
      return beacon ? Cloud.rpcBeacon('save_draft', args).catch(() => { }) : Cloud.rpc('save_draft', args).catch(() => { });
    }
    drafts() {
      const out = new Map(), ls = LS.get(this.draftKey(), {});
      for (const f of this.files) if (f.draft) out.set(f.name, { name: f.name, edits: f.draft, status: f.draftStatus || 'edited' });
      for (const n of Object.keys(ls)) if (this.by.has(n)) out.set(n, { name: n, edits: ls[n].edits, status: ls[n].status, ver: ls[n].ver });
      return [...out.values()];
    }
    close() { clearInterval(this.hb); for (const n of [...this.held]) this.release(n); }
  }

  /* ================================================================ 분석 작업 스레드 */
  let worker = null, wid = 0; const wcb = new Map();
  function analyzeAsync(g, w, h, meta, cfg) {
    try {
      if (!worker) { const src = '(' + ScanQCAnalyzeModule.toString() + ')(self);self.onmessage=e=>{const{id,g,w,h,meta,cfg}=e.data;try{self.postMessage({id,res:self.Analyze.analyze(g,w,h,meta,cfg)})}catch(err){self.postMessage({id,err:String(err&&err.message||err)})}};';
        worker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));  /* 파일을 직접 열어도(file://) 동작 */ worker.onmessage = e => { const c = wcb.get(e.data.id); if (c) { wcb.delete(e.data.id); e.data.err ? c.rej(new Error(e.data.err)) : c.res(e.data.res); } }; }
      return new Promise((res, rej) => { const id = ++wid; wcb.set(id, { res, rej }); worker.postMessage({ id, g, w, h, meta, cfg }); });
    } catch (e) { return Promise.resolve(Analyze.analyze(g, w, h, meta, cfg)); }
  }

  /* ================================================================ 캔버스 도우미 */
  function mk(w, h) { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; }
  /* 고품질 축소: 절반씩 줄인 뒤 마지막에 맞춤 */
  function shrinkTo(src, W, H) {
    let cur = src, cw = src.width, ch = src.height;
    while (cw / 2 >= W && ch / 2 >= H) {
      const nx = mk(cw / 2, ch / 2), x = nx.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(cur, 0, 0, nx.width, nx.height);
      cur = nx; cw = nx.width; ch = nx.height;
    }
    const out = mk(W, H), o = out.getContext('2d', { willReadFrequently: true }); o.imageSmoothingQuality = 'high'; o.drawImage(cur, 0, 0, out.width, out.height);
    return out;
  }
  function fit(src, max) { const s = Math.min(1, max / Math.max(src.width, src.height)); return s >= 1 ? src : shrinkTo(src, Math.max(1, Math.round(src.width * s)), Math.max(1, Math.round(src.height * s))); }
  function grayOf(cv, max) {
    const s = Math.min(1, (max || 1000) / Math.max(cv.width, cv.height)), g = s < 1 ? shrinkTo(cv, Math.max(1, Math.round(cv.width * s)), Math.max(1, Math.round(cv.height * s))) : cv;
    const d = g.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, g.width, g.height).data, out = new Uint8Array(g.width * g.height);
    for (let i = 0, j = 0; i < out.length; i++, j += 4) out[i] = (d[j] * 19595 + d[j + 1] * 38470 + d[j + 2] * 7471 + 0x8000) >> 16;
    return { g: out, w: g.width, h: g.height };
  }
  function resizeCanvas(cv, z) {
    if (!z || z.mode === 'none') return cv;
    const W = cv.width, H = cv.height; let s = 1;
    if (z.mode === 'percent') s = (+z.value || 100) / 100; else if (z.mode === 'long') s = (+z.value || Math.max(W, H)) / Math.max(W, H);
    if (!(s > 0) || Math.abs(s - 1) < 1e-4) return cv;
    const w = Math.max(1, Math.round(W * s)), h = Math.max(1, Math.round(H * s));
    if (s < 1) return shrinkTo(cv, w, h);
    const o = mk(w, h), x = o.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(cv, 0, 0, w, h); return o;
  }
  /* 가장자리 줄 통계 (원본 해상도): 바깥쪽부터 40줄의 평균 밝기와 아주 어둡거나 하얀 점의 비율 */
  /* 가장자리 띠 (원본 해상도): 바깥쪽부터 최대 260줄의 밝기를 그대로 보관 → 설정(px/mm)이 바뀌어도 다시 디코딩 안 함 */
  function edgeStats(cv) {
    const W = cv.width, H = cv.height, D = Math.max(1, Math.min(260, Math.floor(Math.min(W, H) / 4))), x = cv.getContext('2d', { willReadFrequently: true });
    const strip = (d, w, h, horiz, rev) => {
      const n = horiz ? h : w, len = horiz ? w : h, a = new Uint8Array(n * len);
      for (let k = 0; k < n; k++) { const q = rev ? n - 1 - k : k;
        for (let t = 0; t < len; t++) { const i = (horiz ? q * w + t : t * w + q) * 4; a[k * len + t] = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000 + .5 } }
      return { D: n, len, a };
    };
    return { t: strip(x.getImageData(0, 0, W, D).data, W, D, true, false), b: strip(x.getImageData(0, H - D, W, D).data, W, D, true, true),
      l: strip(x.getImageData(0, 0, D, H).data, D, H, false, false), r: strip(x.getImageData(W - D, 0, D, H).data, D, H, false, true) };
  }
  /* 테두리(검은 띠·그림자·선·흰 빈 줄)만 골라 최대 maxPx 까지: 안쪽 종이 밝기와 다른 줄 중 가장 바깥에서 먼 것까지 자름 */
  function trimFrom(st, maxPx) {
    const o = { l: 0, t: 0, r: 0, b: 0 }; if (!st || !(maxPx > 0)) return o;
    for (const k of ['l', 't', 'r', 'b']) {
      const s = st[k]; if (!s || !s.a) continue; const { D, len, a } = s, mx = Math.min(Math.round(maxPx), D - 8); if (mx <= 0) continue;
      const mean = i => { let v = 0; for (let t = i * len, e = t + len; t < e; t++) v += a[t]; return v / len };
      const inner = []; for (let i = mx; i < Math.min(D, mx + 30); i++) inner.push(mean(i)); inner.sort((p, q) => p - q);
      const ref = inner[inner.length >> 1];
      for (let i = 0; i < mx; i++) { let dev = 0; for (let t = i * len, e = t + len; t < e; t++) if (Math.abs(a[t] - ref) > 50) dev++;
        if (Math.abs(mean(i) - ref) > 40 || dev / len > 0.25) o[k] = i + 1 }
    }
    return o;
  }
  /* 라벨 번호(4자리 숫자 도장, 바로 놓이면 오른쪽 아래)가 어느 모서리에 어느 방향으로 있는지 → 정면으로 돌릴 각도(시계 방향). server.py label_rot 와 같음 */
  function labelRot(G) {
    if (!G || !G.g) return null;
    const { g, w: W, h: H } = G, M = Math.max(W, H);
    const smp = []; for (let i = 0; i < g.length; i += Math.max(1, (g.length / 20000) | 0)) smp.push(g[i]); smp.sort((a, b) => a - b);
    const paper = smp[Math.min(smp.length - 1, Math.floor(smp.length * 0.9))], thr = paper - 60, e = Math.max(2, Math.round(0.012 * M));
    const comps = (b, RW, RH) => {
      const seen = new Uint8Array(RW * RH), out = [], st = [];
      for (let i = 0; i < b.length; i++) { if (!b[i] || seen[i]) continue; seen[i] = 1; st.push(i); let x0 = RW, y0 = RH, x1 = 0, y1 = 0, n = 0;
        while (st.length) { const q = st.pop(), y = (q / RW) | 0, x = q - y * RW; n++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { if (!dx && !dy) continue; const nx = x + dx, ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= RW || ny >= RH) continue; const k = ny * RW + nx; if (b[k] && !seen[k]) { seen[k] = 1; st.push(k) } } }
        out.push([x0, y0, x1 + 1, y1 + 1, n]) }
      return out;
    };
    const merge = (cs, lim) => {
      const small = cs.filter(c => c[3] - c[1] < lim && c[2] - c[0] < lim).map(c => c.slice()), big = cs.filter(c => !(c[3] - c[1] < lim && c[2] - c[0] < lim));
      small.sort((a, b) => a[0] - b[0]); let done = false;
      while (!done) { done = true;
        outer: for (let i = 0; i < small.length; i++) { const a = small[i];
          for (let j = i + 1; j < small.length; j++) { const b = small[j]; if (b[0] > a[2]) break;
            const ov = Math.min(a[2], b[2]) - Math.max(a[0], b[0]), gap = Math.max(a[1], b[1]) - Math.min(a[3], b[3]);
            if (ov >= 0.5 * Math.min(a[2] - a[0], b[2] - b[0]) && gap <= 0.25 * Math.max(a[3] - a[1], b[3] - b[1]) + 1) {
              a[0] = Math.min(a[0], b[0]); a[1] = Math.min(a[1], b[1]); a[2] = Math.max(a[2], b[2]); a[3] = Math.max(a[3], b[3]); a[4] += b[4]; small.splice(j, 1); done = false; break outer } } } }
      return small.concat(big);
    };
    const cv = v => { const m = v.reduce((a, b) => a + b, 0) / v.length; return Math.sqrt(v.reduce((a, b) => a + (b - m) * (b - m), 0) / v.length) / Math.max(1e-6, m) };
    const res = {};
    for (const [corner, vert] of [['br', false], ['tl', false], ['bl', true], ['tr', true]]) {
      const rw = Math.round(W * 0.3), rh = Math.round(H * 0.3), R = corner === 'br' || corner === 'tr', B = corner === 'br' || corner === 'bl';
      const x0 = R ? W - rw : e, x1 = R ? W - e : rw, y0 = B ? H - rh : e, y1 = B ? H - e : rh, w = x1 - x0, h = y1 - y0; if (w < 8 || h < 8) continue;
      const RW = vert ? h : w, RH = vert ? w : h, b = new Uint8Array(RW * RH);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (g[(y0 + y) * W + x0 + x] < thr) b[vert ? x * RW + y : y * RW + x] = 1;
      const cs = merge(comps(b, RW, RH), 0.05 * M), digs = [];
      for (const c of cs) { const cw = c[2] - c[0], ch = c[3] - c[1]; if (c[0] === 0 || c[1] === 0 || c[2] === RW || c[3] === RH) continue;
        if (ch >= 0.008 * M && ch <= 0.045 * M && cw >= 2 && ch / cw >= 1.1 && ch / cw <= 3.4) digs.push(c) }
      digs.sort((a, b) => a[0] - b[0]); let best = null;
      for (let i = 0; i < digs.length; i++) {
        const ch = [digs[i]];
        for (let j = i + 1; j < digs.length; j++) { const a = ch[ch.length - 1], c = digs[j], ha = a[3] - a[1], hb = c[3] - c[1], gap = c[0] - a[2];
          if (Math.abs((a[1] + a[3]) - (c[1] + c[3])) / 2 < 0.35 * Math.max(ha, hb) && Math.abs(ha - hb) < 0.25 * Math.max(ha, hb) && gap >= -0.1 * ha && gap <= 1.2 * ha) ch.push(c);
          else if (c[0] - a[2] > 1.2 * ha) break }
        if (ch.length < 3 || ch.length > 6) continue;
        const gx0 = Math.min(...ch.map(c => c[0])), gx1 = Math.max(...ch.map(c => c[2])), gy0 = Math.min(...ch.map(c => c[1])), gy1 = Math.max(...ch.map(c => c[3])), hm = gy1 - gy0, pad = 1.5 * hm;
        let others = 0; for (const c of cs) if (!ch.includes(c) && c[4] >= 4 && c[3] - c[1] >= 0.4 * hm && c[3] - c[1] <= 2 * hm && c[2] - c[0] <= 4 * hm && c[2] > gx0 - pad && c[0] < gx1 + pad && c[3] > gy0 - pad && c[1] < gy1 + pad) others++;
        if (others > 1) continue;
        const cx = ch.map(c => (c[0] + c[2]) / 2), stp = cx.slice(1).map((v, k) => v - cx[k]);
        const score = 10 - Math.abs(ch.length - 4) * 3 - others * 2 - cv(ch.map(c => c[3] - c[1])) * 10 - cv(stp) * 10 - cv(ch.map(c => c[2] - c[0])) * 3;
        if (!best || score > best) best = score;
      }
      if (best != null) res[corner] = best;
    }
    const ROT = { br: 0, tl: 180, bl: 270, tr: 90 };
    const cand = Object.entries(res).filter(([, v]) => v >= 5).map(([k, v]) => [v + (k === 'br' ? 0.5 : 0), k]).sort((a, b) => b[0] - a[0]);
    return cand.length ? { rot: ROT[cand[0][1]], found: Object.keys(res).sort() } : null;
  }
  /* 본문 글자(한글 획 모양) 기준으로 바로 보이게 돌릴 각도(시계 방향 0·90·180·270). 판단이 어려우면 null. server.py text_rot 와 같음
     ① 글줄 방향: 가로로 빈칸을 메울 때와 세로로 메울 때 늘어나는 양 비교 (글자는 글줄 방향으로 촘촘)
     ② 위아래: 한글은 긴 세로획(ㅏㅓㅣ…)이 글자 오른쪽에, 긴 가로획(ㅗㅜㅡ·받침) 위쪽에 자음이 있음 → 획 왼쪽·위쪽에 잉크가 더 많으면 바른 방향 */
  function textRot(G) {
    if (!G || !G.g) return null;
    const inf = {}; let r = textRot1(G, inf);
    if (!r && inf.dens < 0.45) {   // 획이 자잘하게 끊긴 그림(모니터 사진·망점 인쇄)만 살짝 뭉개서 한 번 더 (작은 글씨를 뭉개면 오히려 틀림)
      const { g, w, h } = G, o = new Uint8Array(w * h);
      for (let y = 0; y < h; y++) { const y0 = Math.max(0, y - 1) * w, y1 = y * w, y2 = Math.min(h - 1, y + 1) * w;
        for (let x = 0; x < w; x++) { const a = Math.max(0, x - 1), b = Math.min(w - 1, x + 1); o[y1 + x] = ((g[y0 + a] + g[y0 + x] + g[y0 + b] + g[y1 + a] + g[y1 + x] + g[y1 + b] + g[y2 + a] + g[y2 + x] + g[y2 + b] + 4) / 9) | 0 } }
      r = textRot1({ g: o, w, h }, inf);
    }
    return r;
  }
  function textRot1(G, inf) {
    const g = G.g, W = G.w, H = G.h, M = Math.max(W, H), K = M / 1000, N = W * H;
    if (M < 300) return null;
    // 배경 밝기 지도: 칸마다 밝은 쪽 90% 값 → 둘레 3×3 최대 → 부드럽게 늘림
    const B = Math.max(8, Math.round(16 * K)), by = Math.ceil(H / B), bx = Math.ceil(W / B), p = new Float32Array(by * bx), hist = new Int32Array(256);
    for (let j = 0; j < by; j++) for (let i = 0; i < bx; i++) {
      hist.fill(0); let n = 0;
      for (let y = j * B, ye = y + B; y < ye; y++) { const yy = Math.min(H - 1, y) * W; for (let x = i * B, xe = x + B; x < xe; x++) { hist[g[yy + Math.min(W - 1, x)]]++; n++ } }
      let acc = 0, v = 255; const need = n * 0.1; for (; v > 0; v--) { acc += hist[v]; if (acc >= need) break } p[j * bx + i] = v;
    }
    const m = new Float32Array(by * bx);
    for (let j = 0; j < by; j++) for (let i = 0; i < bx; i++) { let v = 0; for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) { const q = p[Math.min(by - 1, Math.max(0, j + dj)) * bx + Math.min(bx - 1, Math.max(0, i + di))]; if (q > v) v = q } m[j * bx + i] = v }
    const d = new Float32Array(N), dh = new Int32Array(256);
    for (let y = 0; y < H; y++) { const fy = Math.min(by - 1, Math.max(0, (y + .5) / B - .5)), y0 = fy | 0, y1 = Math.min(by - 1, y0 + 1), ty = fy - y0;
      for (let x = 0; x < W; x++) { const fx = Math.min(bx - 1, Math.max(0, (x + .5) / B - .5)), x0 = fx | 0, x1 = Math.min(bx - 1, x0 + 1), tx = fx - x0;
        const bg = (m[y0 * bx + x0] * (1 - tx) + m[y0 * bx + x1] * tx) * (1 - ty) + (m[y1 * bx + x0] * (1 - tx) + m[y1 * bx + x1] * tx) * ty, v = bg - g[y * W + x];
        d[y * W + x] = v; dh[Math.max(0, Math.min(255, Math.round(v)))]++ } }
    let p995 = 255; { let acc = 0; const need = N * 0.005; for (; p995 > 0; p995--) { acc += dh[p995]; if (acc >= need) break } }
    // 도우미: 가로 연속 길이 · 가로 빈칸 메우기 · 전치 · 시계 방향 90°
    const runs = (b, w, h) => { const o = new Int32Array(w * h); for (let y = 0; y < h; y++) { const r = y * w; for (let x = 0; x < w;) { if (!b[r + x]) { x++; continue } let e = x; while (e < w && b[r + e]) e++; for (let t = x; t < e; t++) o[r + t] = e - x; x = e } } return o };
    const close = (b, w, h, gap) => { const o = new Uint8Array(b); let fill = 0; for (let y = 0; y < h; y++) { const r = y * w; let last = -1; for (let x = 0; x < w; x++) if (b[r + x]) { if (last >= 0 && x - last - 1 <= gap && x - last > 1) { for (let t = last + 1; t < x; t++) o[r + t] = 1; fill += x - last - 1 } last = x } } return [o, fill] };
    const tr = (b, w, h) => { const o = new b.constructor(w * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) o[x * h + y] = b[y * w + x]; return o };   // 결과: 폭 h, 높이 w
    const rotCW = (b, w, h) => { const o = new Uint8Array(w * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) o[x * h + (h - 1 - y)] = b[y * w + x]; return o };   // 결과: 폭 h, 높이 w
    const ink = f => {
      const thr = Math.max(18, f * p995), b = new Uint8Array(N), e = Math.floor(0.015 * M);
      for (let y = e; y < H - e; y++) for (let x = e; x < W - e; x++) if (d[y * W + x] > thr) b[y * W + x] = 1;
      // 점 잡티 지우기: 둘레 3×3 에 잉크 3개 미만
      const c = new Uint8Array(N);
      for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) { const i = y * W + x; if (!b[i]) continue;
        const n = b[i - W - 1] + b[i - W] + b[i - W + 1] + b[i - 1] + 1 + b[i + 1] + b[i + W - 1] + b[i + W] + b[i + W + 1]; if (n >= 3) c[i] = 1 }
      // 표·밑줄 같은 긴 선 지우기 (가늘고 길게 이어진 것, 끊긴 2px 까지 이어서 봄)
      const L = Math.max(20, Math.floor(0.028 * M)), thin = Math.max(4, Math.round(4 * K)), out = new Uint8Array(c);
      for (const T of [false, true]) {
        const x = T ? tr(c, W, H) : c, w = T ? H : W, h = T ? W : H;
        const vt = tr(runs(tr(x, w, h), h, w), h, w), th = new Uint8Array(w * h); for (let i = 0; i < th.length; i++) th[i] = x[i] && vt[i] <= thin ? 1 : 0;
        const cl = close(th, w, h, 2)[0], rl = runs(cl, w, h), line = new Uint8Array(w * h);
        for (let i = 0; i < line.length; i++) if (cl[i] && rl[i] >= L) { line[i] = 1; const y = (i / w) | 0; line[(y > 0 ? i - w : i + (h - 1) * w)] = 1; line[(y < h - 1 ? i + w : i - (h - 1) * w)] = 1 }
        const ln = T ? tr(line, w, h) : line; for (let i = 0; i < N; i++) if (ln[i]) out[i] = 0;
      }
      return out;
    };
    const total = b => { let s = 0; for (let i = 0; i < b.length; i++) s += b[i]; return s };
    const dens = c => { const T = Math.max(3, Math.round(7 * K)), a = close(c, W, H, T)[0], ct = tr(c, W, H), v = tr(close(ct, H, W, T)[0], H, W); let s = 0; for (let i = 0; i < N; i++) if (a[i] || v[i]) s++; return total(c) / Math.max(1, s) };
    let c = ink(0.35), dn = dens(c);
    for (const f of [0.5, 0.65]) { if (dn <= 0.6) break; c = ink(f); dn = dens(c) }   // 글자가 뭉개졌으면 진한 부분만 써서 획을 가늘게
    inf.dens = dn;
    if (total(c) < 300 || dn > 0.66) return null;
    // ① 글줄 방향
    const ct = tr(c, W, H); let dir = 0;
    for (const T0 of [4, 8]) { const T = Math.max(2, Math.round(T0 * K)); dir += Math.log((close(c, W, H, T)[1] + 1) / (close(ct, H, W, T)[1] + 1)) }
    dir /= 2; if (Math.abs(dir) < 0.12) return null;
    // ② 위아래: 세로 띠 8개로 나눠 글줄을 찾고, 긴 획 둘레의 잉크를 비교
    const updown = (cc, w, h) => {
    const s = close(cc, w, h, Math.max(3, Math.round(7 * K)))[0], ns = 8, sw = Math.max(1, Math.floor(w / ns));
    let lr = 0, tb = 0, nl = 0, nt = 0;
    for (let i = 0; i < ns; i++) {
      const x0 = i * sw, x1 = i === ns - 1 ? w : (i + 1) * sw, rowOn = new Uint8Array(h), need = Math.max(3, 0.03 * (x1 - x0));
      for (let y = 0; y < h; y++) { let n = 0; for (let x = x0; x < x1; x++) n += s[y * w + x]; if (n > need) rowOn[y] = 1 }   // 세로 선이 남아 있어도 글줄이 붙지 않게: 잉크가 조금뿐인 행은 빈 행
      for (let y = 0; y < h;) {
        if (!rowOn[y]) { y++; continue }
        let y1 = y; while (y1 < h && rowOn[y1]) y1++;
        const y0 = y, hh = y1 - y0; y = y1;
        if (hh < 5 * K || hh > 45 * K) continue;
        let a0 = -1, a1 = -1; const cs = new Int32Array(x1 - x0);
        for (let x = x0; x < x1; x++) { let n = 0; for (let yy = y0; yy < y1; yy++) n += cc[yy * w + x]; cs[x - x0] = n; if (n) { if (a0 < 0) a0 = x; a1 = x + 1 } }
        if (a0 < 0 || a1 - a0 < 2.5 * hh) continue;
        const ww = a1 - a0, r = Math.max(2, Math.round(.35 * hh)), tall = new Uint8Array(ww), wide = new Uint8Array(hh), rs = new Int32Array(hh);
        for (let x = a0; x < a1; x++) { let run = 0, best = 0; for (let yy = y0; yy < y1; yy++) { if (cc[yy * w + x]) { run++; if (run > best) best = run } else run = 0 } if (best >= .55 * hh) tall[x - a0] = 1 }
        for (let yy = y0; yy < y1; yy++) { let run = 0, best = 0, n = 0; for (let x = a0; x < a1; x++) { if (cc[yy * w + x]) { n++; run++; if (run > best) best = run } else run = 0 } rs[yy - y0] = n; if (best >= .6 * hh) wide[yy - y0] = 1 }
        const col = x => cs[a0 - x0 + x];
        for (let x = 0; x < ww;) { if (!tall[x]) { x++; continue } let z = x; while (z < ww && tall[z]) z++;
          let thru = 0; if (y0 > 0 && y1 < h) for (let t = x; t < z; t++) if (cc[(y0 - 1) * w + a0 + t] && cc[y1 * w + a0 + t]) { thru = 1; break }   // 글줄 위아래로 뚫고 지나가는 세로선(표 선)은 빼고
          if (!thru && x - r >= 0 && z + r <= ww) { let Lk = 0, Rk = 0; for (let t = x - r; t < x; t++) Lk += col(t); for (let t = z; t < z + r; t++) Rk += col(t); lr += (Lk - Rk) / Math.max(1, Lk + Rk); nl++ } x = z }
        for (let yy = 0; yy < hh;) { if (!wide[yy]) { yy++; continue } let z = yy; while (z < hh && wide[z]) z++;
          let U = 0, D = 0; for (let t = Math.max(0, yy - r); t < yy; t++) U += rs[t]; for (let t = z; t < Math.min(hh, z + r); t++) D += rs[t]; tb += (U - D) / Math.max(1, U + D); nt++; yy = z }
      }
    }
      return [lr / Math.max(1, nl) + .5 * tb / Math.max(1, nt), nl];
    };
    const k0 = dir > 0 ? 0 : 90, rc = rotCW(c, W, H), [sc, nl] = k0 ? updown(rc, H, W) : updown(c, W, H), n2 = (k0 ? updown(c, W, H) : updown(rc, H, W))[1];   // n2: 반대 글줄 방향으로 봤을 때의 획 수
    if (nl < 15) return null;
    const strong = Math.abs(sc) >= 0.2;                                     // 획 모양이 뚜렷하면(명조·바탕 계열 스캔) 그대로 믿음
    if (!strong && !(nl >= 2.5 * n2 || (Math.abs(dir) >= 0.45 && nl >= 1.4 * n2))) return null;   // 약할 때는 획이 한쪽 글줄 방향에서만 많이 잡혀야 함
    if (Math.abs(sc) < (dn <= 0.6 ? 0.08 : 0.15)) return null;              // 흐릿한 글씨는 더 확실할 때만
    return { rot: sc > 0 ? k0 : (k0 + 180) % 360, score: +sc.toFixed(3), dir: +dir.toFixed(2), n: nl };
  }
  /* 넘버링 도장(오른쪽 아래에 찍힌 쪽 번호) 읽기. server.py num_read 와 같음
     네 방향으로 돌려 보며 오른쪽 아래 구석에서 따로 떨어진 숫자 묶음을 찾고, 숫자마다 16×24 본(도장 글씨체 0~9)과 맞춰 봄
     → { num: '135', rot: 바로 세우는 각도(시계), score } 또는 null */
  const NUM_T = (() => { const b = atob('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'), T = []; for (let d = 0; d < 10; d++) { const t = new Float32Array(384); let m = 0; for (let i = 0; i < 384; i++) { let v = b.charCodeAt(d * 384 + i); if (v > 127) v -= 256; t[i] = v; m += v } m /= 384; let n = 0; for (let i = 0; i < 384; i++) { t[i] -= m; n += t[i] * t[i] } n = Math.sqrt(n); for (let i = 0; i < 384; i++) t[i] /= n; T.push(t) } return T })();
  function numRead(G) {
    if (!G || !G.g) return null;
    let best = null;
    for (const rot of [0, 90, 180, 270]) for (const top of [false, true]) {   // 오른쪽 아래가 먼저 · 자리가 없으면 오른쪽 위에 찍기도 해서 거기도 봄(조금 낮게 쳐 줌)
      const r = numCorner(G, rot, top); if (!r || r.mean < 0.6) continue; const sc = r.s - (top ? 0.03 : 0); if (!best || sc > best.s) best = { num: r.num, rot, s: sc, score: +r.mean.toFixed(3), pos: top ? 'tr' : 'br' } }
    return best;
  }
  function numCorner(G, rot, up) {
    // 돌린 그림의 (x, y) → 원래 그림 좌표 (시계 방향 rot 만큼 돌려 바로 세운다고 보고)
    const g = G.g, W0 = G.w, H0 = G.h, sw = rot % 180 ? H0 : W0, sh = rot % 180 ? W0 : H0, M = Math.max(sw, sh), K = M / 1600;
    const at = rot === 0 ? (x, y) => y * W0 + x : rot === 90 ? (x, y) => (H0 - 1 - x) * W0 + y : rot === 180 ? (x, y) => (H0 - 1 - y) * W0 + (W0 - 1 - x) : (x, y) => x * W0 + (W0 - 1 - y);
    const y0 = up ? 0 : Math.floor(sh * 0.84), x0 = Math.floor(sw * 0.62), w = sw - x0, h = up ? Math.floor(sh * 0.16) : sh - y0, n = w * h, r = new Uint8Array(n), hist = new Int32Array(256);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = g[at(x0 + x, y0 + y)]; r[y * w + x] = v; hist[v]++ }
    let bg = 255; { let acc = 0; const need = n * 0.1; for (; bg > 0; bg--) { acc += hist[bg]; if (acc >= need) break } }
    const d = new Float32Array(n), dh = new Int32Array(256); let dmax = 0;
    for (let i = 0; i < n; i++) { const v = Math.max(0, bg - r[i]); d[i] = v; dh[v]++; if (v > dmax) dmax = v }
    let p997 = 255; { let acc = 0; const need = n * 0.003; for (; p997 > 0; p997--) { acc += dh[p997]; if (acc >= need) break } }
    const top = Math.max(p997, 0.6 * dmax); if (top < 25) return null;
    const thr = Math.max(18, 0.12 * top), e = Math.max(2, Math.floor(0.008 * M)), b = new Uint8Array(n);
    for (let y = up ? e : 0; y < (up ? h : h - e); y++) for (let x = 0; x < w - e; x++) if (d[y * w + x] > thr) b[y * w + x] = 1;
    // 가로로 가까운 것끼리 이어서(숫자 묶음) 덩어리 찾기
    const gap = Math.round(13 * K), c = new Uint8Array(b);
    for (let y = 0; y < h; y++) { let last = -1; const o = y * w; for (let x = 0; x < w; x++) if (b[o + x]) { if (last >= 0 && x - last - 1 <= gap && x - last > 1) for (let t = last + 1; t < x; t++) c[o + t] = 1; last = x } }
    const lab = new Int32Array(n), boxes = [], st = [];
    for (let i = 0; i < n; i++) { if (!c[i] || lab[i]) continue; const id = boxes.length + 1, bx = [1e9, -1, 1e9, -1, 0]; lab[i] = id; st.push(i);
      while (st.length) { const p = st.pop(), y = (p / w) | 0, x = p - y * w; if (y < bx[0]) bx[0] = y; if (y > bx[1]) bx[1] = y; if (x < bx[2]) bx[2] = x; if (x > bx[3]) bx[3] = x; bx[4]++;
        if (x > 0 && c[p - 1] && !lab[p - 1]) { lab[p - 1] = id; st.push(p - 1) } if (x < w - 1 && c[p + 1] && !lab[p + 1]) { lab[p + 1] = id; st.push(p + 1) }
        if (y > 0) { const t = p - w; if (c[t] && !lab[t]) { lab[t] = id; st.push(t) } }
        if (y < h - 1) { const t = p + w; if (c[t] && !lab[t]) { lab[t] = id; st.push(t) } } }
      boxes.push(bx) }
    let best = null;
    for (const [a, z1, cx, f1, ink] of boxes) { const z = z1 + 1, f = f1 + 1, bh = z - a, bw = f - cx;
      if (bh < 15 * K || bh > 42 * K || bw < 0.25 * bh || bw > 4.6 * bh || ink < 0.12 * bh * bw) continue;
      const m = Math.floor(bh); let l = 0, rr = 0;   // 양옆이 비어 있어야 함 (표 안 글자·날짜가 아니라 따로 찍힌 번호)
      for (let y = a; y < z; y++) { for (let x = Math.max(0, cx - m); x < Math.max(0, cx - 2); x++) l += b[y * w + x]; for (let x = f + 2; x < Math.min(w, f + m); x++) rr += b[y * w + x] }
      if (l > 0.02 * bh * m || rr > 0.02 * bh * m) continue;
      const blob = new Float32Array(bw * bh), srt = new Float32Array(bw * bh); for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) blob[y * bw + x] = d[(a + y) * w + cx + x];
      srt.set(blob); srt.sort(); const pos = 0.97 * (srt.length - 1), lo = Math.floor(pos), p97 = Math.max(1, srt[lo] + (srt[Math.min(srt.length - 1, lo + 1)] - srt[lo]) * (pos - lo));
      for (let i = 0; i < blob.length; i++) blob[i] /= p97;
      const r2 = numBlob(blob, bw, bh); if (!r2) continue;
      if (r2.num.length === 1 && r2.mean < 0.72) continue;   // 한 자리(특히 1)는 세로선과 헷갈리기 쉬워 더 엄격하게
      const s = r2.mean + 0.02 * r2.num.length; if (!best || s > best.s) best = { num: r2.num, s, mean: r2.mean } }
    return best;
  }
  function numBlob(d, w, h) {
    const col = new Uint8Array(w); for (let x = 0; x < w; x++) for (let y = 0; y < h; y++) if (d[y * w + x] > 0.3) { col[x] = 1; break }
    const pieces = []; for (let x = 0; x < w;) { if (!col[x]) { x++; continue } let z = x; while (z < w && col[z]) z++; pieces.push([x, z]); x = z }
    const mg = []; for (const p of pieces) { const q = mg[mg.length - 1];   // 너무 좁은 조각은 가까운 쪽에 붙임 (흐려서 끊긴 획)
      if (q && (p[1] - p[0] < 0.22 * h || q[1] - q[0] < 0.22 * h) && p[0] - q[1] < 0.18 * h && p[1] - q[0] < 0.85 * h) q[1] = p[1]; else mg.push([p[0], p[1]]) }
    const out = []; for (const [a, z] of mg) { const wd = z - a, k = wd > 0.95 * h ? Math.max(1, pyRound((wd / h - 0.6) / 0.8) + 1) : 1; for (let i = 0; i < k; i++) out.push([a + pyRound(i * wd / k), a + pyRound((i + 1) * wd / k)]) }   // 붙어 버린 숫자는 같은 폭으로 나눔
    if (out.length < 1 || out.length > 5) return null;
    let num = '', sum = 0;
    for (const [a, z] of out) { const r = numDigit(d, w, h, a, z); if (!r || r[1] < 0.5) return null; num += r[0]; sum += r[1] }
    return { num, mean: sum / out.length };
  }
  const pyRound = v => { const f = Math.floor(v), df = v - f; return df > 0.5 ? f + 1 : df < 0.5 ? f : (f % 2 ? f + 1 : f) };   // 파이썬 round (반은 짝수로)
  function numDigit(d, w, h, xa, xz) {
    let y0 = -1, y1 = -1, x0 = -1, x1 = -1;
    for (let y = 0; y < h; y++) for (let x = xa; x < xz; x++) if (d[y * w + x] > 0.3) { if (y0 < 0) y0 = y; y1 = y; if (x0 < 0 || x < x0) x0 = x; if (x > x1) x1 = x }
    if (y0 < 0 || y1 - y0 + 1 < 4 || x1 - x0 + 1 < 2) return null;
    const ph = y1 - y0 + 1, pw = x1 - x0 + 1, v = new Float32Array(384); let m = 0;
    for (let ty = 0; ty < 24; ty++) { const fy = Math.min(ph - 1, Math.max(0, (ty + .5) * ph / 24 - .5)), ya = Math.floor(fy), yb = Math.min(ya + 1, ph - 1), wy = fy - ya;
      for (let tx = 0; tx < 16; tx++) { const fx = Math.min(pw - 1, Math.max(0, (tx + .5) * pw / 16 - .5)), xa2 = Math.floor(fx), xb = Math.min(xa2 + 1, pw - 1), wx = fx - xa2;
        const P = (yy, xx) => Math.min(1, Math.max(0, d[(y0 + yy) * w + x0 + xx])), val = (P(ya, xa2) * (1 - wx) + P(ya, xb) * wx) * (1 - wy) + (P(yb, xa2) * (1 - wx) + P(yb, xb) * wx) * wy; v[ty * 16 + tx] = val; m += val } }
    m /= 384; let n = 0; for (let i = 0; i < 384; i++) { v[i] -= m; n += v[i] * v[i] } n = Math.sqrt(n); if (n < 1e-6) return null;
    let b1 = -1, s1 = -2, s2 = -2; for (let dg = 0; dg < 10; dg++) { let s = 0; const t = NUM_T[dg]; for (let i = 0; i < 384; i++) s += t[i] * v[i]; s /= n; if (s > s1) { s2 = s1; s1 = s; b1 = dg } else if (s > s2) s2 = s }
    return [String(b1), s1, s1 - s2];
  }
  function trimMax(cfg, meta) {
    const v = +cfg.trim_px || 0; if (cfg.trim_unit !== 'mm') return v;
    const dpi = (meta && meta.dpi && +meta.dpi[0]) || 300; return Math.round(v * dpi / 25.4);
  }
  function summary(e) {
    if (!e) return null;
    return { rot: e.rot || 0, tilt: e.tilt || 0, crop: !!e.crop, paints: (e.paints || []).length, locals: (e.locals || []).length, pre: !!e.pre,
      color: !!(e.color && Engine.colorDefault && !Engine.colorDefault(e.color)), resize: e.resize && e.resize.mode !== 'none' ? e.resize.mode : undefined };
  }

  /* ================================================================ 엔진 */
  const Engine = {
    cfg: (c => { if ((c.cfgv || 0) < 2) Object.assign(c, { trim_px: 2, trim_unit: 'mm' }); if ((c.cfgv || 0) < 3) Object.assign(c, { on_load: 'hp', label_rot: false, cfgv: 3 }); if ((c.cfgv || 0) < 4) Object.assign(c, { prefetch: Math.max(2, +c.prefetch || 0), cfgv: 4 }); if ((c.cfgv || 0) < 5) Object.assign(c, { preview: (+c.preview || 2400) === 2400 ? 1200 : c.preview, cfgv: 5 }); return c })(Object.assign({}, CFG_DEF, LS.get('scanqc:cfg', {}))),
    src: null, dec: new Map(), an: new Map(), jobs: new Map(), pending: 0,
    render: null, isDefault: null, colorDefault: null,   // index.html 의 보정 함수(화면과 똑같은 결과)
    LS, IDB, Cloud, Usage, LocalSource, CloudSource, FileRec, textRot, numRead,

    setCfg(b) {
      if ('text_rot' in b || 'num_check' in b || 'label_rot' in b) this.dec.clear();   // 켜면 조금 더 큰 흑백 그림이 필요해 다시 읽음
      for (const k of Object.keys(CFG_DEF)) if (k in b) this.cfg[k] = b[k];
      const keep = {}; for (const k of Object.keys(CFG_DEF)) keep[k] = this.cfg[k]; LS.set('scanqc:cfg', keep);
      return this.cfg;
    },
    async open(src) {
      if (this.src && this.src.close) this.src.close();
      this.src = src; this.dec.clear(); this.an.clear(); this.jobs.clear(); if (this.fullC) this.fullC.clear();
      if (src.kind === 'cloud' && src.p.cfg) for (const k of ['auto_mode', 'margin_mm', 'skew_warn', 'backup']) if (k in src.p.cfg) this.cfg[k] = src.p.cfg[k];
      const resume = await src.open();
      Usage.start(Object.assign({ file_count: src.files.length }, src.label));
      return { files: src.files.map(f => ({ name: f.name, hp: f.has('hp'), orig: f.has('orig'), status: f.status, qc: f.qc || null })), resume, title: src.title };
    },
    forget(name) { for (const k of [...this.dec.keys()]) if (k.startsWith(name + '|')) this.dec.delete(k); if (this.fullC) for (const k of [...this.fullC.keys()]) if (k.startsWith(name + '|')) this.fullC.delete(k); for (const k of [...this.an.keys()]) if (k.startsWith(name + '|')) this.an.delete(k); },
    /* 한 파일 한 면(원본/보정본)을 읽어 전체 해상도 · 미리보기 · 분석용 회색조로 */
    /* keep=false(미리 읽기): 미리보기·분석용만 남기고 원래 크기 이미지는 버림 — 큰 TIF 여러 장을 메모리에 들고 있지 않게 */
    decoded(name, side, src, keep = true) {
      src = src || this.src; const cache = src === this.src ? this.dec : new Map();
      return (async () => {
        const ver = await src.ver(name, side), key = `${name}|${side}|${ver}`;
        let p = cache.get(key);
        if (!p) {
          p = (async () => {
            const pmax = +this.cfg.preview || 2400, tr = !!(this.cfg.text_rot || this.cfg.num_check || this.cfg.label_rot), r = await src.read(name, side), d = await Codec.decode(r.buf, name, { prevMax: tr ? Math.max(pmax, 1600) : pmax, keep });   // 본문 글자 방향을 보려면 긴 변 1600 흑백이 필요
            let full = null, fullData = null, prev, edges, gray16 = null;
            if (d.edges) {  // TIFF: 작업 스레드에서 미리보기·가장자리까지 끝냄 → 화면 스레드는 작은 그림만 다룸
              if (d.prev) { const pc = mk(d.prev.w, d.prev.h); pc.getContext('2d').putImageData(new ImageData(d.prev.data, d.prev.w, d.prev.h), 0, 0); if (tr) gray16 = grayOf(pc, 1600); prev = fit(pc, pmax); }
              else { const pc = mk(d.meta.w, d.meta.h); pc.getContext('2d', { willReadFrequently: true }).putImageData(new ImageData(d.rgba, d.meta.w, d.meta.h), 0, 0); if (tr) gray16 = grayOf(pc, 1600); prev = fit(pc, pmax); if (prev === pc) full = pc; }
              edges = d.edges; if (d.rgba && !full) fullData = new ImageData(d.rgba, d.meta.w, d.meta.h);
            } else {
              full = mk(d.meta.w, d.meta.h); const x = full.getContext('2d', { willReadFrequently: true });
              if (d.rgba) x.putImageData(new ImageData(d.rgba, d.meta.w, d.meta.h), 0, 0);
              else { x.fillStyle = '#fff'; x.fillRect(0, 0, full.width, full.height); x.drawImage(d.bitmap, 0, 0); d.bitmap.close && d.bitmap.close(); }
              if (tr) gray16 = grayOf(full, 1600); prev = fit(full, pmax); edges = edgeStats(full);
            }
            const e = { key, meta: d.meta, full, fullData, prev, gray: grayOf(prev), gray16, ver, edges };
            if (keep) this.keepFull(e); else { e.full = null; e.fullData = null; }
            return e;
          })();
          cache.set(key, p);
          p.catch(() => cache.delete(key));
          const cap = Math.max(6, 2 * ((+this.cfg.prefetch || 0) + 1) + 2); while (cache.size > cap) cache.delete(cache.keys().next().value);  // 오래된 것부터 메모리에서 비움
        } else { cache.delete(key); cache.set(key, p); }
        return p;
      })();
    },
    async analysis(name, side, d) {
      const c = this.cfg, key = `${name}|${side}|${d.ver}|${c.auto_mode}|${c.margin_mm}`;
      if (!this.an.has(key)) { const p = analyzeAsync(d.gray.g, d.gray.w, d.gray.h, d.meta, { auto_mode: c.auto_mode, margin_mm: c.margin_mm }); this.an.set(key, p); p.catch(() => this.an.delete(key)); }
      return this.an.get(key);
    },
    async info(name, pre) {
      if (!pre) { this.fg = (this.fg || 0) + 1; try { return await this.info(name, 'fg'); } finally { this.fg--; } }
      if (pre === 'fg') pre = false;
      if (this.jobs.has(name)) await this.jobs.get(name).catch(() => { });
      const f = this.src.file(name); if (!f) throw new Error('목록에 없는 파일: ' + name);
      const out = { name, hp: null, orig: null };
      const ds = {}; for (const side of ['hp', 'orig']) if (f.has(side)) { ds[side] = this.decoded(name, side, undefined, !pre || pre === 'keep'); ds[side].catch(() => { }); }  // 원본·보정본 동시에
      for (const side of ['hp', 'orig']) if (f.has(side)) {
        const d = await ds[side], an = await this.analysis(name, side, d);
        out[side] = { meta: d.meta, pw: d.prev.width, ph: d.prev.height, an, v: d.ver, trim: trimFrom(d.edges, trimMax(this.cfg, d.meta)), label: d.label === undefined ? (d.label = labelRot(d.gray)) : d.label,
          num: (this.cfg.num_check || this.cfg.label_rot) && (side === 'orig' || !f.has('orig')) ? (d.num === undefined ? (d.num = (() => { try { return numRead(d.gray16 || d.gray) } catch (e) { return null } finally { if (!this.cfg.text_rot) d.gray16 = null } })()) : d.num) : null,   // 넘버링 도장 숫자·방향
          trot: this.cfg.text_rot && (side === 'orig' || !f.has('orig')) ? (d.trot === undefined ? (d.trot = (() => { try { return textRot(d.gray16 || d.gray) } catch (e) { return null } finally { d.gray16 = null } })()) : d.trot) : null };   // 본문 글자 방향: 켠 경우만 · 원본 쪽만(없으면 보정본) · 긴 변 1600 흑백으로 한 번
      }
      out.qc = Analyze.qc(out.hp, out.orig, this.cfg);
      out.status = f.status; out.backup = await this.src.hasBackup(name);
      return out;
    },
    async image(name, side, full) { const d = await this.decoded(name, side); return full ? this.fullOf(name, side, d) : d.prev; },
    /* 원래 크기 이미지: 최근 몇 장만 메모리에 (합계 약 1억2천만 화소까지), 없으면 다시 읽기 */
    keepFull(e) {
      const C = this.fullC || (this.fullC = new Map()); C.delete(e.key); C.set(e.key, e);
      const px = () => { let t = 0; for (const x of C.values()) { const f = x.full || x.fullData; if (f) t += f.width * f.height; } return t; };
      while (C.size > 1 && (C.size > 4 || px() > 200e6)) { const k = C.keys().next().value, o = C.get(k); C.delete(k); o.full = null; o.fullData = null; }
    },
    async fullOf(name, side, d, src) {
      if (d.full) { this.keepFull(d); return d.full; }
      if (d.fullData) { const c = mk(d.fullData.width, d.fullData.height); c.getContext('2d', { willReadFrequently: true }).putImageData(d.fullData, 0, 0); d.full = c; d.fullData = null; this.keepFull(d); return c; }
      if (!d.fullP) d.fullP = (async () => {
        this.fg = (this.fg || 0) + 1;  // 확대·저장용은 미리 읽기보다 먼저
        try {
        const r = await (src || this.src).read(name, side), dd = await Codec.decode(r.buf, name);
        const full = mk(dd.meta.w, dd.meta.h), x = full.getContext('2d', { willReadFrequently: true });
        if (dd.rgba) x.putImageData(new ImageData(dd.rgba, dd.meta.w, dd.meta.h), 0, 0);
        else { x.fillStyle = '#fff'; x.fillRect(0, 0, full.width, full.height); x.drawImage(dd.bitmap, 0, 0); dd.bitmap.close && dd.bitmap.close(); }
        d.full = full; this.keepFull(d); return full;
        } finally { this.fg--; }
      })().finally(() => { d.fullP = null; });
      return d.fullP;
    },
    async claim(name) { this.src.setLast(name); return this.src.claim(name); },
    /* 다른 파일로 넘어갈 때: 저장이 끝난 뒤 잠금 해제 */
    leave(name) { if (!name || !this.src) return; const j = this.jobs.get(name), src = this.src; (j ? j.catch(() => { }) : Promise.resolve()).then(() => { if (this.src === src && !this.jobs.has(name)) src.release(name); }); },
    queue(name, fn) {
      const prev = this.jobs.get(name) || Promise.resolve();
      const p = prev.catch(() => { }).then(fn);
      this.jobs.set(name, p); this.pending++;
      const done = () => { this.pending--; if (this.jobs.get(name) === p) this.jobs.delete(name); };
      p.then(done, done);
      return p;
    },
    async encodeCanvas(cv, ref, target) {
      const grab = () => cv.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, cv.width, cv.height).data;
      if (Codec.FMT[Codec.extOf(target)] !== 'JPEG' && Codec.encodeInWorker) {  // TIFF·PNG·BMP 압축은 작업 스레드에서 (저장 중에도 화면이 안 멈춤)
        const b = await Codec.encodeInWorker(grab(), cv.width, cv.height, ref, target);
        if (b) return b;
      }
      return Codec.encode(grab(), cv.width, cv.height, ref, target, cv);
    },
    async save(name, edits, status) {
      status = ['auto', 'edited', 'copied'].includes(status) ? status : 'edited';
      const src = this.src, f = src.file(name); if (!f) throw new Error('목록에 없는 파일: ' + name);
      const baseSide = (edits.base === 'orig' || !f.has('hp')) ? 'orig' : 'hp';
      if (!f.has(baseSide)) throw new Error('기준 이미지 파일이 없습니다');
      const pre = baseSide === 'orig' ? edits.pre : null;
      if (baseSide === 'orig' && this.isDefault(edits) && !pre) return this.copy(name, status === 'auto' ? 'auto' : 'copied');
      return this.queue(name, async () => {
        const d = await this.decoded(name, baseSide, src);
        const ref = f.has('hp') ? (await this.decoded(name, 'hp', src)).meta : d.meta;
        let cv = await this.fullOf(name, baseSide, d, src), meta = d.meta;
        let preCv = null;
        if (pre) { cv = this.render(cv, meta, pre); meta = Object.assign({}, meta, { w: cv.width, h: cv.height }); if (!this.isDefault(Object.assign({}, pre, { base: 'orig' }))) preCv = cv; }
        cv = resizeCanvas(this.render(cv, meta, edits), edits.resize);
        const bytes = await this.encodeCanvas(cv, ref, f.target);
        await src.writeHP(name, bytes, status, { action: status === 'auto' ? 'save_auto' : 'save', detail: summary(edits) });
        /* 원본 수정이 있으면 원본 파일에도 저장 (백업 없음 — 사용자가 정함) · 보정본을 먼저 쓴 뒤 */
        let orig_saved = false, orig_err = '';
        if (preCv) {
          if (!src.writeOrig) orig_err = '이 작업 방식에서는 원본을 바꿀 수 없어요';
          else try { await src.writeOrig(name, await this.encodeCanvas(preCv, d.meta, f.origName)); orig_saved = true; }
          catch (e) { orig_err = (e && e.name === 'NotAllowedError') ? '원본 폴더에 쓸 권한이 없어요 (폴더를 다시 고르면 권한을 물어봐요)' : String(e && e.message || e); }
        }
        if (src === this.src) this.forget(name); src.draft(name, null);
        Usage.track('save', name, status, summary(edits));
        return { status, size: [cv.width, cv.height], orig_saved, orig_err };
      });
    },
    async copy(name, status) {
      status = status || 'copied';
      const src = this.src, f = src.file(name); if (!f || !f.has('orig')) throw new Error('원본 파일이 없습니다');
      return this.queue(name, async () => {
        let bytes;
        if (Codec.extOf(f.target) === Codec.extOf(f.origName)) bytes = new Uint8Array((await src.read(name, 'orig')).buf);
        else { const d = await this.decoded(name, 'orig', src), ref = f.has('hp') ? (await this.decoded(name, 'hp', src)).meta : d.meta; bytes = await this.encodeCanvas(await this.fullOf(name, 'orig', d, src), Object.assign({}, d.meta, { format: ref.format, compression: ref.compression }), f.target); }
        await src.writeHP(name, bytes, status, { action: 'copy_original' });
        if (src === this.src) this.forget(name); src.draft(name, null);
        Usage.track(status === 'auto' ? 'save' : 'copy', name, status);
        return { status };
      });
    },
    async restore(name) {
      return this.queue(name, async () => { await this.src.restore(name); this.forget(name); Usage.track('restore', name); return { status: '' }; });
    },
    async setStatus(name, status) { await this.src.setStatus(name, status, status === 'ok' ? 'confirm' : 'status'); if (status === 'ok') Usage.track('ok', name, 'ok'); this.src.draft(name, null); return { status }; },
    async analyzePre(name, pre) {
      const d = await this.decoded(name, 'orig'), k = d.prev.width / Math.max(1, d.meta.w);
      const out = this.render(d.prev, d.meta, Object.assign({}, pre, { resize: { mode: 'none' } }));
      const m2 = Object.assign({}, d.meta, { w: Math.round(out.width / k), h: Math.round(out.height / k) }), g = grayOf(out);
      return { meta: m2, an: await analyzeAsync(g.g, g.w, g.h, m2, { auto_mode: this.cfg.auto_mode, margin_mm: this.cfg.margin_mm }) };
    },
    /* 넘기면 이전 미리 읽기는 멈추고 새로 · 화면에 띄우는 파일이 먼저 */
    async prefetch(names) {
      const src = this.src, tok = this.pfTok = (this.pfTok || 0) + 1, list = (names || []).slice(0, 10);
      let at = 0;
      const lane = async () => {  // 코어가 많으면 여러 장을 동시에
        while (at < list.length) {
          const i = at++, n = list[i];
          for (let k = 0; k < 200 && this.fg > 0; k++) await sleep(50);
          if (this.src !== src || this.pfTok !== tok) return;
          try { await this.info(n, i === 0 ? 'keep' : true); } catch (e) { } await sleep(30);  // 바로 다음 장만 원래 크기까지 (확대·저장 바로 되게)
        }
      };
      await Promise.all(Array.from({ length: (Codec.lanes && Codec.lanes()) || 1 }, lane));
    },
    draft(name, edits, status, ver) { if (this.src) this.src.draft(name, edits, status, false, ver); },
    draftBeacon(name, edits, status, ver) { if (this.src) this.src.draft(name, edits, status, true, ver); },
    /* 창을 닫을 때 남긴 수정 → 다음에 열면 이어서 저장 */
    async flushDrafts(current, onEach) {
      const src = this.src, list = src.drafts().filter(d => d.name !== current && d.edits && typeof d.edits === 'object' && 'rot' in d.edits && d.edits.color);
      let n = 0;
      for (const d of list) {
        if (this.src !== src) return n;
        try {
          const lk = await src.claim(d.name); if (lk.ok === false) continue;
          // 그 사이 다른 사람(다른 프로그램)이 저장했으면 옛 수정으로 덮어쓰지 않음
          const f = src.file(d.name), now = src.kind === 'cloud' ? String(f.hpVer) : (f.has('hp') ? await src.ver(d.name, 'hp') : '');
          if (d.ver != null && d.ver !== now) { src.draft(d.name, null); this.leave(d.name); continue; }
          await this.save(d.name, d.edits, d.status); n++; onEach && onEach(d.name); this.leave(d.name);
        }
        catch (e) { console.warn('draft', d.name, e); }
      }
      return n;
    }
  };

  /* ================================================================ 화면 코드가 쓰던 /api 주소를 그대로 받아 처리 */
  const EngineApi = {
    async get(p) {
      const u = new URL(p, location.href), q = u.searchParams;
      switch (u.pathname.replace(/^.*\/api\//, '/api/')) {
        case '/api/config': return { cfg: Engine.cfg };
        case '/api/info': { const inf = await Engine.info(q.get('name')); if (q.get('cur')) Usage.track('view', q.get('name')); return inf; }
      }
      throw new Error('알 수 없는 요청: ' + p);
    },
    async post(p, b) {
      b = b || {};
      switch (p) {
        case '/api/save': return Engine.save(b.name, b.edits, b.status);
        case '/api/copy': return Engine.copy(b.name);
        case '/api/restore': return Engine.restore(b.name);
        case '/api/status': return Engine.setStatus(b.name, b.status);
        case '/api/prefetch': Engine.prefetch(b.names); return { ok: true };
        case '/api/settings': return { cfg: Engine.setCfg(b) };
        case '/api/analyze': return Engine.analyzePre(b.name, b.pre);
        case '/api/draft': Engine.draft(b.name, b.edits, b.status, b.ver); return { ok: true };
      }
      throw new Error('알 수 없는 요청: ' + p);
    }
  };

  window.Engine = Engine; window.EngineApi = EngineApi;
})();
