// Statement-level screening only. Keep the original language and references, including denials.
const stages=[
  ["研发与公开","论文|专利|开源|arxiv|github|preprint|patent","还需要可复现的实测结果或独立评测。"],
  ["样品与验证","送样|样品|验证|测试|中试|pilot|prototype","核查接收方、测试启动日期与验收结论。"],
  ["商业合作","签约|合同|订单|中标|采购|招标|采购意向|contract","核查合同是否生效及付款、交付条件。"],
  ["生产与交付","量产|投产|投运|竣工|交付|出货|shipment","核查实际出货、交付或财务确认记录。"],
  ["投融资","融资|募资|增资|股权|funding|investment","核查资金到账与股权变更记录。"],
  ["纠正与风险","更正|澄清|撤销|延期|终止|否认|下调|retract|correction","对照旧版本和原始公告，复查此前的判断。"]
] as const;
const caution=/尚未|未曾|没有|否认|不代表|澄清|延期|推迟|取消|终止|撤销|更正|未启动|未进入|not yet|denied|withdrawn/i;
const prospective=/计划|拟|预计|有望|可能|意向|或将|目标|预期|planned|expected/i;

export function organize(items:{title:string;excerpt?:string|null;url:string}[]){
  return stages.flatMap(([stage,pattern,gap])=>{
    const topic=new RegExp(pattern,"i");
    const claims=items.flatMap((item,index)=>{
      const sentences=[item.title,...(item.excerpt??"").split(/[。！？；\n]/)].map(v=>v.trim()).filter(v=>topic.test(v));
      const quote=sentences.find(v=>caution.test(v))??sentences[0];
      if(!quote)return [];
      const qualifier=caution.test(quote)?"需复核":prospective.test(quote)?"计划或预期":"来源陈述";
      return [{ref:index+1,qualifier,quote,domain:URL.parse(item.url)?.hostname}];
    });
    const domains=new Set(claims.map(c=>c.domain).filter(Boolean)).size;
    const review=claims.some(c=>c.qualifier==="需复核");
    return claims.length?[{stage,gap,claims,domains,review}]:[];
  });
}
