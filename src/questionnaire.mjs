const QUESTIONS=[
  {key:'skin_type',label:'肤质',prompt:'为了让候选更贴近你的情况，我先问一个问题：你大致觉得自己的肤质是？不确定也可以跳过。',choices:['干皮','油皮','混合皮','中性皮','不确定/跳过']},
  {key:'concerns',label:'关注点',prompt:'你现在最想解决或了解什么？可以说一个主要关注点，也可以跳过。',choices:['基础保湿','清洁','防晒','暂时不确定/跳过']},
  {key:'budget',label:'预算',prompt:'你希望单件商品大概控制在多少预算内？可以输入金额，也可以跳过。',choices:['100元以内','100–300元','300元以上','暂不设预算/跳过']},
  {key:'brands',label:'品牌偏好',prompt:'你有偏好的品牌或明确不考虑的品牌吗？没有也可以跳过。',choices:['没有偏好','我有偏好要补充','跳过']}
];

export class QuestionnaireFlow {
  start(text){return {questionnaire_step:0,pending_original_query:text};}
  nextMissingStep(startAt,profile={}){const fields=['skin_type','concerns','budget','brands'];for(let i=startAt;i<fields.length;i++)if(profile[fields[i]]==null||profile[fields[i]]==='')return i;return null;}
  nextPrompt(step){const q=QUESTIONS[step];return q?{message:q.prompt,choices:q.choices,step:q.key}:null;}
  applyAnswer(step,text,profile){const q=QUESTIONS[step];if(!q)return profile;const t=String(text||'').trim();const skipped=/跳过|不确定|暂不设预算|没有偏好|没有/.test(t);const next={...profile};if(skipped){if(q.key==='brands'&&/没有偏好/.test(t))next.brands='无偏好';}
    else if(q.key==='budget'){const n=t.match(/\d+/g);if(n?.length)next.budget=Math.max(...n.map(Number));else next.budget=t;}
    else if(q.key==='concerns'||q.key==='brands')next[q.key]=t;
    else next[q.key]=t;
    return next;
  }
  get length(){return QUESTIONS.length;}
}
