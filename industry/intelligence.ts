import { ENTITIES, TOPIC_TAGS } from "./taxonomy.ts";

// Use organization names, not the broader identity guard: a product mention
// (e.g. ChatGPT) alone is not evidence of an action by its manufacturer.
export const organizationNames=Object.entries(ENTITIES).flatMap(([id,e])=>
  (e.orgNames??[e.name]).map(alias=>({id,name:e.name,alias})));

export const names:Record<string,string[][]>={
  企业:[
    ["Substack"],["Hyprlabs"],["Perplexity"],["Starcloud"],["Cowboy Space"],["汇丰","HSBC"],["甲骨文","Oracle"],
    ["软银","SoftBank"],["蚂蚁集团","Ant Group"],["海光","海光信息"],["阿斯麦","ASML"],
    ["三星电子","Samsung Electronics"],["LG 新能源","LG Energy Solution"],["SpaceX"],["Zoox"],
    ["Goodfire"],["Mercor"],["Kara"],["NEA"],["Kling AI","可灵"],["Mistral","Mistral AI"],
    ["纽约时报","The New York Times","NYT"],["Lovable"],["Y Combinator"],["Safaricom"]
  ],
  机构:[
    ["IBM Research"],["匹兹堡大学"],["AI2","Allen Institute for AI","艾伦人工智能研究所"],["Cancer Research UK"],["欧洲议会"],
    ["美国众议院"],["美国参议院"],["欧盟委员会","European Commission"],["英国 AISI","AISI"],
    ["工信部","工业和信息化部"],["国家发改委","国家发展改革委"],["中国科学院","中科院"],
    ["清华大学"],["北京大学"],["中国科学技术大学","中国科大"],["麻省理工学院","MIT"],["斯坦福大学","Stanford University","Stanford"],
    ["G20","二十国集团"],["SEC","美国证券交易委员会"]
  ],
  人物:[
    ["Simon Willison"],["黄仁勋","Jensen Huang"],["萨姆·奥特曼","Sam Altman","山姆·奥特曼"],["马斯克","Elon Musk","埃隆·马斯克"],
    ["苏姿丰","Lisa Su"],["蒂姆·库克","Tim Cook"],["扎克伯格","Mark Zuckerberg"],["达里奥·阿莫代伊","Dario Amodei"]
  ],
  产品:[
    ["ChatGPT"],["Gemini"],["Claude"],["Qwen","通义千问"],["Grok"],["Llama"],["Copilot"],["Codex"],
    ["iPhone"],["WhatsApp"],["Instagram"],["Facebook"],["GitHub"],["TikTok"],["鸿蒙","HarmonyOS"],
    ["昇腾","Ascend"],["Sora"],["Muse Spark"],["Muse Image"],["Lyria"],["SPECTER3"],["Olmo"],
    ["Datasette"],["Nemotron"],["Skydive"],["SynthID Detector"],["Brain2Qwerty"],["Nano Banana"]
  ],
  地区:[
    ["中国","China"],["美国","United States","美国本土"],["欧盟","European Union"],["英国","United Kingdom"],
    ["日本","Japan"],["韩国","South Korea"],["澳大利亚","Australia"],["荷兰","Netherlands"],["德国","Germany"],
    ["印度","India"],["加利福尼亚州","California"],["得克萨斯州","Texas","德州"],["法国","France"],["加拿大","Canada"],["新加坡","Singapore"],["香港","Hong Kong"],
    ...("北京 上海 天津 重庆 深圳 广州 东莞 珠海 杭州 宁波 南京 苏州 无锡 合肥 芜湖 成都 武汉 西安 宁德 厦门 长沙 青岛 济南 安徽 浙江 江苏 广东 四川 福建 山东 河南 河北 湖北 湖南 陕西 江西 广西 云南 贵州 海南 山西 辽宁".split(" ").map(n=>[n]))
  ],
  技术:[
    ["人工智能","AI","artificial intelligence"],["生成式 AI","生成式人工智能","generative AI"],
    ["大语言模型","大模型","LLM","large language model"],["量子计算","quantum computing"],
    ["自动驾驶","autonomous driving"],["具身智能","embodied AI"],["人形机器人","humanoid robot"],
    ["固态电池","全固态电池","solid-state battery"],["钠离子电池","钠电池"],["钙钛矿"],["锂电池","锂离子电池"],
    ["半导体","semiconductor"],["光刻机"],["AI 芯片","AI芯片"],["数据中心","data center","data centre"],
    ["GPU","图形处理器"],["光模块"],["可解释性"],["计算机视觉"],["机器学习","machine learning"],
    ["多模态","multimodal"],["检索增强生成","RAG"],["脑机接口"],["开源模型"],["语音识别"]
  ],
  产业:[["新能源"],["AI 产业","AI产业"],["半导体产业"],["人工智能产业"],["生物医药"],["低空经济"],["商业航天"],["新材料"],["医疗器械"],["新能源汽车"],["消费电子"]]
};
export const topics=TOPIC_TAGS.filter(t=>!t.includes("/")&&t.length>=2);

