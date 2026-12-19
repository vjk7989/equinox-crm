(function () {
  'use strict'
  var LABEL = { done: 'Done', 'in-testing': 'In testing', blocked: 'Blocked', planned: 'Planned', live: 'Live' }
  var ORDER = ['done', 'in-testing', 'blocked', 'planned']
  var app = document.getElementById('app')

  // Builds DOM with textContent only, so all data text is escaped.
  function h(tag, attrs) {
    var e = document.createElement(tag)
    if (attrs) for (var k in attrs) { if (k === 'class') e.className = attrs[k]; else e.setAttribute(k, attrs[k]) }
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i]
      if (c == null || c === false) continue
      e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c)
    }
    return e
  }
  function get(f) {
    return fetch('data/' + f, { cache: 'no-cache' }).then(function (r) {
      if (!r.ok) throw new Error(f + ' ' + r.status)
      return r.json()
    })
  }
  function counts(items) {
    var c = { done: 0, 'in-testing': 0, blocked: 0, planned: 0, total: items.length }
    items.forEach(function (i) { c[i.status]++ })
    return c
  }
  function bar(c) {
    var b = h('div', { class: 'bar-p', role: 'img', 'aria-label': c.done + ' of ' + c.total + ' done' })
    ORDER.forEach(function (s) { if (c[s]) { var i = h('i', { class: 's-' + s }); i.style.width = (c[s] / c.total * 100) + '%'; b.appendChild(i) } })
    return b
  }
  function pill(s) { return h('span', { class: 'pill ' + s }, LABEL[s] || s) }
  function pct(n, t) { return t ? Math.round(n / t * 100) + '%' : '0%' }
  function fmtDate(d) { return new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) }

  function itemRow(i) {
    var info = h('div', null, h('div', { class: 't' }, i.title), i.detail ? h('div', { class: 'd' }, i.detail) : null,
      i.status === 'blocked' ? h('div', { class: 'n' }, 'Needed from you: ' + i.needed) : null)
    var tag = i.status === 'planned' && i.phase ? LABEL.planned + ' · ' + i.phase : null
    var p = pill(i.status); if (tag) p.textContent = tag
    return h('div', { class: 'row' }, info, p)
  }

  function overview(cl) {
    var all = []; cl.sections.forEach(function (s) { all = all.concat(s.items) })
    var c = counts(all)
    var when = new Date(cl.updated).toLocaleString('en-IN', { dateStyle: 'long', timeStyle: 'short' })
    var legend = h('div', { class: 'legend' })
    ORDER.forEach(function (s) { var i = h('i', { class: 's-' + s }); legend.appendChild(h('span', null, i, LABEL[s])) })
    var tiles = h('div', { class: 'bento' },
      h('div', { class: 'tile d' }, h('b', null, String(c.done)), h('span', null, 'Done (live)')),
      h('div', { class: 'tile t' }, h('b', null, String(c['in-testing'])), h('span', null, 'In testing')),
      h('div', { class: 'tile b' }, h('b', null, String(c.blocked)), h('span', null, 'Blocked, waiting on you')),
      h('div', { class: 'tile p' }, h('b', null, String(c.planned)), h('span', null, 'Planned')),
      h('div', { class: 'tile wide' }, h('h2', null, 'Overall progress: ' + pct(c.done, c.total) + ' live'),
        bar(c), legend, h('p', { class: 'mut', style: 'margin:10px 0 0;font-size:13px' }, c.done + ' of ' + c.total + ' items done. Last updated ' + when + '.')))
    var secs = h('div', { class: 'tile wide', style: 'grid-column:auto' }, h('h2', null, 'By section'))
    cl.sections.forEach(function (s) {
      var sc = counts(s.items)
      secs.appendChild(h('div', { class: 'secrow' }, h('a', { href: 'checklist.html#' + encodeURIComponent(s.id), style: 'color:inherit;text-decoration:none' }, s.title), bar(sc), h('em', null, sc.done + '/' + sc.total)))
    })
    app.replaceChildren(h('h1', null, 'Build progress'), h('p', { class: 'sub' }, 'Where the Sterlitee CRM build stands, and what we need from you.'), tiles, secs)
  }

  function checklist(cl) {
    var filter = 'all', q = ''
    var list = h('div')
    var chips = h('div', { class: 'chips' })
    var search = h('input', { type: 'search', placeholder: 'Search the checklist', 'aria-label': 'Search' })
    function render() {
      list.replaceChildren()
      var n = 0
      cl.sections.forEach(function (s) {
        var items = s.items.filter(function (i) {
          return (filter === 'all' || i.status === filter) &&
            (!q || (i.title + ' ' + (i.detail || '') + ' ' + (i.needed || '')).toLowerCase().indexOf(q) >= 0)
        })
        if (!items.length) return
        n += items.length
        var sec = h('section', { class: 'sec', id: s.id }, h('h2', null, s.title, h('small', null, items.length + ' item' + (items.length === 1 ? '' : 's'))))
        items.forEach(function (i) { sec.appendChild(itemRow(i)) })
        list.appendChild(sec)
      })
      if (!n) list.appendChild(h('div', { class: 'empty' }, 'Nothing matches.'))
    }
    var all = []; cl.sections.forEach(function (s) { all = all.concat(s.items) })
    var c = counts(all)
    ;[['all', 'All (' + c.total + ')']].concat(ORDER.map(function (s) { return [s, LABEL[s] + ' (' + c[s] + ')'] })).forEach(function (f) {
      var b = h('button', { class: 'chip' + (f[0] === filter ? ' on' : ''), type: 'button' }, f[1])
      b.addEventListener('click', function () {
        filter = f[0]
        Array.prototype.forEach.call(chips.children, function (x) { x.classList.remove('on') })
        b.classList.add('on'); render()
      })
      chips.appendChild(b)
    })
    search.addEventListener('input', function () { q = search.value.trim().toLowerCase(); render() })
    app.replaceChildren(h('h1', null, 'Checklist'), h('p', { class: 'sub' }, 'Every item in the Option A scope, with its current status.'), chips, search, list)
    render()
    if (location.hash) { var t = document.getElementById(decodeURIComponent(location.hash.slice(1))); if (t) t.scrollIntoView() }
  }

  function blockers(bl, cl) {
    var title = {}; cl.sections.forEach(function (s) { s.items.forEach(function (i) { title[i.id] = i.title }) })
    var cards = h('div', { class: 'cards' })
    bl.blockers.forEach(function (b) {
      var u = h('ul'); (b.unblocksText || []).forEach(function (t) { u.appendChild(h('li', null, t)) })
      var card = h('div', { class: 'card' }, h('h2', null, b.title), h('p', null, b.needed))
      if (/^https:\/\//.test(b.link || '')) card.appendChild(h('p', null, h('a', { href: b.link, rel: 'noopener' }, b.link)))
      card.appendChild(h('h3', null, 'This unblocks')); card.appendChild(u)
      var ids = (b.items || []).filter(function (x) { return title[x] })
      if (ids.length) {
        var u2 = h('ul'); ids.forEach(function (x) { u2.appendChild(h('li', null, title[x])) })
        card.appendChild(h('h3', null, 'Checklist items')); card.appendChild(u2)
      }
      cards.appendChild(card)
    })
    app.replaceChildren(h('h1', null, 'Blockers'), h('p', { class: 'sub' }, bl.blockers.length + ' things we are waiting on from you.'), cards)
  }

  function today(up) {
    var days = up.slice().sort(function (a, b) { return a.date < b.date ? 1 : -1 })
    var cur = days[0] && days[0].date
    var head = h('div'), body = h('div')
    function render() {
      var d = days.filter(function (x) { return x.date === cur })[0]
      head.replaceChildren()
      var sel = h('select', { 'aria-label': 'Choose a day' })
      days.forEach(function (x) { var o = h('option', { value: x.date }, fmtDate(x.date)); if (x.date === cur) o.selected = true; sel.appendChild(o) })
      sel.addEventListener('change', function () { cur = sel.value; render() })
      head.appendChild(sel)
      body.replaceChildren()
      if (!d) { body.appendChild(h('div', { class: 'empty' }, 'No updates yet.')); return }
      var sec = h('section', { class: 'sec' }, h('h2', null, fmtDate(d.date), h('small', null, d.items.length + ' items')))
      d.items.forEach(function (i) { sec.appendChild(h('div', { class: 'row' }, h('div', null, h('div', { class: 't' }, i.title), h('div', { class: 'd' }, i.area)), pill(i.status))) })
      body.appendChild(sec)
    }
    app.replaceChildren(h('h1', null, 'Today'), h('p', { class: 'sub' }, 'What was completed on the chosen day. Pick an earlier day from the list.'), head, body)
    render()
  }

  var page = document.body.getAttribute('data-page')
  Array.prototype.forEach.call(document.querySelectorAll('nav a'), function (a) { if (a.getAttribute('data-n') === page) a.classList.add('on') })
  var need = page === 'today' ? ['updates.json'] : page === 'blockers' ? ['blockers.json', 'checklist.json'] : ['checklist.json']
  Promise.all(need.map(get)).then(function (r) {
    if (page === 'today') today(r[0]); else if (page === 'blockers') blockers(r[0], r[1]); else if (page === 'checklist') checklist(r[0]); else overview(r[0])
  }).catch(function () { app.replaceChildren(h('p', { class: 'empty' }, 'Could not load the data. Please refresh.')) })
})()
