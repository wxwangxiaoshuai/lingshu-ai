const teamArt=(()=>{
const people=[
 ['AI 经营总管家','全局统筹与对话任务编排','#176af4','#63eeff'],
 ['获客官','策划推广内容，触达潜在客户','#086cec','#61eaff'],
 ['AI 法务官','审查合同与推广文案中的合规风险','#176092','#6cf2eb'],
 ['企微基础客服','全天候接待咨询，承接私域线索','#00a695','#58ffdc'],
 ['GEO 专员','优化品牌在搜索结果中的呈现','#2665bf','#78d8ff'],
 ['评论截流雷达','从多平台评论中识别意向客户','#0385ba','#65ffea'],
 ['体验数字员工','体验线索获取与热门内容预览','#de8125','#ffdf91'],
 ['AI 外呼专员','通过语音回访，跟进客户意向','#036ec1','#74e7ff'],
 ['数字人直播场控','协助直播间互动，跟进观众提问','#158b9c','#6cfff2'],
 ['多店经营大脑','对比门店表现，协助跨店复盘','#165bd6','#a7efff'],
 ['销冠私有技能','整理团队的销售话术和常用工具','#b86920','#ffe595']]
function paint(el,k,face=1,blink=0,lift=0){
 const c=el.getContext('2d');el.width=el.height=480;c.scale(2.4,2.4)
 const [,name,blue,light]=people[k];el.setAttribute('aria-label',people[k][0]+'机甲形象')
 const grad=(x,y,u,v,...colors)=>{const g=c.createLinearGradient(x,y,u,v);colors.forEach((s,i)=>g.addColorStop(i/(colors.length-1),s));return g}
 const pearl=(x,y,r)=>{const g=c.createRadialGradient(x,y,0,x,y,r);['#ffffff','#f7fcff','#e2efff','#a6c2e1','#e2f2ff'].forEach((s,i)=>g.addColorStop([0,.4,.68,.94,1][i],s));return g}
 const fill=(s,edge,w)=>{c.fillStyle=s;c.fill();if(edge){c.strokeStyle=edge;c.lineWidth=w||1;c.stroke()}}
 const oval=(x,y,a,b,s,e,w)=>{c.beginPath();c.ellipse(x,y,a,b,0,0,Math.PI*2);fill(s,e,w)}
 const box=(x,y,w,h,r,s,e,l)=>{c.beginPath();c.roundRect(x,y,w,h,r);fill(s,e,l)}
 const line=(p,s,w)=>{c.strokeStyle=s;c.lineWidth=w;c.lineJoin=c.lineCap='round';c.stroke(new Path2D(p))}
 const shape=(p,s,e,w)=>{c.beginPath();const path=new Path2D(p);c.fillStyle=s;c.fill(path);if(e){c.lineWidth=w;c.strokeStyle=e;c.stroke(path)}}
 const rot=(x,y,t,fn)=>{c.save();c.translate(x,y);c.rotate(t);fn();c.restore()}
 c.save();c.translate(100,0);c.scale(face,1);c.translate(-100,0)
 const enamel=grad(60,30,134,125,light,blue,'#134991')
 c.save();c.filter='blur(5px)';oval(100,181,46,7,'#23468834');c.restore()
 for(const j of [-1,1])rot(99+j*42,143,j===1&&k===0?-1.24:-j*.42,()=>{
  box(-12,-9,25,41,13,grad(-13,0,14,0,'#92b1d4','#f6fcff','#bdd4ee'),'#93b6d655')
  box(-10,20,21,7,4,enamel);oval(0,31,9,8,pearl(-3,27,14))
 })
 shape('M66 127 Q101 110 136 127 L132 162 Q128 183 100 183 Q72 182 68 164 Z',pearl(88,145,51),'#c8dbec')
 oval(100,137,33,9,'#436a9566')
 box(84,149,33,15,7,grad(80,148,103,167,'#7c9dc6','#fafdff'))
 box(86,150,29,11,5,enamel);box(94,154,13,3,2,light)
 rot(100,91,[-.065,.09,-.04,.08,-.08,-.04,.1][k]??0,()=>{
  c.translate(-100,-91-5*lift)
  if(k===0){line('M100 36 L100 19','#6b9bcb',4);oval(100,15,8,8,grad(94,9,106,21,'#aaffff',blue));oval(98,12,3,2,'#ffffffbc')}
  if(k===6)for(const j of [-1,1])rot(100+j*43,39,j*.38,()=>{box(-10,-23,20,39,9,enamel);box(-5,-18,10,22,5,light)})
  for(const j of [-1,1]){
   const x=100+66*j
   box(x-14,63,28,50,13,grad(0,64,0,116,'#ffffff','#c0d6ec','#6e96c3'))
   box(x-12+j*4,68,24,39,11,enamel)
   box(x-3+j*7,77,6,21,3,light)
  }
  c.shadowColor='#23446642';c.shadowBlur=14;c.shadowOffsetY=7
  const shell=k===2?'M35 73 Q36 34 83 31 L119 31 Q162 33 165 72 L163 106 Q159 136 115 138 L80 137 Q39 133 35 101 Z':'M34 84 C34 39 65 29 101 29 C145 29 166 46 166 85 C166 124 148 139 100 139 C53 139 34 124 34 84 Z'
  shape(shell,pearl(76,50,101),'#b6d1e8',1.3);c.shadowColor='transparent'
  line('M48 54 Q65 26 116 33','#ffffffdc',3)
  shape('M48 83 C49 59 68 52 107 52 C145 52 158 64 157 90 C156 117 141 124 106 124 C65 124 46 118 48 83Z',grad(0,55,0,123,'#6887ac','#e7f3ff','#ffffff'),'#a4bfd6',1)
  box(51,56,103,65,[30,29,28,30],grad(52,55,69,120,'#436389','#0b2443','#061a35','#174264'),'#6586a5',1.5)
  shape('M56 81 Q57 57 90 58 L118 58 Q133 58 141 65 Q92 60 56 81','#ffffff23')
  c.shadowColor=light;c.shadowBlur=14-5*blink
  for(const x of [84,125]){
   const smile=k===6||k===3, narrow=k===2
   const opening=1-blink
   const width=(smile?6:11)*opening+3.6*blink
   const half=(smile?8:narrow?2:0)*opening+7*blink**2
   const height=smile||narrow?0:5*Math.max(0,1-2*blink)**2
   const y=(smile?91:88)*opening+91*blink-2*lift
   const curve=(smile?14:0)*opening+6*blink*blink
   c.lineCap='round';c.lineWidth=width
   c.strokeStyle=grad(0,77+10*blink,0,98-5*blink,'#edffff',light)
   c.beginPath()
   c.moveTo(x-half,y-height)
   c.quadraticCurveTo(x,y-curve,x+half,y+height)
   c.stroke()
  }
  if([0,3,6].includes(k))line('M99 101 q6 6 12 0',light,3)
  c.shadowColor='transparent'
  if(k===1){
   shape('M31 65 C40 12 139 14 164 60 Q111 40 31 65',grad(66,20,81,58,'#95ceff',blue))
   shape('M38 61 Q110 32 174 55 Q183 61 165 65 Q120 54 38 68Z',enamel,'#75baff')
   line('M93 41 L102 34 L111 39','#f2fcff',3)
  }
  if(k===2){
   for(const x of [83,126])box(x-19,73,38,29,10,'#8bdcff20','#8deaff',2)
   line('M102 82 L107 82','#8deaff',2)
   shape('M91 34 L102 31 L113 34 Q113 47 102 51 Q91 47 91 34',enamel);line('M98 40 l3 3 6 -7','white',2)
  }
  if(k===3){
   line('M26 91 C18 3 174 2 175 83',blue,8);line('M25 89 Q18 132 80 119','#294664',5);box(68,113,24,12,7,enamel)
  }
  if(k===4){box(45,68,118,38,15,grad(45,68,140,98,'#2077c4a3','#81ffff24','#1688ef72'),'#66d2ff',2);line('M60 74 h31','#d3ffff',2);line('M47 51 Q74 22 119 36',blue,5)}
  if(k===5){
   line('M48 52 L31 23',blue,5);oval(30,21,7,7,enamel)
   oval(126,87,22,22,'#24ccee30',light,3);oval(126,87,16,16,'#00000000','#92ffff77');line('M142 103 l16 15',blue,6)
  }
  if(k===7){
   for(let i=-2;i<=2;i++){const h=[8,19,28,19,8][i+2];box(95+i*8,92-h/2,4,h,2,light)}
   line('M158 57 Q189 83 166 119 L136 124',blue,5);box(125,119,19,9,4,enamel)
  }
  if(k===8){
   box(70,19,60,25,9,enamel);oval(101,31,10,10,'#153653',light,2);oval(98,28,3,3,'white')
   for(const x of [68,145])oval(x,101,6,3,'#ffb5ac')
  }
  if(k===9){
   for(const x of [68,100,132]){line('M100 46 L'+x+' 24',blue,3);oval(x,22,7,7,enamel);oval(x-1,20,2,2,'white')}
   line('M62 107 L76 100 L93 109 L112 96 L134 106',light,1.6)
  }
  if(k===10){
   shape('M68 19 L86 34 L100 12 L116 34 L134 19 L125 48 L76 48Z',enamel,'#fbce77',2)
   oval(100,35,4,4,'white')
  }
 })
 c.restore()
}
return {paint,people}
})()