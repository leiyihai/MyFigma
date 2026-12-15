// Toolbar buttons become tabs only while the settings panel is expanded.
// Shared controls are moved, not cloned, so quick actions and panels use one value.
(function () {
  var el = function (id) { return document.getElementById(id); };
  var buttons = Array.from(el('tool-tabs').querySelectorAll('button'));
  var panels = ['panel-matting', 'panel-split', 'panel-crop', 'panel-invert', 'panel-outline'].map(el);
  var tools = window.ImageMattingQuickTools;
  var selected = 'quick-white-bg';
  var recent = null;
  var expanded = false;
  var pending = false;
  var lastHeight = null;
  var resizeRequested = false;

  function helperNeeded() {
    return selected === 'quick-smart' ||
      (selected === 'quick-split' && el('split-mode-white').getAttribute('aria-pressed') !== 'true') ||
      !el('helper-recovery').hidden;
  }

  function extraSummary() {
    var enabled = el('split-output-skill').getAttribute('aria-pressed') === 'true';
    var shape = ['square', 'circle', 'rounded'].find(function (name) {
      return el('split-shape-' + name).getAttribute('aria-pressed') === 'true';
    });
    var labels = { square: '方形', circle: '圆形', rounded: '圆角' };
    var text = enabled ? '技能裁切 · ' + labels[shape] : '技能裁切';
    if (el('split-settings-summary').textContent !== text) el('split-settings-summary').textContent = text;
    var trim = el('trim-transparent').checked ? '裁透明边' : '保留原尺寸';
    if (el('effect-summary').textContent !== trim) el('effect-summary').textContent = trim;
  }

  function syncContext() {
    var hidden = !helperNeeded();
    if (el('helper-panel').hidden !== hidden) el('helper-panel').hidden = hidden;
    extraSummary();
    document.querySelectorAll('.source-name, .source-size').forEach(function (node) {
      if (node.title !== node.textContent) node.title = node.textContent;
    });
  }

  function contentHeight() {
    var height = el('quick-bar').getBoundingClientRect().height +
      el('quick-status-bar').getBoundingClientRect().height;
    Array.from(el('app-scroll').children).forEach(function (node) {
      var box = node.getBoundingClientRect();
      if (!box.height) return;
      var style = getComputedStyle(node);
      height += box.height + parseFloat(style.marginTop) + parseFloat(style.marginBottom);
    });
    height += 20; // Scroll area padding.
    ['helper-recovery', 'status'].forEach(function (id) {
      var node = el(id);
      if (node.hidden) return;
      var style = getComputedStyle(node);
      height += node.getBoundingClientRect().height + parseFloat(style.marginTop) + parseFloat(style.marginBottom);
    });
    return Math.max(200, Math.min(624, Math.ceil(height)));
  }

  function scheduleLayout(allowResize) {
    if (allowResize === true) resizeRequested = true;
    if (pending) return;
    pending = true;
    requestAnimationFrame(function () {
      pending = false;
      syncContext();
      var mayResize = resizeRequested || lastHeight === null;
      resizeRequested = false;
      var main = window.ImageMattingPanel;
      if (!expanded || !main.isExpanded() || !el('editor').hidden) return;
      // Text replacements (progress, errors, counts) scroll inside the existing viewport.
      if (!mayResize) return;
      var height = contentHeight();
      if (height === lastHeight) return;
      lastHeight = height;
      parent.postMessage({ pluginMessage: { type: 'panel-resize', height: height } }, '*');
    });
  }

  function renderTabs() {
    el('quick-bar').setAttribute('role', expanded ? 'group' : 'toolbar');
    if (expanded) {
      el('quick-bar').removeAttribute('aria-orientation');
      el('tool-tabs').setAttribute('role', 'tablist');
      el('tool-tabs').setAttribute('aria-label', '图片工具');
    } else {
      el('quick-bar').setAttribute('aria-orientation', 'horizontal');
      el('tool-tabs').removeAttribute('role');
      el('tool-tabs').removeAttribute('aria-label');
    }
    buttons.forEach(function (button) {
      if (expanded) {
        button.setAttribute('role', 'tab');
        button.setAttribute('aria-selected', button.id === selected ? 'true' : 'false');
        button.setAttribute('aria-controls', tools.tabOf(button.id));
        button.tabIndex = button.id === selected ? 0 : -1;
        button.removeAttribute('aria-disabled');
        button.removeAttribute('aria-pressed');
      } else {
        button.removeAttribute('role');
        button.removeAttribute('aria-selected');
        button.removeAttribute('aria-controls');
        button.tabIndex = 0;
      }
    });
  }

  function select(id, focus) {
    var button = buttons.find(function (entry) { return entry.id === id; });
    if (!button) return;
    if (selected !== id) el('status').hidden = true;
    selected = id;
    document.body.dataset.panelTool = id;
    var panelId = tools.tabOf(id);
    panels.forEach(function (panel) { panel.hidden = panel.id !== panelId; });
    el(panelId).setAttribute('aria-labelledby', id);
    // Keep trim and effect-mode controls single-source while placing common controls first.
    var primaryTrim = id === 'quick-white-bg' || id === 'quick-smart';
    el(primaryTrim ? 'trim-main' : 'matting-more').appendChild(el('trim-row'));
    el('effect-mode-main').appendChild(el('effect-mode-row'));
    renderTabs();
    syncContext();
    if (window.ImageMattingPanel) window.ImageMattingPanel.navigationChanged();
    if (id === 'quick-crop' && window.ImageMattingCropPanel) window.ImageMattingCropPanel.activate();
    if (focus) button.focus();
    scheduleLayout(true);
  }

  buttons.forEach(function (button) {
    button.addEventListener('keydown', function (event) {
      if (!expanded || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      var index = buttons.indexOf(button);
      if (event.key === 'Home') index = 0;
      else if (event.key === 'End') index = buttons.length - 1;
      else index = (index + (event.key === 'ArrowRight' ? 1 : buttons.length - 1)) % buttons.length;
      select(buttons[index].id, true);
    });
  });

  window.ImageMattingTools = {
    select: select,
    selected: function () { return selected; },
    note: function (id) { if (tools.tabOf(id)) recent = id; },
    recent: function () { return recent; },
    expanded: function (value) {
      expanded = value;
      lastHeight = null;
      renderTabs();
      scheduleLayout();
    },
    layout: scheduleLayout
  };

  new MutationObserver(function (records) {
    var structureChanged = records.some(function (record) {
      return record.type === 'attributes' &&
        record.oldValue !== record.target.getAttribute(record.attributeName);
    });
    scheduleLayout(structureChanged);
  }).observe(el('panel-body'), {
    childList: true, subtree: true, characterData: true,
    attributes: true, attributeOldValue: true,
    attributeFilter: ['hidden', 'open', 'aria-expanded', 'aria-pressed']
  });
  el('panel-body').addEventListener('input', function () { scheduleLayout(true); });
  el('panel-body').addEventListener('change', function () { scheduleLayout(true); });
  el('panel-body').addEventListener('toggle', function () { scheduleLayout(true); }, true);
  window.addEventListener('resize', scheduleLayout);
  select(selected, false);
})();
