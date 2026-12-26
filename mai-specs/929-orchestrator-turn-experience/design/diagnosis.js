const samples=['华阳附近适合剪短发的店','华阳细软发烫发哪家好','成都华阳哪里可以做头皮护理','华阳哪家理发店可以预约','双流哪里适合做自然卷','华阳发根蓬松烫推荐','华阳烫发前需要预约吗','华阳细软发造型推荐']
const hit=n=>n===0||n===3
let sample=1
function diagnosis(){
 const plot=samples.map((q,n)=>'<button aria-label="'+q+'，'+(hit(n)?'已提及':'未提及')+'" aria-pressed="'+(sample===n)+'" class="'+(hit(n)?'hit':'')+'" data-sample="'+n+'">0'+(n+1)+'</button>').join('')
 return '<div class="instrument"><div class="measure"><div><small>品牌提及率</small><div class="numeral">25<span>%</span></div><small>本次首诊　/　8 条有效回答</small></div><div><div class="flex scaleNote"><i class="marker"></i>提及 2 条<i class="marker miss"></i>未提及 6 条</div><div class="plot">'+plot+'</div><small>选择任一回答，核对下方记录</small></div></div><div class="flex evidence"><small>0'+(sample+1)+'</small><div class="grow"><b>'+samples[sample]+'</b><p>'+(hit(sample)?'回答中出现了「飞扬美发」。':'这条回答没有出现「飞扬美发」。')+'</p></div><small>'+(hit(sample)?'已提及':'未提及')+'</small></div></div><p>建议先写一篇<strong>细软发烫发指南</strong>，把发质评估、卷度选择和日常打理讲清楚。起草后你可以先审阅。</p>'
}
