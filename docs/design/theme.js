;(()=>{
 const tone=new URLSearchParams(location.search).get('tone')
 const apply=value=>document.documentElement.dataset.tone=value==='classic'?'classic':'bright'
 apply(tone)
 addEventListener('message',e=>{if(e.source===parent&&e.data?.theme)apply(e.data.theme)})
})()
