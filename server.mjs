import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { Store } from './src/storage.mjs';
import { HybridRetriever } from './src/retrieval.mjs';
import { AgentOrchestrator } from './src/agents.mjs';

const here=path.dirname(fileURLToPath(import.meta.url));
const execFileAsync=promisify(execFile);
const port=Number(process.env.PORT||4173);
const host=process.env.HOST||'0.0.0.0';
const apiBase=(process.env.LLM_API_BASE||'https://api.openai.com/v1').replace(/\/$/,'');
const apiKey=process.env.LLM_API_KEY;
const model=process.env.LLM_MODEL;
const tavilyKey=process.env.TAVILY_API_KEY;
const products=JSON.parse(await readFile(path.join(here,'data/beauty-products.json'),'utf8'));
const ingredients=JSON.parse(await readFile(path.join(here,'data/ingredients.json'),'utf8'));
const store=new Store(process.env.DATABASE_PATH||path.join(here,'data/beauty.db'));
const retriever=new HybridRetriever(products,{rrfK:60,finalTopK:6});
const agent=new AgentOrchestrator({store,retriever,products,ingredients,apiKey,apiBase,model,tavilyKey});

function send(res,status,body,type='application/json; charset=utf-8'){res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(type.startsWith('application/json')?JSON.stringify(body):body);}
async function readJson(req){let raw='';for await(const c of req){raw+=c;if(raw.length>150_000)throw new Error('请求内容过长');}return JSON.parse(raw||'{}');}
function userId(body){const id=String(body.userId||'demo-user').slice(0,100);return id.replace(/[^a-zA-Z0-9_-]/g,'_')||'demo-user';}
function pickProduct(q){const text=String(q||'').toLowerCase();const hits=products.flatMap(p=>[p.id,p.name,p.brand,...(p.aliases||[])].filter(Boolean).map(x=>({p,x:String(x).toLowerCase()}))).filter(h=>h.x.length>1&&text.includes(h.x)).sort((a,b)=>b.x.length-a.x.length);return hits[0]?.p||null;}
function searchFilters(query,filters={}){const q=String(query||'');const out={...filters};if(out.price_max==null){const m=q.match(/(?:预算|不超过|以内|以下|低于|小于)\s*(\d{2,5})\s*(?:元|块)?|(\d{2,5})\s*(?:元|块)\s*(?:以内|以下)/);if(m)out.price_max=Number(m[1]||m[2]);}if(!out.skin_type){if(/敏感肌|敏感倾向|敏感皮/.test(q))out.skin_type='敏感倾向';else for(const s of ['干皮','油皮','混合皮','中性皮'])if(q.includes(s)){out.skin_type=s;break;}}return out;}
function meetsFilters(p,f={}){if(f.price_max!=null&&(p.price==null||Number(p.price)>Number(f.price_max)))return false;if(f.price_min!=null&&(p.price==null||Number(p.price)<Number(f.price_min)))return false;if(f.category&&!`${p.category} ${p.step}`.includes(f.category))return false;if(f.brand&&!String(p.brand||'').includes(f.brand))return false;if(f.skin_type&&p.skin?.length&&!p.skin.includes(f.skin_type))return false;if((f.exclude_ingredients||[]).some(x=>(p.ingredients||[]).some(i=>String(i).includes(x))))return false;return true;}

