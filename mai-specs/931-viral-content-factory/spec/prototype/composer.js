(() => {
  const bar = byId('feed-bar'), link = byId('feed-input'), copy = byId('feed-copy');
  const picker = byId('feed-files'), add = byId('add-media'), grid = byId('media-grid');
  const mixed = byId('mixed'), error = byId('feed-error'), expand = bar.querySelector('.expand-copy');
  const dialog = byId('feed-dialog');
  const launch = byId('open-feed');
  launch.onclick = () => {
    message();
    dialog.showModal();
    byId('feed-body').scrollTop = 0;
    (mixed.hidden ? link : copy).focus({preventScroll:true});
  };
  byId('close-feed').onclick = byId('cancel-feed').onclick = () => dialog.close();
  dialog.onclose = () => {
    bar.classList.remove('dragging');
    if (editor.hidden) launch.focus({preventScroll:true});
  };
  const photos = [];
  const count = () => Array.from(copy.value).length;
  function message(text = '') {
    error.textContent = text;
    error.hidden = !text;
    if (text) error.scrollIntoView({block:'nearest'});
  }
  function switchInput(isMixed) {
    byId('feed-body').scrollTop = 0;
    link.hidden = isMixed;
    mixed.hidden = byId('file-note').hidden = !isMixed;
    byId('feed-body').classList.toggle('mixed', isMixed);
    byId('feed-hint').textContent = isMixed ? '图片和文字可单独使用，也可一起提交' : '支持抖音 / 小红书 / 视频号 / 头条分享链接';
    for (const btn of bar.querySelectorAll('.chip')) {
      const active = isMixed === (btn.id === 'chip-img');
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active);
    }
    message();
  }
  byId('chip-img').onclick = () => switchInput(true);
  byId('chip-link').onclick = () => switchInput(false);
  add.onclick = () => picker.click();
  expand.onclick = () => {
    const big = mixed.classList.toggle('expanded');
    expand.textContent = big ? '收起编辑' : '展开编辑';
    expand.setAttribute('aria-expanded', big);
    copy.focus({preventScroll:true});
  };
  copy.oninput = () => {
    const size = count();
    byId('copy-size').textContent = size.toLocaleString('en-US') + ' / 5,000';
    byId('copy-size').classList.toggle('over', size > 5000);
    copy.setAttribute('aria-invalid', size > 5000);
    message(size > 5000 ? '正文超出 ' + (size - 5000) + ' 字，请精简后再拆解。' : '');
  };
  link.oninput = () => message();
  function render() {
    grid.querySelectorAll('figure').forEach(el => el.remove());
    photos.forEach((item, index) => {
      const figure = document.createElement('figure');
      const label = '第 ' + (index + 1) + ' 张图片';
      figure.innerHTML = '<button class="view-shot"><img alt="" width="120" height="75"></button><button class="remove-shot">×</button>';
      const [view, remove] = figure.querySelectorAll('button');
      figure.querySelector('img').src = item.url;
      view.setAttribute('aria-label','预览' + label);
      remove.setAttribute('aria-label','移除' + label);
      view.onclick = () => {
        showPanel(label,'<img class="large-shot" alt="参考图片预览">');
        pop.querySelector('img').src = item.url;
      };
      remove.onclick = () => {
        photos.splice(index,1);
        URL.revokeObjectURL(item.url);
        render();
        message();
        (grid.querySelectorAll('.remove-shot')[index] || add).focus();
      };
      grid.insertBefore(figure,add);
    });
    add.hidden = photos.length === 6;
    byId('media-count').textContent = photos.length + ' / 6';
  }
  // 文件选择、拖放和剪贴板统一校验，保留此前已选的图片。
  function attach(files) {
    if (!files.length) return;
    switchInput(true);
    if (files.length + photos.length > 6) return message('最多 6 张，本次未添加。请减少图片数量后重试。');
    if (files.some(f => !['image/jpeg','image/png','image/webp'].includes(f.type) || f.size > 10485760 || !f.size))
      return message('本次未添加。请选择不超过 10 MB 的 JPG、PNG 或 WebP 图片。');
    files.forEach(file => photos.push({url:URL.createObjectURL(file)}));
    render();
  }
  picker.onchange = () => { attach([...picker.files]); picker.value = ''; };
  dialog.addEventListener('paste', e => {
    const files = [...e.clipboardData.files];
    if (files.length) attach(files);
    else if (e.target === link && /[\r\n]/.test(e.clipboardData.getData('text/plain')) && !link.value && !copy.value) {
      const value = e.clipboardData.getData('text/plain');
      if (/https?:\/\//.test(value)) return;
      e.preventDefault();
      switchInput(true);
      copy.value = value;
      copy.oninput();
      copy.focus();
    }
  });
  bar.ondragover = e => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    bar.classList.add('dragging');
    if (mixed.hidden) switchInput(true);
  };
  bar.ondragleave = e => { if (!bar.contains(e.relatedTarget)) bar.classList.remove('dragging'); };
  bar.ondrop = e => {
    bar.classList.remove('dragging');
    if (!e.dataTransfer.files.length) return;
    e.preventDefault();
    attach([...e.dataTransfer.files]);
  };
  byId('btn-feed-go').onclick = () => {
    if (mixed.hidden && !link.value.trim()) {
      link.focus();
      return message('请先粘贴链接，或切换到「图文 / 口播」添加内容。');
    }
    if (!mixed.hidden && !photos.length && !copy.value.trim()) {
      copy.focus();
      return message('请添加参考图片，或输入正文、口播稿。');
    }
    if (!mixed.hidden && count() > 5000) { copy.focus(); return copy.oninput(); }
    message();
    if (['zero', 'cold'].includes(mode)) return message('积分不足，请充值后再试。已保留本次输入。');
    if (mode === 'operator' && mixed.hidden) return message('示例链接受限，请改用图文或口播稿。');
    dialog.close();
    if (mixed.hidden) return startWork(0, 'video');
    if (photos.length) return startWork(1, 'image');
    startWork(2, 'script');
  };
})();