// Stages are evidence triggers. Future, negative and retrospective statements
// are classified separately, never promoted to completed projects by a verb.
export const eventRules:[string,string,RegExp][]=[
  ["投资扩产","投资建设",/投资建设|投资建厂|拟投资|总投资|投资(?:约|超|近|达|逾)?\s*(?:人民币|美元)?\s*\d|战略投资|宣布投资|投资额达|invest(?:s|ed|ing)?\s+(?:in|\$|US\$)/i],
  ["投资扩产","扩充产能",/扩产|扩建.{0,10}(?:工厂|基地|产线)|扩大.{0,16}(?:产能|产量)|(?:工厂|项目|基地|园区?|产线)开工|新建.{0,16}(?:工厂|生产基地|产线)|(?:announces?|builds?|opens?) (?:a )?(?:new )?(?:factory|plant)|expand(?:s|ing|ed)? capacity/i],
  ["投融资","融资",/(?:完成|获得|宣布|启动|计划|寻求|筹集|新一轮|轮)\s*.{0,12}?融资|融资(?:约|超|近|达|逾)?\s*\d|raises?\s+(?:US)?[$£€]|raised\s+(?:US)?[$£€]|funding round/i],
  ["投融资","并购",/拟收购|完成收购|收购了|宣布收购|拟并购|签订收购协议|acquires?\s+[A-Z]|acquisition of/i],
  ["技术研发","研究披露",/发表.{0,14}论文|发布.{0,40}(?:调查结果|早期发现)|论文(?:提出|显示|指出)|研究(?:发现|显示|团队提出)|公布.{0,12}研究|发布.{0,35}研究|研究成果|技术突破|授权专利|申请.{0,8}专利|专利获批|研发出|researchers (?:develop|find|show)|patent granted/i],
  ["技术研发","测试验证",/中试|完成验证|通过验证|送样|进入验证|样品测试|pilot production/i],
  ["技术研发","开源",/宣布开源|正式开源|开源了|开放源代码|open[- ]sources?\s+(?:its|the)/i],
  ["产品发布","推出或更新",/发布(?!财报|新闻|声明书|会|日期|时间|渠道|平台|文章|报道|声明|公告|报告|数据|指南|法案|通告)|推出|上线|正式上市|更新了|launch(?:es|ed)?\b|releases?\s+(?:a |its |new )/i],
  ["商业合作","签约合作",/签署.{0,20}(?:协议|合同)|达成.{0,18}(?:协议|合作)|宣布合作|联合推出|合作(?:开发|研发|预训练|推出)|暂停.{0,25}合作|终止.{0,25}合作|partners? with|partnership with/i],
  ["招投标","中标",/中标(?:了|金额|候选人|通知书)?|成交公告|wins? (?:a |the )?(?:bid|contract)/i],
  ["招投标","招标采购",/招标公告|公开招标|发布招标|采购公告|采购意向|招标项目|call for tenders/i],
  ["人才招聘","招聘",/(?:启动|计划|扩大|正在|公开|宣布|拟|开始|面向.{0,10})招聘|公开招聘|招聘(?:岗位|人数|工程师|人才|员工|计划|公告|信息|\s*\d+)|招募|新增岗位|扩招|hiring|job openings/i],
  ["人才招聘","人事变动",/任命|出任|离职|辞任|辞职|裁员|layoffs?|appoints?|steps down/i],
  ["政策监管","征求意见",/征求意见|公开咨询|发布.{0,16}草案|公开征询意见|draft regulation/i],
  ["政策监管","立法监管",/通过.{0,14}(?:法案|条例|宣言|新规)|立法通过|实施新规|出台.{0,12}(?:政策|规定|新规)|禁令生效|监管机构.{0,12}(?:调查|处罚)|罚款|罚单|ban takes effect|bill passed/i],
  ["生产交付","投产量产",/投产|量产|正式投运|mass production|start production/i],
  ["生产交付","出货交付",/出货量|开始出货|批量交付|完成交付|开始交付|采购交付|shipped\s+\d/i]
];
