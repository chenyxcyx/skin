const SYNONYMS = {
  补水:['保湿','化妆水','精华水'],保湿:['补水','面霜','乳液'],控油:['清爽','油皮'],油皮:['控油','清爽'],
  敏感肌:['敏感倾向','温和'],敏感皮:['敏感倾向','温和'],面霜:['保湿霜','晚霜'],乳液:['保湿乳'],
  防晒:['日间防护','防晒乳'],黑绷带:['赫莲娜','活颜至浓修护晚霜'],视黄醇:['A醇'],维C:['VC','维生素C']
};

function baseTokens(text='') {
  const s=String(text).toLowerCase();
  const out=[];
  for (const m of s.matchAll(/[a-z0-9]+|[\u3400-\u9fff]+/g)) {
    const x=m[0];
    if (/^[a-z0-9]+$/.test(x)) out.push(x);
    else {
      // Character bigrams make Chinese product phrases retrievable without a tokenizer package.
      if (x.length===1) out.push(x);
      for(let i=0;i<x.length-1;i++) out.push(x.slice(i,i+2));
      if(x.length>2) out.push(x);
    }
  }
  return out;
}
export function tokenize(text='') {const out=baseTokens(text);for(const t of [...new Set(out)])for(const syn of SYNONYMS[t]||[])out.push(...baseTokens(syn));return out;}

function docText(p) {
  return [p.name,p.brand,p.category,p.step,p.description,p.texture,...(p.aliases||[]),...(p.tags||[]),...(p.skin||[]),...(p.ingredients||[])].filter(Boolean).join(' ');
}
function frequencies(tokens){const m=new Map();for(const t of tokens)m.set(t,(m.get(t)||0)+1);return m;}
function cosine(a,b){let dot=0,aa=0,bb=0;for(const v of a.values())aa+=v*v;for(const v of b.values())bb+=v*v;for(const [k,v] of a)dot+=v*(b.get(k)||0);return aa&&bb?dot/Math.sqrt(aa*bb):0;}

export class HybridRetriever {
  constructor(products,{rrfK=60,finalTopK=6}={}){this.products=products;this.rrfK=rrfK;this.finalTopK=finalTopK;this.docs=products.map(p=>tokenize(docText(p)));this.idf=this._idf();}
  _idf(){const n=this.docs.length,df=new Map();for(const doc of this.docs)for(const t of new Set(doc))df.set(t,(df.get(t)||0)+1);return new Map([...df].map(([t,c])=>[t,Math.log(1+(n-c+.5)/(c+.5))]));}
  _vector(tokens){const tf=frequencies(tokens),v=new Map();for(const [t,f] of tf)v.set(t,(1+Math.log(f))*(this.idf.get(t)||0));return v;}
  _bm25(queryTokens,candidates,k1=1.5,b=.75){const avg=this.docs.reduce((n,d)=>n+d.length,0)/(this.docs.length||1);return candidates.map(p=>{const doc=this.docs[this.products.indexOf(p)];const tf=frequencies(doc);let score=0;for(const q of queryTokens){const f=tf.get(q)||0;if(!f)continue;const idf=this.idf.get(q)||0;score+=idf*(f*(k1+1))/(f+k1*(1-b+b*doc.length/avg));}return {product:p,score};}).sort((a,b)=>b.score-a.score);}
  _vectorRank(queryTokens,candidates){const q=this._vector(queryTokens);return candidates.map(p=>({product:p,score:cosine(q,this._vector(this.docs[this.products.indexOf(p)]))})).sort((a,b)=>b.score-a.score);}
  search(query,filters={}){
    const q=String(query||'');const qt=[...new Set(tokenize(q))];
    const candidates=this.products.map((p,originalIndex)=>({p,originalIndex})).filter(({p})=>{
      if(filters.price_max!=null&&(p.price==null||p.price>Number(filters.price_max)))return false;
      if(filters.price_min!=null&&(p.price==null||p.price<Number(filters.price_min)))return false;
      if(filters.category&&!`${p.category} ${p.step}`.includes(filters.category))return false;
      // Missing skin labels are unknown evidence, not a negative compatibility judgment.
      if(filters.skin_type&&p.skin?.length&&!p.skin.includes(filters.skin_type))return false;
      if(filters.brand&&!p.brand.includes(filters.brand))return false;
      if((filters.exclude_ingredients||[]).some(x=>(p.ingredients||[]).some(i=>i.includes(x))))return false;
      return true;
    });
    if(!candidates.length)return [];
    const pool=candidates.map(x=>x.p);
    const bm=this._bm25(qt,pool),vec=this._vectorRank(qt,pool),rrf=new Map();
    for(const [source,list] of [['bm25',bm],['vector',vec]])list.forEach((r,rank)=>{const x=rrf.get(r.product.id)||{product:r.product,score:0,signals:{}};x.score+=1/(this.rrfK+rank+1);x.signals[source]=r.score;rrf.set(r.product.id,x);});
    const qLower=q.toLowerCase();
    const results=[...rrf.values()].map(x=>{const p=x.product;const matching=[...(p.aliases||[]),...(p.tags||[]),...(p.ingredients||[]),p.category,p.step].filter(Boolean).filter(t=>qLower.includes(String(t).toLowerCase())||String(t).toLowerCase().includes(qLower));const preferenceBoost=(filters.skin_type&&p.skin?.includes(filters.skin_type)?0.03:0);const skinEvidence=!filters.skin_type?'not_requested':!p.skin?.length?'unknown':p.skin.includes(filters.skin_type)?'listed_match':'listed_non_match';return {...p,retrieval:{method:'BM25 + local TF-IDF cosine + Reciprocal Rank Fusion',rrfScore:Number(x.score+preferenceBoost).toFixed(5),matched:matching.slice(0,5),signals:x.signals,skin_evidence:skinEvidence}};}).sort((a,b)=>Number(b.retrieval.rrfScore)-Number(a.retrieval.rrfScore));
    return results.slice(0,Number(filters.limit||this.finalTopK));
  }
}
