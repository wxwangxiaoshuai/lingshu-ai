// 仅在配价评审入口增强原有列表和弹窗，原画廊仍使用原样式。
if (new URLSearchParams(location.search).get('review') === 'rate') {
  const css = document.createElement('link')
  css.rel = 'stylesheet'
  css.href = 'gateway-rate-review.css'
  document.head.append(css)
  let savedId = null
  const visible = () => all('#page tbody tr:not([hidden])')
  const isList = () => ['unpriced','models'].includes(s)
  const priceButton = i => $('#page [data-go="price:'+i+'"]')
  const originalRender = render
  const originalFilter = filterRows
  const originalSave = saveExample

  function summary(i) {
    const v = priced.get(i)?.vals
    if (!v) return kindOf(i)<2?'采购 ¥2 入 / ¥8 出 · 每百万词元':'按量计费'
    if (v.strategy==='平台承担') return '平台承担 · 商家不扣点'
    if (v.points) return v.points+' 点 / '+(v.unit||unitsByType[kindOf(i)])
    if (v.fixedIn) return '每百万输入 '+v.fixedIn+' 点'
    return '成本加价 '+v.multiple+' 倍'
  }
  function updateList() {
    if (!isList() || !$('#pricing')) return
    const due = $('#pricing').selectedIndex===1
    const count = visible().length
    const empty = $('#page .scroll + .zero')
    if (empty && !count) {
      empty.innerHTML = due && !dueCount()
        ? '所有模型均已配价。'+b('models','查看全部模型')
        : '当前筛选下没有模型。'+b(due?'unpriced':'models','清除筛选')
    }
    const notice = $('#rate-result')
    if (!notice) return
    notice.hidden = savedId===null
    if (savedId===null) return
    notice.replaceChildren()
    const text = document.createElement('span')
    text.textContent = '✓ '+models[savedId]+' 已生效 · '+summary(savedId)
    notice.append(text)
    if (due && count) notice.insertAdjacentHTML('beforeend',b('next-rate','下一项（剩 '+count+'）'))
    notice.insertAdjacentHTML('beforeend',b('price:'+savedId,'查看配置')+b('dismiss-rate','收起'))
  }
  function decorateList() {
    if (!isList()) return
    const panel = $('#page table')?.closest('.panel')
    if (!panel) return
    panel.classList.add('rate-list')
    panel.insertAdjacentHTML('beforebegin','<div id="rate-result" role="status" hidden></div>')
    for (const [i,name] of models.entries()) {
      const action = priceButton(i)
      if (!action) continue
      const cells = action.closest('tr').cells
      action.textContent = pending(i)?'去配价':'改价'
      action.setAttribute('aria-label',action.textContent+' · '+name)
      if (pending(i)) action.classList.add('rate-action')
      const detail = cells[3].querySelector('small')
      if (detail) detail.textContent=summary(i)
    }
    updateList()
  }
  function decorateForm() {
    const form = $('dialog .pricingGrid')
    if (s!=='price' || !form) return
    const unit = unitsByType[kindOf(mi)]
    form.classList.add('rate-edit')
    const head = form.querySelector('.setup h2')
    const title = dlg.querySelector('.dock h2')
    title.textContent = (pending(mi)?'配置单价':'修改单价')+' · '+models[mi]
    head.textContent = providers[owner[mi]]+' / '+types[kindOf(mi)]
    const cost = form.elements.cost
    if (!cost.disabled) {
      cost.parentNode.firstChild.textContent='采购总价（元）'
      cost.closest('.fields').classList.add('purchase-fields')
      form.elements.unit.parentNode.firstChild.textContent='计费单位'
      form.elements.unit.maxLength=12
      form.elements.basis.parentNode.firstChild.textContent='这笔价格包含多少'+unit
      form.elements.qty.parentNode.firstChild.textContent='样本用量（'+unit+'）'
      cost.placeholder='例如 10'
      form.elements.basis.placeholder='例如 100'
    }
    form.querySelector('.sim h2').textContent='毛利试算'
    form.querySelector('.report').textContent=pending(mi)?'填写采购成本后，可试算商家扣点和毛利。':'调整参数后，可重新试算毛利。'
    if (!pending(mi)) {
      const previous = document.createElement('div')
      previous.className='previous-rate'
      previous.textContent='当前生效 · '+summary(mi)
      form.querySelector('.setup').prepend(previous)
    }
    const first = form.querySelector('input:enabled:required:not([readonly])[type=number]')
    if (pending(mi)) first?.focus({preventScroll:true})
    updateHint()
  }
  function updateHint() {
    const form = $('dialog .rate-edit')
    if (!form) return
    const {cost,basis,unit,points}=form.elements
    if (cost.disabled) return
    const label = unit.value.trim()||unitsByType[kindOf(mi)]
    basis.parentNode.firstChild.textContent='这笔价格包含多少'+label
    form.elements.qty.parentNode.firstChild.textContent='样本用量（'+label+'）'
    if (!points.disabled) points.parentNode.firstChild.textContent='每'+label+'扣除的能量点'
    const hint=form.querySelector('.basis')
    if (!cost.value) hint.textContent='例如：100 '+label+' 共 10 元，上方分别填 10 和 100。'
    else if (!basis.validity.valid || !cost.validity.valid) hint.textContent='请检查采购总价和数量，数量应为正整数。'
    else hint.textContent='折合每'+label+'约 ¥'+(Number(cost.value)/Number(basis.value)).toLocaleString('zh-CN',{maximumSignificantDigits:8})
    if (cost.value && cost.validity.valid && !points.disabled && points.validity.valid && !basis.disabled && basis.validity.valid) {
      hint.textContent+='　·　用满 '+basis.value+' '+label+' 扣 '+(BigInt(Number(points.value))*BigInt(Number(basis.value)))+' 点（折扣前）'
    }
  }
  filterRows = function() {originalFilter();updateList()}
  saveExample = function(form,id) {
    originalSave(form,id)
    // 原表格拼接 HTML，先转义自定义单位。
    const entry=priced.get(id)
    entry.label=entry.label.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
    if (s==='price' && ['models','unpriced'].includes(origin)) savedId=id
  }
  window.onhashchange = render = function() {
    originalRender()
    if (isList()) decorateList()
    else if (s==='price') decorateForm()
    else savedId=null
  }
  document.addEventListener('input',updateHint)
  document.addEventListener('click',event=>{
    const key=event.target.closest('[data-go]')?.dataset.go
    if (!['dismiss-rate','next-rate'].includes(key)) return
    event.stopPropagation()
    if (key==='next-rate') visible()[0]?.querySelector('[data-go^="price:"]')?.click()
    else {savedId=null;updateList();$('#pricing').focus()}
  },true)
  decorateList()
  decorateForm()
}