const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,`http://${req.headers.host||'localhost'}`);
  try{
    if(req.method==='GET'&&url.pathname==='/')return send(res,200,await readFile(path.join(here,'护肤购物助手_Demo初版.html'),'utf8'),'text/html; charset=utf-8');
    if(req.method==='GET'&&url.pathname==='/api/health')return send(res,200,{ok:true,llmConfigured:!!(apiKey&&model),webSearchConfigured:!!tavilyKey,retrieval:'BM25 + local TF-IDF cosine + RRF',storage:'SQLite'});
    if(req.method==='GET'&&url.pathname==='/api/catalog')return send(res,200,{items:products,mock:true});
    if(req.method==='GET'&&url.pathname==='/api/profile'){const id=userId({userId:url.searchParams.get('userId')});return send(res,200,{profile:store.getProfile(id)||{}});}
    if(req.method==='POST'&&url.pathname==='/api/profile'){const b=await readJson(req);const id=userId(b);store.saveProfile(id,b.profile||{},!!b.questionnaire_completed);return send(res,200,{profile:store.getProfile(id)});}
    if(req.method==='POST'&&url.pathname==='/api/agent'){const b=await readJson(req);if(!String(b.text||'').trim())return send(res,400,{error:'请输入问题'});const id=userId(b);return send(res,200,await agent.handle({text:String(b.text).slice(0,4000),userId:id,messages:Array.isArray(b.messages)?b.messages.slice(-20):[],newTask:b.newTask===true}));}
    if(req.method==='POST'&&url.pathname==='/api/search'){const b=await readJson(req);const q=String(b.query||'');return send(res,200,{items:retriever.search(q,searchFilters(q,b.filters||{})),mock:true,method:'BM25+TFIDF+RRF'});}
    if(req.method==='POST'&&url.pathname==='/api/sid-recall'){const b=await readJson(req);const anchor=String(b.anchor||'');const relation=b.relation==='same_category'?'same_category':'same_step';if(!products.some(p=>p.id===anchor))return send(res,400,{error:'anchor 必须是目录中的商品 ID'});try{const {stdout}=await execFileAsync('python3',[path.join(here,'src/tiger_infer.py'),'--anchor',anchor,'--relation',relation,'--top-k',String(Math.min(10,Math.max(1,Number(b.topK)||5)))],{cwd:here,timeout:30000,maxBuffer:1024*1024});return send(res,200,JSON.parse(stdout));}catch(e){const missing=e.code==='ENOENT'||String(e.stderr||'').includes('No module named');return send(res,503,{error:missing?'请先安装 requirements-tiger.txt 并运行 python3 src/tiger_train.py 训练模型。':String(e.stderr||e.message).slice(-1200)});}}
    if(req.method==='POST'&&url.pathname==='/api/recall-experiment'){
      const b=await readJson(req),id=userId(b),query=String(b.query||'').trim(),relation=b.relation==='same_category'?'same_category':'same_step',anchor=products.find(p=>p.id===String(b.anchor||''))||pickProduct(query),filters=searchFilters(query,b.filters||{}),verifiedOnly=b.verifiedOnly===true;
      if(!query)return send(res,400,{error:'请输入包含商品名称或俗称的查询'});if(!anchor)return send(res,400,{error:'查询中没有识别到本地目录商品，请先输入商品名，例如“黑绷带”'});
      if(filters.price_max==null&&anchor.price!=null&&relation==='same_category'&&/平替|替代|更便宜|低价/.test(query))filters.price_max=Number(anchor.price)-0.01;
      if(verifiedOnly)filters.source_scope='officially_sourced_catalog';
      try{
        const anchorTerms=[anchor.category,anchor.step,...(anchor.tags||[])].filter(Boolean).join(' ');const baselineQuery=`${anchorTerms} ${relation==='same_category'?'同类替代':'流程补充'}`;
        const terms=value=>String(value||'').split(/[\/、,，]/).map(x=>x.trim()).filter(Boolean);
        const related=p=>p.id!==anchor.id&&terms(relation==='same_category'?p.category: p.step).some(x=>terms(relation==='same_category'?anchor.category:anchor.step).includes(x));
        const baselineRaw=retriever.search(`${query} ${baselineQuery}`,{limit:verifiedOnly?products.length:8}).filter(p=>p.id!==anchor.id&&(!verifiedOnly||!!p.source)).slice(0,8);
        const baselineRelationPass=baselineRaw.filter(related);const baselinePass=baselineRelationPass.filter(p=>meetsFilters(p,filters));const baseline=baselinePass.slice(0,5);
        const {stdout}=await execFileAsync('python3',[path.join(here,'src/tiger_infer.py'),'--anchor',anchor.id,'--relation',relation,'--top-k',String(verifiedOnly?products.length:8)],{cwd:here,timeout:30000,maxBuffer:1024*1024});
        const generated=JSON.parse(stdout);const sidRaw=generated.results.map(x=>products.find(p=>p.id===x.item_id)).filter(p=>p&&p.id!==anchor.id&&(!verifiedOnly||!!p.source)).slice(0,8);const sidRelationPass=sidRaw.filter(related);const sidPass=sidRelationPass.filter(p=>meetsFilters(p,filters));const sid=sidPass.slice(0,5).map(p=>({...p,sid:generated.results.find(x=>x.item_id===p.id)?.sid,score:generated.results.find(x=>x.item_id===p.id)?.log_score,recall_method:'TIGER-style SID experiment'}));
        const baselineIds=baseline.map(p=>p.id),sidIds=sid.map(p=>p.id),union=new Set([...baselineIds,...sidIds]),overlap=baselineIds.filter(x=>sidIds.includes(x)).length;
        const passRate=(passed,total)=>total?passed/total:1;
        const metrics={baseline_raw_count:baselineRaw.length,baseline_relation_match_count:baselineRelationPass.length,baseline_count:baseline.length,sid_raw_count:sidRaw.length,sid_relation_match_count:sidRelationPass.length,sid_count:sid.length,top5_overlap:overlap,candidate_overlap_jaccard:+(overlap/Math.max(1,union.size)).toFixed(4),baseline_relation_and_filter_pass_rate:+passRate(baselinePass.length,baselineRaw.length).toFixed(4),sid_relation_and_filter_pass_rate:+passRate(sidPass.length,sidRaw.length).toFixed(4),note:'无人工相关性标签；这些是候选集合/约束诊断，不是 Recall/NDCG 或效果胜负判断。'};
        const experiment={experiment_id:`RE-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,7)}`,user_id:id,query_text:query,anchor_product_id:anchor.id,relation_type:relation,filters,baseline_ids:baselineIds,sid_ids:sidIds,metrics};store.saveRecallExperiment(experiment);
        return send(res,200,{...experiment,anchor:{id:anchor.id,name:anchor.name},baseline:{method:'BM25 + TF-IDF + RRF',raw_count:baselineRaw.length,relation_match_count:baselineRelationPass.length,items:baseline},sid:{method:'TIGER-style autoregressive SID + Trie constraint',raw_count:sidRaw.length,relation_match_count:sidRelationPass.length,items:sid},warning:generated.warning,logged:true});
      }catch(e){const missing=e.code==='ENOENT'||String(e.stderr||'').includes('No module named');return send(res,503,{error:missing?'请先安装 requirements-tiger.txt 并运行 python3 src/tiger_train.py 训练模型。':String(e.stderr||e.message).slice(-1200)});}
    }
    if(req.method==='GET'&&url.pathname==='/api/recall-experiments'){const id=userId({userId:url.searchParams.get('userId')});return send(res,200,{experiments:store.recallExperiments(id,30)});}
    if(req.method==='POST'&&url.pathname==='/api/analyze'){const b=await readJson(req);const id=userId(b);const profile=store.getProfile(id)||{};const data=await agent.executeTool('product_analyzer',{product_query:b.product_query||'',ingredient_query:b.ingredient_query||'',user_allergies:b.user_allergies||profile.allergies||[]},{userId:id,profile});return send(res,200,{data});}
    if(req.method==='POST'&&url.pathname==='/api/compatibility'){const b=await readJson(req);const id=userId(b);return send(res,200,{data:await agent.executeTool('routine_planner',{products:b.products||[],action:'check_compatibility'},{userId:id,profile:store.getProfile(id)||{}})});}
    if(req.method==='POST'&&url.pathname==='/api/routine'){const b=await readJson(req);const id=userId(b);return send(res,200,{data:await agent.executeTool('routine_planner',{products:b.products||[],action:'build_routine',time_of_day:b.time_of_day||'all'},{userId:id,profile:store.getProfile(id)||{}})});}
    if(req.method==='POST'&&url.pathname==='/api/cart'){const b=await readJson(req);const id=userId(b);const p=pickProduct(b.product_query||b.productId);if(!p)return send(res,404,{error:'目录中没有匹配商品'});if(b.action==='checkout'){try{return send(res,200,{orders:store.checkout(id,products),mock:true});}catch(e){return send(res,409,{error:e.message});}}if(b.action==='clear'){store.clearCart(id);return send(res,200,{cart:[]});}return send(res,200,{cart:store.addToCart(id,p),mock:true});}
    if(req.method==='GET'&&url.pathname==='/api/cart')return send(res,200,{cart:store.cart(userId({userId:url.searchParams.get('userId')})),mock:true});
    if(req.method==='POST'&&url.pathname==='/api/order'){const b=await readJson(req);const id=userId(b);if(b.action==='track'||b.action==='orders')return send(res,200,{orders:store.orders(id),mock:true});const p=pickProduct(b.product_query||b.productId);if(!p)return send(res,404,{error:'目录中没有匹配商品'});if(p.price==null)return send(res,409,{error:'该商品未收录价格，无法创建模拟订单'});store.addToCart(id,p);try{return send(res,200,{orders:store.checkout(id,products),mock:true,notice:'模拟订单，不会产生真实交易'});}catch(e){return send(res,409,{error:e.message});}}
    if(req.method==='GET'&&url.pathname==='/api/orders')return send(res,200,{orders:store.orders(userId({userId:url.searchParams.get('userId')})),mock:true});
    if(req.method==='POST'&&url.pathname==='/api/web-search'){const b=await readJson(req);if(!tavilyKey)return send(res,503,{error:'未配置 TAVILY_API_KEY；当前仅可查本地目录'});const results=await agent.searchWeb(String(b.query||'').slice(0,300));return send(res,200,{results:results||[],provider:'Tavily',notice:'联网搜索结果须打开来源核验'});}
    if(req.method==='POST'&&url.pathname==='/api/memory/clear'){const b=await readJson(req);store.clearUser(userId(b));return send(res,200,{ok:true});}
    return send(res,404,{error:'Not found'});
  }catch(e){console.error(e);return send(res,500,{error:e.message||'服务处理失败'});}
});
server.listen(port,host,()=>{console.log(`颜选 Agent Demo：http://${host}:${port}`);console.log(`LLM=${!!(apiKey&&model)} | TavilySearch=${!!tavilyKey} | SQLite=${process.env.DATABASE_PATH||path.join(here,'data/beauty.db')}`);});
