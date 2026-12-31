import { teamArt } from "./team-art.js";
import { shopExamples } from "./examples.js";

export function initHome() {
  const get = id => document.getElementById(id);
  // 标准 tablist 键盘左右方向键支持
  function bindTabKeys(container, select) {
    container.addEventListener('keydown', e => {
      const items = [...container.children];
      const idx = items.indexOf(document.activeElement);
      if (idx === -1) return;
      let next = idx;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = (idx + 1) % items.length;
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = (idx - 1 + items.length) % items.length;
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = items.length - 1;
      else return;
      e.preventDefault();
      items[next].focus();
      select(next);
    });
  }

  function highlightTab(id, selected) {
    [...get(id).children].forEach((button,i) => {
      const active = i === selected;
      button.setAttribute('aria-selected', String(active));
      button.tabIndex = active ? 0 : -1;
      if (active) get(button.getAttribute('aria-controls')).setAttribute('aria-labelledby',button.id);
    });
  }

  function buildTabs(id, labels, select) {
    const container = get(id);
    labels.forEach((label,i) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.id = id + '-' + i;
      button.setAttribute('aria-controls', {people:'roleIntro',industries:'preview',steps:'task'}[id]);
      button.setAttribute('role', 'tab');
      button.textContent = label;
      button.onclick = () => { highlightTab(id,i); select(i); };
      container.append(button);
    });
    bindTabKeys(container, i => { highlightTab(id,i); select(i); });
    highlightTab(id,0);
  }

  const { scenes, variants, search } = shopExamples;
  // 数字员工：[名称, 简介, 编队分组, 常用协作搭档]
  const roles = [
    ['AI 经营总管家','告诉我目标，我来分工、跟进进度，把结果汇总给你。','核心统筹','获客官 · 企微私域管家 · 经营分析大脑'],
    ['获客官','结合本地热门趋势和门店实拍，生成适合小红书、抖音、点评的图文草稿与发布计划。','获客增长','AI 经营总管家 · GEO 专员'],
    ['GEO 专员','查看 AI 推荐中是否提到你的店，找出需要补充的门店资料。','获客增长','获客官 · 经营分析大脑'],
    ['企微私域管家','基于门店知识库准备专业回复建议，按顾客意向安排跟进与老客唤醒。','私域成交','获客官 · 全域拓客雷达'],
    ['全域拓客雷达','从评论区筛选高意向咨询，或从地图整理周边符合条件的 B2B 企业与竞品动态。','获客增长','企微私域管家 · AI 经营总管家'],
    ['AI 销冠教练','扮演犹豫或比价的顾客，陪新店员练习报价与异议处理，逐轮给出改进建议。','团队提效','企微私域管家'],
    ['经营分析大脑','对比各门店咨询量、首次回复时长与到店转化，找出值得跟进的增长机会。','经营复盘','AI 经营总管家 · GEO 专员'],
    ['AI 法务官','标记商铺租约与合作合同中的风险条款，整理修改建议供你和专业律师复核。','合规风控','AI 经营总管家'],
  ];
  const models = [0,1,4,3,5,10,9,2];
  const examples = [
    ['统筹分工','这周想多接些新客，先做什么？','我先了解你想推广的服务，再请获客官写推广稿，私域管家准备咨询回复。'],
    ['内容创作','新客第一次看到推广，最想知道什么？','我会先写清能提供什么服务，再配一张门店实拍。营业时间、怎么到店和预约方式放在结尾。'],
    ['AI 搜店','我明明周末营业，为什么顾客搜不到？','先核对营业时间、预约方式和到店路线，再请获客官把这些信息写进推广。'],
    ['顾客跟进','顾客在问价格，怎么回？','先问清需要哪项服务，再从价目表里找对应报价，列清包含的项目和需要另付的费用。'],
    ['商机发现','评论里哪些人值得优先回复？','先找问到店时间、预约方式和具体地址的顾客，再整理还在对比价格的咨询。'],
    ['销售陪练','陪新店员练一轮报价吧。','我来当顾客：隔壁店的套餐便宜 50 元，你们这套贵在哪里？'],
    ['经营复盘','两家店咨询差不多，为什么城南店预订少？','对比两店咨询到预订转化率后发现，城南店晚间首次回复偏慢且热门时段缺少备选方案。'],
    ['合同审查','续签商铺租约，帮我看看哪里要留心。','已标出涨租幅度、续约优先权和押金退还条款，整理了签约前需向房东核实的 4 个问题。'],
  ];

  function paint(canvas, index) {
    teamArt.paint(canvas, models[index]);
    canvas.setAttribute('aria-hidden','true');
  }

  // 搭档按钮与员工名单共用选中状态，键盘切换后把焦点交给对应员工。
  const shortNames = ['总管家','获客官','GEO 专员','私域管家','拓客雷达','销冠教练','分析大脑','法务官'];
  function partnerButton(name) {
    const i = roles.findIndex(role => role[0] === name);
    const button = document.createElement('button');
    const avatar = document.createElement('canvas');
    button.type = 'button';
    paint(avatar,i);
    button.append(avatar,shortNames[i]);
    button.onclick = () => {
      get('people').children[i].click();
      get('people').children[i].focus({preventScroll:true});
    };
    return button;
  }
  function showPerson(index) {
    const [name,copy,group,partners] = roles[index];
    const [,question,answer] = examples[index];
    paint(get('face'),index);
    get('roleGroup').textContent = group;
    get('name').textContent = name;
    get('job').textContent = copy;
    get('request').textContent = question;
    get('answer').textContent = answer;
    if (index === 1) {
      get('request').textContent = '怎么在推广里讲清门店特色？';
      get('answer').textContent = scenes[industry][3][1];
    }
    if (index === 2) {
      get('request').textContent = search[industry][0];
      const fields = search[industry].slice(3).join('、');
      get('answer').textContent = '针对这个问题，我会先核对' + fields + '，再请获客官写进推广稿。';
    }
    get('partners').replaceChildren(...partners.split(' · ').map(partnerButton));
    get('squad').dataset.role = String(index);
  }

  buildTabs('people', roles.map(r => r[0]), showPerson);
  [...get('people').children].forEach((button,i) => {
    const portrait = document.createElement('canvas');
    paint(portrait,i);
    const info = document.createElement('span');
    info.className = 'person-info';
    const nameEl = document.createElement('span');
    nameEl.className = 'person-name';
    nameEl.textContent = shortNames[i];
    const dutyEl = document.createElement('span');
    dutyEl.className = 'person-duty';
    dutyEl.textContent = examples[i][0];
    info.append(nameEl, dutyEl);
    button.replaceChildren(portrait, info);
    button.setAttribute('aria-label',roles[i][0]);
  });
  let industry = 0;
  showPerson(0);
  document.querySelectorAll('[data-crew]').forEach(el => paint(el,Number(el.dataset.crew)));
  get('geoCrew').onclick = () => get('people').children[2].click();

  let step = 0;
  const revised = [false,false];
  const stages = ['写推广文案','回复顾客','复盘结果'];
  const outcome = ['新客预约','周末订桌','老客预约','上门量房','初诊咨询','试听预约','回店检查','客户约谈','到店试穿'];
  const team = [1,3,6];
  const channels = ['小红书','企业微信','经营简报'];
  const sketches = [
    'M12 22V44H52V22M9 17L14 6H50L55 17Q55 27 44 22Q36 28 32 21Q25 28 20 22Q9 27 9 17ZM20 22L23 6M32 21V6M44 22L41 6M21 44V31H31V44M38 30H45V36H38Z',
    'M6 38H58M11 34A21 20 0 0 1 53 34ZM28 14a4 4 0 1 1 8 0M17 28q3-7 10-8M15 42h34M46 6v6m-3-3h6',
    'M13 18h20v26H13zM17 18V9h12v9M19 9V5h17M13 26h20M17 33h8M39 31q-5-12 11-20 7 14-11 20l-3 9M39 31l8-12',
    'M5 25 31 6l27 19M11 22v22h42V22M27 44V29h10v15M16 26h6v7h-6zM45 15V8h6v12M6 44h52',
    'M31 12C15 4 8 16 16 29Q25 57 28 36Q32 24 36 36Q40 57 48 29C56 10 44 7 31 12L37 15M20 22q-1-5 5-6M52 3v9m-4-4h8',
    'M8 14Q22 10 32 18Q43 10 56 14V42Q42 38 32 45Q20 38 8 42ZM32 18V45M14 22l11 2M14 29l11 2M39 24l11-2M39 31l11-2M25 5l2 5M39 5l-2 5',
    'M8 36V25l6-3 6-10h24l6 10 6 3v11ZM14 22h36M8 36v5h8v-5M48 36v5h8v-5M14 28l7 2m22 0 7-2M26 32h12M5 19h5m44 0h5',
    'M9 16h46v27H9ZM24 16V9h16v7M9 25l19 4m8 0 19-4M28 26h8v7h-8zM15 38h10',
    'M15 16h34l3 29H12ZM24 21V13a8 8 0 0 1 16 0v8M23 30q9 11 18 0M52 5v7m-3-4h6',
  ];
  const metrics = [
    ['位咨询',12,'位预约',5],
    ['桌咨询',8,'桌预订',3],['位回复',6,'位预约',4],['份户型图',12,'户约量房',5],['条初诊咨询',9,'条问流程',6],
    ['组咨询',10,'组约试听',6],['位咨询',15,'位预约',9],['家索取清单',7,'家约谈',2],['次询价',24,'次到店',11],
  ];

  function showChart() {
    const [from,total,to,part] = metrics[industry];
    const graph = get('graph');
    graph.style.setProperty('--portion', (part/total)*360 + 'deg');
    const metric = (n,label) => `<div><b>${n}<small>${label[0]}</small></b>${label.slice(1)}</div>`;
    graph.innerHTML = `${metric(total,from)}<svg><use href="#arrow"/></svg>${metric(part,to)}<i></i>`;
  }

  function render() {
    const scene = scenes[industry];
    const role = team[step];
    get('outcome').textContent = outcome[industry];
    get('wbStore').textContent = `${scene[1]} · AI 经营工作台`;
    highlightTab('steps',step);

    // 更新步骤轨状态胶囊
    [...get('steps').children].forEach((btn, i) => {
      const badge = btn.querySelector('.step-status');
      const done = i < step;
      btn.dataset.done = String(done);
      if (badge) badge.textContent = done ? '已完成' : (i === step ? '查看中' : '待交接');
    });

    const split = scene[2].indexOf('，') + 1;
    const tail = document.createElement('span');
    tail.textContent = scene[2].slice(split);
    get('goal').replaceChildren(scene[2].slice(0,split),tail);
    paint(get('avatar'),role);
    get('author').textContent = roles[role][0];
    get('kind').textContent = ['推广草稿 · 待确认','顾客咨询 · 建议回复','经营复盘 · 示例数据'][step];
    get('channelBadge').textContent = channels[step];
    get('sketch').setAttribute('d',sketches[industry]);
    get('delivery').className = ['draft','conversation','report'][step];
    get('graph').hidden = step !== 2;
    if (step === 2) showChart();

    const [title,body,note] = scene[step+3];
    const [alternate,draft,reply] = variants[industry];
    get('subject').textContent = !step && revised[0] ? alternate : title;
    get('result').textContent = revised[step] ? [draft,reply][step] : body;
    get('note').textContent = note;
    get('revise').textContent = revised[step] ? '对照原稿' : ['换个写法','精简回复','重看演示'][step];
    get('next').textContent = step ? '看复盘结果 →' : '看顾客咨询 →';
    get('next').hidden = step === 2;
    get('toSearch').hidden = step !== 2;
    get('studio').dataset.example = [industry,step,Boolean(revised[step])].join('-');
  }

  function chooseIndustry(index) {
    industry = index;
    step = 0;
    revised.fill(false);
    render();
    updateSearch(get('geoBefore').getAttribute('aria-pressed') !== 'true');
    const active = get('people').querySelector('[aria-selected=true]');
    if (active === get('people-1')) showPerson(1);
    if (active === get('people-2')) showPerson(2);
  }
  buildTabs('industries',scenes.map(scene => scene[0]),chooseIndustry);
  buildTabs('steps',stages,i => { step = i; render(); });
  [...get('steps').children].forEach((button,i) => {
    const head = document.createElement('canvas');
    paint(head,team[i]);
    const textWrap = document.createElement('span');
    textWrap.className = 'step-text';
    const title = document.createElement('span');
    title.className = 'step-title';
    title.textContent = stages[i];
    const sub = document.createElement('small');
    sub.textContent = roles[team[i]][0];
    textWrap.append(title, sub);
    const status = document.createElement('span');
    status.className = 'step-status';
    button.replaceChildren(head, textWrap, status);
  });

  // 从经营对比进入演示时只切换任务，保留访客选过的行业与改写版本。
  get('start').onclick = () => get('steps-0').click();
  document.querySelectorAll('.day-task').forEach((link,index) => {
    link.onclick = () => get('steps').children[index].click();
  });
  get('revise').onclick = () => {
    if (step === 2) return chooseIndustry(industry);
    revised[step] = !revised[step];
    render();
  };
  get('next').onclick = () => {
    step++;
    render();
    if (step === 2) get('toSearch').focus({preventScroll:true});
  };

  function updateSearch(after) {
    const [question,before,afterText,...items] = search[industry];
    const name = scenes[industry][1].split(' · ')[0];
    get('geoCard').dataset.state = after ? 'after' : 'before';
    get('geoBefore').setAttribute('aria-pressed',String(!after));
    get('geoAfter').setAttribute('aria-pressed',String(after));
    get('geoBadge').textContent = after ? name : '未提及' + name;
    get('geoQuery').textContent = question;
    const answer = after ? afterText : before;
    get('geoSnippet').textContent = answer;
    get('geoChecks').replaceChildren(...items.map(label => {
      const li = document.createElement('li');
      li.textContent = label;
      li.setAttribute('aria-label',label + (after ? '已补齐' : '待核对'));
      return li;
    }));
  }
  get('geoBefore').onclick = () => updateSearch(false);
  get('geoAfter').onclick = () => updateSearch(true);
  chooseIndustry(0);
}
