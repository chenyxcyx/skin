import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

function stamp(){return new Date().toISOString();}
export class Store {
  constructor(file){mkdirSync(path.dirname(file),{recursive:true});this.db=new DatabaseSync(file);this.db.exec(`
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS profiles(user_id TEXT PRIMARY KEY, profile_json TEXT NOT NULL DEFAULT '{}', questionnaire_completed INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions(user_id TEXT PRIMARY KEY, short_history_json TEXT NOT NULL DEFAULT '[]', summary_text TEXT NOT NULL DEFAULT '', task_json TEXT NOT NULL DEFAULT '{}', updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS long_summaries(id INTEGER PRIMARY KEY AUTOINCREMENT,user_id TEXT NOT NULL,summary_text TEXT NOT NULL,created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS carts(user_id TEXT PRIMARY KEY,items_json TEXT NOT NULL DEFAULT '[]',updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS orders(order_id TEXT PRIMARY KEY,user_id TEXT NOT NULL,product_id TEXT NOT NULL,product_name TEXT NOT NULL,price REAL,status TEXT NOT NULL,tracking_code TEXT NOT NULL,created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS recall_experiments(experiment_id TEXT PRIMARY KEY,user_id TEXT NOT NULL,query_text TEXT NOT NULL,anchor_product_id TEXT NOT NULL,relation_type TEXT NOT NULL,filters_json TEXT NOT NULL,baseline_ids_json TEXT NOT NULL,sid_ids_json TEXT NOT NULL,metrics_json TEXT NOT NULL,created_at TEXT NOT NULL);
  `);}
  getProfile(userId){const r=this.db.prepare('SELECT * FROM profiles WHERE user_id=?').get(userId);return r?{...JSON.parse(r.profile_json),questionnaire_completed:!!r.questionnaire_completed}:null;}
  saveProfile(userId,profile,completed=false){this.db.prepare(`INSERT INTO profiles(user_id,profile_json,questionnaire_completed,updated_at) VALUES(?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET profile_json=excluded.profile_json,questionnaire_completed=MAX(profiles.questionnaire_completed,excluded.questionnaire_completed),updated_at=excluded.updated_at`).run(userId,JSON.stringify(profile),completed?1:0,stamp());}
  getSession(userId){const r=this.db.prepare('SELECT * FROM sessions WHERE user_id=?').get(userId);return r?{history:JSON.parse(r.short_history_json),summary:r.summary_text,task:JSON.parse(r.task_json)}:{history:[],summary:'',task:{}};}
  saveSession(userId,session){this.db.prepare(`INSERT INTO sessions(user_id,short_history_json,summary_text,task_json,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET short_history_json=excluded.short_history_json,summary_text=excluded.summary_text,task_json=excluded.task_json,updated_at=excluded.updated_at`).run(userId,JSON.stringify(session.history),session.summary,JSON.stringify(session.task),stamp());}
  saveSummary(userId,summary){const s=this.getSession(userId);s.summary=String(summary||'');this.saveSession(userId,s);this.db.prepare('INSERT INTO long_summaries(user_id,summary_text,created_at) VALUES(?,?,?)').run(userId,s.summary,stamp());}
  appendTurn(userId,turn){const s=this.getSession(userId);s.history.push({...turn,at:stamp()});if(s.history.length>40){const older=s.history.splice(0,s.history.length-30);const notable=older.filter(x=>x.role==='user').map(x=>String(x.content).trim().slice(0,100)).filter(Boolean).slice(-8);if(!s.summary)s.summary=notable.join('；').slice(0,700);this.db.prepare('INSERT INTO long_summaries(user_id,summary_text,created_at) VALUES(?,?,?)').run(userId,s.summary,stamp());}this.saveSession(userId,s);return s;}
  updateTask(userId,task){const s=this.getSession(userId);s.task={...s.task,...task};this.saveSession(userId,s);return s.task;}
  resetTask(userId){const s=this.getSession(userId);s.task={};this.saveSession(userId,s);return s.task;}
  task(userId){return this.getSession(userId).task;}
  addToCart(userId,product){const r=this.db.prepare('SELECT items_json FROM carts WHERE user_id=?').get(userId);const items=r?JSON.parse(r.items_json):[];const i=items.find(x=>x.product_id===product.id);if(i)i.quantity+=1;else items.push({product_id:product.id,name:product.name,price:product.price,quantity:1});this.db.prepare(`INSERT INTO carts(user_id,items_json,updated_at) VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET items_json=excluded.items_json,updated_at=excluded.updated_at`).run(userId,JSON.stringify(items),stamp());return items;}
  cart(userId){const r=this.db.prepare('SELECT items_json FROM carts WHERE user_id=?').get(userId);return r?JSON.parse(r.items_json):[];}
  clearCart(userId){this.db.prepare('DELETE FROM carts WHERE user_id=?').run(userId);}
  checkout(userId,products){const items=this.cart(userId);if(!items.length)throw new Error('购物车为空');if(items.some(x=>x.price==null))throw new Error('购物车里有未收录价格的商品，请先移除该商品');const made=[];for(const item of items){for(let n=0;n<item.quantity;n++){const p=products.find(x=>x.id===item.product_id);if(!p)continue;const id=`MOCK-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2,6).toUpperCase()}`;const status='已创建（模拟）';const tracking=`SIM${Math.random().toString(10).slice(2,12)}`;this.db.prepare('INSERT INTO orders(order_id,user_id,product_id,product_name,price,status,tracking_code,created_at) VALUES(?,?,?,?,?,?,?,?)').run(id,userId,p.id,p.name,p.price,status,tracking,stamp());made.push({order_id:id,product_id:p.id,product_name:p.name,price:p.price,status,tracking_code:tracking});}}
    this.db.prepare('DELETE FROM carts WHERE user_id=?').run(userId);return made;}
  orders(userId){return this.db.prepare('SELECT * FROM orders WHERE user_id=? ORDER BY created_at DESC LIMIT 20').all(userId);}
  saveRecallExperiment(row){this.db.prepare('INSERT INTO recall_experiments(experiment_id,user_id,query_text,anchor_product_id,relation_type,filters_json,baseline_ids_json,sid_ids_json,metrics_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)').run(row.experiment_id,row.user_id,row.query_text,row.anchor_product_id,row.relation_type,JSON.stringify(row.filters),JSON.stringify(row.baseline_ids),JSON.stringify(row.sid_ids),JSON.stringify(row.metrics),stamp());return row;}
  recallExperiments(userId,limit=30){return this.db.prepare('SELECT * FROM recall_experiments WHERE user_id=? ORDER BY created_at DESC LIMIT ?').all(userId,limit).map(r=>({...r,filters:JSON.parse(r.filters_json),baseline_ids:JSON.parse(r.baseline_ids_json),sid_ids:JSON.parse(r.sid_ids_json),metrics:JSON.parse(r.metrics_json)}));}
  clearUser(userId){this.db.prepare('DELETE FROM profiles WHERE user_id=?').run(userId);this.db.prepare('DELETE FROM sessions WHERE user_id=?').run(userId);this.db.prepare('DELETE FROM long_summaries WHERE user_id=?').run(userId);this.db.prepare('DELETE FROM carts WHERE user_id=?').run(userId);this.db.prepare('DELETE FROM orders WHERE user_id=?').run(userId);this.db.prepare('DELETE FROM recall_experiments WHERE user_id=?').run(userId);}
  close(){this.db.close();}
}
