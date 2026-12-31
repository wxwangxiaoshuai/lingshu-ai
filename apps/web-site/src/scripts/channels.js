export function initChannels() {
// 静态官网按实际任务分组。内容、评论、门店巡检分别依据共享协议和桌面执行器，不互相推断。
  const get = id => document.getElementById(id);
  const tasks = [
    ['全部渠道','8 个内容平台、3 个 AI 搜店引擎、4 个地图与点评入口，还有企业微信接待。'],
    ['内容发布','根据平台准备图文、文章或视频。你确认后，电脑助手使用已登录的账号提交。'],
    ['评论找客','从公开评论中找出有意向的顾客，拟好回复，由你决定是否发送。'],
    ['AI 搜店','用顾客的问法检验 AI 回答，看有没有提到你的店、哪些信息需要补齐。'],
    ['地图与点评','用地图查找附近商家，核对门店信息，查看公开评价。'],
    ['私域跟进','通过企业微信接待咨询，准备回复，提醒店员跟进有意向的顾客。'],
  ];
  // 字段为展示名、任务序号、能力说明、图标底色、图形。图标只用于本页导览。
  const channels = [
    ['小红书',[1,2],'发布图文笔记，查找热门内容，从评论中筛选意向顾客。','#f3284e',
      '<text x="24" y="30" font-size="12.8" letter-spacing="-.7">小红书</text>'],
    ['抖音',[1,2],'发布图文和短视频，跟踪作品表现，找出评论里的咨询。','#131b2d',
      '<path d="M28 10V30A7 7 0 1 1 21 23M28 10Q29 19 38 19" stroke="#ff476e" transform="translate(2 1)"/><path d="M28 10V30A7 7 0 1 1 21 23M28 10Q29 19 38 19" stroke="#36fff5" transform="translate(-2 -1)"/><path d="M28 10V30A7 7 0 1 1 21 23M28 10Q29 19 38 19"/>'],
    ['视频号',[1,2],'提交视频发布，查看自家作品表现，整理评论中的顾客需求。','#fd8b1c',
      '<path d="M20 24L28 16C40 4 49 28 30 33Q20 37 12 28C1 14 24 6 24 21V32C24 40 34 34 35 30" stroke-width="3.4"/>'],
    ['微信公众号',[1],'把门店内容整理成公众号文章，保存草稿，或在确认后群发。','#0eba70',
      '<path d="M22 29C16 34 8 31 9 24C9 16 19 14 27 21L33 26C40 31 44 20 36 17Q31 15 26 19M12 30C17 34 21 30 24 28L32 21" stroke-width="3.5"/>'],
    ['知乎',[1,2],'从热门问答找选题，撰写并发布文章，整理评论里的潜在需求。','#127fff',
      '<text x="24" y="33" font-size="26">知</text>'],
    ['百家号',[1],'把产品介绍和常见问题写成解说文章，存入草稿箱或确认发布。','#2861ef',
      '<text x="24" y="33" font-size="25">百</text>'],
    ['今日头条',[1],'把门店动态整理成图文，确认后发布，也可以先保存为草稿。','#f33b3e',
      '<g transform="rotate(-9 24 24)"><rect x="6" y="12" width="36" height="24" rx="3" fill="white" stroke="none"/><text x="24" y="29" style="fill:#e82f3b" font-size="15">头条</text></g>'],
    ['搜狐号',[1],'制作品牌文章和活动图文，先存草稿，核对后再发布。','#ffd534',
      '<text x="24" y="32" font-size="24" style="fill:#212b39">狐</text>'],
    ['豆包',[3],'查看顾客向豆包询问附近商家时，回答里有没有提到你的门店。','#32a3fc',
      '<path d="M12 29Q6 10 24 10T36 31Q30 38 20 35L12 39Z" fill="white" stroke="none"/><path d="M19 21v3m10-3v3m-9 4q4 4 8 0" stroke-width="2.6" stroke="#1687ee"/>'],
    ['DeepSeek',[3],'对照实际回答，核查门店的服务、地址和营业信息。','#3974ff',
      '<path d="M7 19Q15 26 25 19Q32 14 35 20Q37 14 42 13L39 22Q37 36 22 35Q10 34 7 19Z" fill="white" stroke="none"/><path d="M15 23Q18 32 27 31" stroke="#3974ff" stroke-width="2"/><circle cx="30" cy="22" r="1.7" stroke="none" fill="#3974ff"/>'],
    ['腾讯元宝',[3],'用同一句顾客提问查看腾讯元宝的推荐，找出未提及的门店信息。','#08b697',
      '<path d="M10 15Q16 8 24 18Q32 8 38 15Q43 21 37 31Q24 43 11 31Q5 21 10 15Z" fill="white" stroke="none"/><path d="M14 22Q24 36 34 22" stroke-width="4" stroke="#08b697"/>'],
    ['高德地图',[4],'按区域和行业查找附近商家，规划拜访路线，核对自家门店信息。','#1487ef',
      '<path d="M8 23L39 8L25 40L21 27Z" fill="white" stroke="none"/><path d="M21 27L39 8L25 40Z" fill="#82f5b4" stroke="none"/>'],
    ['百度地图',[4],'查找周边商家和地址，核对门店在地图上的位置和公开资料。','#307fea',
      '<path d="M4 34L18 22L29 37L44 30" stroke="#85e8b0" stroke-width="6"/><path d="M24 37Q3 10 24 9Q45 10 24 37Z" fill="#fc4959" stroke-width="2"/><circle cx="24" cy="19" r="4" fill="white" stroke="none"/>'],
    ['大众点评',[4],'只读查看门店公开评价，整理常见好评和顾客反复提到的问题。','#ff772f',
      '<g transform="rotate(-20 24 24)" stroke="none" fill="white"><ellipse cx="24" cy="29" rx="8" ry="10"/><ellipse cx="14" cy="16" rx="4" ry="5"/><ellipse cx="24" cy="12" rx="4" ry="5"/><ellipse cx="34" cy="16" rx="4" ry="5"/></g>'],
    ['抖音门店',[4],'核对抖音上的门店信息，读取公开评价，汇总顾客关注点。','#192836',
      '<path d="M12 21V36H36V21M10 20L14 11H34L38 20Q33 28 29 20Q24 28 19 20Q14 28 10 20Z" stroke-width="3"/><path d="M20 36V28H28V36" stroke="#4ff4e5" stroke-width="3"/>'],
    ['企业微信',[5],'接待顾客咨询，提供回复建议，按意向安排跟进，需要时可转人工。','#138cec',
      '<path d="M7 21Q8 9 23 9Q38 9 38 21Q38 33 22 33L12 37L13 30Q7 27 7 21" fill="white" stroke="none"/><path d="M24 29L29 34L41 21" stroke="#67ffae" stroke-width="5"/>'],
  ];
  get('reach').textContent = `${channels.length} 个渠道入口 · ${tasks.length - 1} 类经营任务`;
  const taskList = get('purposes');
  const platformList = get('destinations');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  let selected = 0;
  // 两排入口与同一枚品牌标记相连。连线独立于按钮，键盘和读屏顺序始终按数据排列。
  function buildNetwork() {
    const bridge = document.createElement('div');
    bridge.className = 'channel-links';
    bridge.setAttribute('aria-hidden','true');
    const wires = channels.map((_,i) => {
      const x = 50 + (i%8)*100;
      const end = i < 8 ? 4 : 176;
      const dy = i < 8 ? -1 : 1;
      const path = `M400 90 C${400+(x-400)*.5} ${90+dy*12} ${x} ${90+dy*9} ${x} ${end}`;
      return `<g><path d="${path}"/><path d="${path}" pathLength="1"/><circle cx="${x}" cy="${end}" r="3"/></g>`;
    });
    bridge.innerHTML = `<svg viewBox="0 0 800 180" preserveAspectRatio="none">${wires.join('')}</svg>
      <span><svg><use href="#cyj-mark"/></svg></span>`;
    platformList.before(bridge);
    return bridge.firstElementChild.children;
  }
  const wires = buildNetwork();
  function illuminate(platform = -1) {
    [...wires].forEach((wire,i) => {
      const active = platform < 0 ? channels[i][1].includes(selected) : i === platform;
      wire.classList.toggle('muted', !active && Boolean(selected || platform >= 0));
      wire.classList.toggle('lit', active);
      const pulse = wire.children[1];
      pulse.getAnimations?.().forEach(animation => animation.cancel());
      if (!active || reduce.matches || !wire.ownerSVGElement.clientWidth) return;
      pulse.animate?.([{strokeDashoffset:'.15',opacity:0},{opacity:1,offset:.22},
        {strokeDashoffset:'-1',opacity:.9}],{duration:480,delay:12*(i%8),easing:'ease-out'});
    });
  }
  function describe(name,description) {
    get('sourceName').textContent = name;
    get('capability').textContent = description;
    if (reduce.matches) return;
    const line = get('capability');
    line.getAnimations?.().forEach(animation => animation.cancel());
    line.animate?.([{opacity:.45,transform:'translateY(4px)'},{opacity:1,transform:'none'}],{duration:210,easing:'ease-out'});
  }
  function press(group,index) {
    [...group.children].forEach((item,i) => item.setAttribute('aria-pressed',String(i===index)));
  }
  // 稳定图标位置，方便在不同任务间对比。点选其他平台直接展示该平台，不要求先重置筛选。
  function chooseTask(index) {
    selected = index;
    press(taskList,index);
    press(platformList,-1);
    [...platformList.children].forEach((el,i) => {
      const match = !index || channels[i][1].includes(index);
      el.classList.toggle('quiet',!match);
      el.classList.toggle('supported',Boolean(index && match));
      el.setAttribute('aria-label',channels[i][0]+(index && match ? '，支持'+tasks[index][0] : ''));
      el.getAnimations?.().filter(a => a.id === 'highlight').forEach(a => a.cancel());
      if (index && match && !reduce.matches) {
        el.animate?.([{translate:'0 0'},{translate:'0 -4px'},{translate:'0 0'}],{duration:240,delay:10*(i%8),id:'highlight'});
      }
    });
    illuminate();
    const count = platformList.querySelectorAll('.supported').length;
    const title = index ? tasks[index][0]+' · 支持 '+count+' 个入口' : '渠道概览';
    describe(title,tasks[index][1]);
  }
  function choosePlatform(i) {
    const [name,groups,description] = channels[i];
    if (selected && !groups.includes(selected)) {
      chooseTask(0);
    }
    press(platformList,i);
    illuminate(i);
    describe(name,description);
  }
  function control(container,index,activate,label) {
    const button = document.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-controls','capability');
    button.textContent = label;
    button.onclick = () => activate(index);
    container.append(button);
    return button;
  }
  tasks.forEach(([label],i) => control(taskList,i,chooseTask,label));
  const engines = document.querySelector('.engines');
  channels.forEach(([name,groups,,color,icon],i) => {
    const button = control(platformList,i,choosePlatform,name);
    const mark = document.createElement('span');
    mark.style.setProperty('--badge',color);
    mark.innerHTML = '<svg viewBox="0 0 48 48" aria-hidden="true">'+icon+'</svg>';
    button.prepend(mark);
    // 搜店页直接复用渠道定义，避免同一能力在两处列出不同的平台。
    if (groups.includes(3)) {
      const item = document.createElement('li');
      item.append(mark.cloneNode(true),name);
      engines.append(item);
    }
  });
  // 可用方向键浏览同组入口，减少通过整列按钮时的按键次数。
  [taskList,platformList].forEach(container => {
    container.addEventListener('keydown',e => {
      const buttons = [...container.children];
      const i = buttons.indexOf(e.target);
      const perRow = buttons.filter(b => b.offsetTop === buttons[0].offsetTop).length;
      const moves = {ArrowRight:i+1,ArrowLeft:i-1,Home:0,End:buttons.length-1};
      if (perRow < buttons.length) Object.assign(moves,{ArrowUp:i-perRow,ArrowDown:i+perRow});
      if (!Object.hasOwn(moves,e.key) || i<0) return;
      e.preventDefault();
      const next = buttons[(moves[e.key]+buttons.length)%buttons.length];
      next.focus();
      next.click();
    });
  });
  chooseTask(0);
}
