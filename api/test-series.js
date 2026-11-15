// Admin-only Test Series management. All writes use the server service account.
import { dbGet, dbSet, dbPatch, dbPush, dbDel, send, readJson } from './_lib/core.js';
import { requireAdmin } from './_lib/admin.js';
import { QUESTIONS as CH1_QUESTIONS } from '../seed/11th-polscience-ch1.js';

const ID_RE = /^[-\w]{1,80}$/;
const clean = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
function validQuestions(qs) {
  if (!Array.isArray(qs) || qs.length < 1 || qs.length > 600) return false;
  return qs.every(q => q && typeof q.q === 'string' && q.q.trim() &&
    Array.isArray(q.o) && q.o.length >= 2 && q.o.length <= 6 &&
    q.o.every(x => typeof x === 'string') &&
    Number.isInteger(q.a) && q.a >= 0 && q.a < q.o.length);
}
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET' && req.method !== 'POST') return send(res, 405, { ok:false, error:'method_not_allowed' });
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    if (req.method === 'GET') {
      const id = clean(req.query && req.query.id, 80);
      if (id) {
        if (!ID_RE.test(id)) return send(res, 400, {ok:false,error:'bad_id'});
        const [meta, questions] = await Promise.all([dbGet('testMeta/' + id), dbGet('testQs/' + id)]);
        if (!meta) return send(res, 404, {ok:false,error:'not_found'});
        return send(res, 200, {ok:true, meta, questions: questions || []});
      }
      const [meta, series] = await Promise.all([dbGet('testMeta'), dbGet('testSeries')]);
      return send(res, 200, {ok:true, tests:meta || {}, series:series || {}});
    }
    const b = await readJson(req);
    const action = clean(b.action, 20);
    if (action === 'saveSeries') {
      const key = clean(b.key, 20), label = clean(b.label, 60);
      if (!/^[a-zA-Z0-9_-]{1,20}$/.test(key) || !label || !Array.isArray(b.subjects) || b.subjects.length > 30)
        return send(res, 400, {ok:false,error:'bad_series'});
      const subjects = b.subjects.map(s => {
        const legacy = Array.isArray(s && s.subs) ? s.subs : [];
        const rawCats = Array.isArray(s && s.categories) ? s.categories : legacy;
        const categories = rawCats.slice(0,30).map(c => ({
          key:clean(c && c.key,24).toLowerCase(),
          name:clean(c && c.name,50),
          subs:Array.isArray(c && c.subs)?c.subs.slice(0,30).map(x=>({key:clean(x && x.key,24).toLowerCase(),name:clean(x && x.name,50)})).filter(x=>/^[a-z0-9_-]{1,24}$/.test(x.key)&&x.name):[]
        })).filter(c=>/^[a-z0-9_-]{1,24}$/.test(c.key)&&c.name);
        return {
          key:clean(s && s.key,24).toLowerCase(),
          name:clean(s && s.name,50),
          emoji:clean(s && s.emoji,8)||'📚',
          color:/^#[0-9a-f]{6}$/i.test(s && s.color || '')?s.color:'#5B7CFA',
          categories,
          // Keep the old property so older User App builds can still show category tiles.
          subs:categories.map(c=>({key:c.key,name:c.name}))
        };
      }).filter(s => /^[a-z0-9_-]{1,24}$/.test(s.key) && s.name);
      if (!subjects.length) return send(res, 400, {ok:false,error:'need_subject'});
      const prev = (await dbGet('testSeries/' + key)) || {};
      await dbSet('testSeries/' + key, {label, subjects, createdAt:prev.createdAt || new Date().toISOString(), updatedAt:new Date().toISOString()});
      return send(res, 200, {ok:true});
    }
    if (action === 'deleteSeries') {
      const key = clean(b.key, 20);
      if (!/^[a-zA-Z0-9_-]{1,20}$/.test(key)) return send(res,400,{ok:false,error:'bad_series'});
      await dbSet('testSeries/' + key, {deleted:true, updatedAt:new Date().toISOString()});
      return send(res,200,{ok:true});
    }
    if (action === 'seedChapter1') {
      const flag = await dbGet('settings/migrations/11thPolscienceCh1');
      if (flag === true) return send(res, 200, {ok:true, already:true});
      const chapter = 'अध्याय 1 — संविधान क्यों और कैसे';
      const series = (await dbGet('testSeries/12')) || {};
      let raw = series.subjects;
      if (raw && !Array.isArray(raw)) raw = Object.values(raw);
      let subjects = Array.isArray(raw) ? raw : [];
      let ps = subjects.find(s => s && String(s.key) === 'political_science');
      if (!ps) {
        ps = {key:'political_science', name:'Political Science', emoji:'🏛️', color:'#0EA5E9', categories:[], subs:[]};
        subjects.push(ps);
      }
      const cats = Array.isArray(ps.categories) ? ps.categories : (Array.isArray(ps.subs) ? ps.subs.map(c=>({key:c.key,name:c.name,subs:[]})) : []);
      if (!cats.some(c => c && c.key === '11th')) cats.push({key:'11th',name:'11th',subs:[{key:'chapter1',name:chapter}]});
      else {
        const cat = cats.find(c => c && c.key === '11th');
        cat.subs = Array.isArray(cat.subs) ? cat.subs : [];
        if (!cat.subs.some(s => s && s.key === 'chapter1')) cat.subs.push({key:'chapter1',name:chapter});
      }
      ps.categories = cats;
      ps.subs = cats.map(c=>({key:c.key,name:c.name}));
      await dbSet('testSeries/12',{...series,subjects,updatedAt:new Date().toISOString()});
      const allMeta=(await dbGet('testMeta'))||{};
      const existing=Object.entries(allMeta).find(([id,t])=>t&&t.active!==false&&t.cls==='12'&&t.subject==='political_science'&&t.category==='11th'&&t.subcategory==='chapter1');
      if(!existing){
        const r=await dbPush('testMeta',{cls:'12',subject:'political_science',category:'11th',subcategory:'chapter1',sub:'11th',chapter,duration:89,count:89,active:true,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),by:'admin'});
        const id=r&&r.name;
        if(!id) throw new Error('could_not_create_test');
        await dbSet('testQs/'+id, CH1_QUESTIONS);
      }
      await dbSet('settings/migrations/11thPolscienceCh1',true);
      return send(res,200,{ok:true,seeded:true});
    }
    if (action === 'saveBulkTests') {
      const items = Array.isArray(b.tests) ? b.tests : [];
      if (!items.length || items.length > 100) return send(res, 400, {ok:false,error:'bulk_limit_1_100'});
      const made = [];
      try {
        for (const item of items) {
          const cls = clean(item && item.cls, 20);
          const subject = clean(item && item.subject, 24).toLowerCase();
          const chapter = clean(item && item.chapter, 90);
          const duration = Math.round(+(item && item.duration) || 0);
          const questions = item && item.questions;
          if (!/^[a-zA-Z0-9_-]{1,20}$/.test(cls) ||
              !/^[a-zA-Z0-9_-]{1,24}$/.test(subject) || !chapter ||
              (duration && (duration < 1 || duration > 600)) || !validQuestions(questions)) {
            throw new Error('invalid_bulk_item:' + (chapter || 'untitled'));
          }
          const category = clean(item.category || item.sub,24).toLowerCase();
          const subcategory = clean(item.subcategory,24).toLowerCase();
          const meta = {cls, subject, chapter, count:questions.length, duration:duration || null,
            active:true, updatedAt:new Date().toISOString(), createdAt:new Date().toISOString(), by:'admin'};
          if(category){meta.category=category;meta.sub=category;}
          if(subcategory)meta.subcategory=subcategory;
          const r = await dbPush('testMeta', meta), newId = r && r.name;
          if (!newId) throw new Error('could_not_create_test');
          made.push(newId);
          await dbSet('testQs/' + newId, questions);
        }
      } catch (e) {
        await Promise.all(made.map(id => Promise.all([
          dbDel('testMeta/' + id).catch(()=>{}), dbDel('testQs/' + id).catch(()=>{})
        ])));
        throw e;
      }
      return send(res, 200, {ok:true, count:made.length, ids:made});
    }
    if (action === 'saveTest') {
      const id = clean(b.id, 80), cls = clean(b.cls, 20), subject = clean(b.subject, 24).toLowerCase();
      const chapter = clean(b.chapter, 90), duration = Math.round(+b.duration || 0);
      if (!/^[a-zA-Z0-9_-]{1,20}$/.test(cls) || !/^[a-zA-Z0-9_-]{1,24}$/.test(subject) || !chapter ||
          (duration && (duration < 1 || duration > 600)) || !validQuestions(b.questions))
        return send(res, 400, {ok:false,error:'invalid_test_or_questions'});
      const category = clean(b.category || b.sub,24).toLowerCase();
      const subcategory = clean(b.subcategory,24).toLowerCase();
      const meta = {cls, subject, chapter, count:b.questions.length, duration:duration || null, active:true, updatedAt:new Date().toISOString()};
      if(category){meta.category=category;meta.sub=category;}
      if(subcategory)meta.subcategory=subcategory;
      if (id) {
        if (!ID_RE.test(id) || !(await dbGet('testMeta/' + id))) return send(res,404,{ok:false,error:'not_found'});
        const old = await dbGet('testMeta/' + id);
        await dbPatch('testMeta/' + id, {...meta, active:old.active !== false, createdAt:old.createdAt || new Date().toISOString()});
        await dbSet('testQs/' + id, b.questions);
        return send(res,200,{ok:true,id});
      }
      const r = await dbPush('testMeta', {...meta, active:true, createdAt:new Date().toISOString(), by:'admin'});
      const newId = r && r.name;
      if (!newId) throw new Error('could_not_create_test');
      try { await dbSet('testQs/' + newId, b.questions); }
      catch (e) { await dbDel('testMeta/' + newId).catch(()=>{}); throw e; }
      return send(res,200,{ok:true,id:newId});
    }
    const id = clean(b.id, 80);
    if (!ID_RE.test(id)) return send(res,400,{ok:false,error:'bad_id'});
    const meta = await dbGet('testMeta/' + id);
    if (!meta) return send(res,404,{ok:false,error:'not_found'});
    if (action === 'toggle') {
      await dbPatch('testMeta/' + id,{active:meta.active === false,updatedAt:new Date().toISOString()});
      return send(res,200,{ok:true});
    }
    if (action === 'delete') {
      await Promise.all(['testMeta/','testQs/','testBoard/','testReports/'].map(p=>dbDel(p+id)));
      return send(res,200,{ok:true});
    }
    return send(res,400,{ok:false,error:'bad_action'});
  } catch (e) {
    console.error('test-series admin:',e && e.message);
    return send(res,502,{ok:false,error:'server_error'});
  }
}
