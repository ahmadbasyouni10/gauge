function gallery({ entries, labels, extras, images }) {
  const $ = selector => document.querySelector(selector)
  const set = (selector, text) => { $(selector).textContent = text }
  function node(tag, text) {
    const el = document.createElement(tag)
    el.textContent = text
    return el
  }

  const kinds = { shot: 'Direct', shared: 'Shared', na: 'N/A' }
  const kind = state => state.shot ? 'shot' : state.shared ? 'shared' : 'na'
  const views = new Map()
  const states = Object.keys(labels)
  const route = (screen, key) => screen.id + '/' + key
  const extraRoute = extra => 'extra/' + extra.file
  const initial = route(entries[0], 'first')
  const fileName = state => state.shot || state.shared
  const radios = new Map()
  let current, searchExtras

  for (const screen of entries) {
    for (const key of states) views.set(route(screen, key), { screen, key })
  }
  for (const extra of extras) {
    const screen = entries.find(entry => entry.id === extra.id)
    views.set(extraRoute(extra), { screen, extra })
  }

  // Fragments are opaque lookup keys. Nothing from the address bar is used
  // as a file path, HTML or a selector.
  function go(target) {
    location.hash = target
  }
  function change(key) {
    go(route(current.screen, key))
  }
  for (const key of states) {
    const label = node('label', '')
    const radio = document.createElement('input')
    radio.type = 'radio'
    radio.name = 'state'
    radio.value = key
    radio.addEventListener('change', () => change(key))
    const status = node('span', '')
    label.append(radio, node('span', labels[key]), status)
    $('#states').append(label)
    const option = new Option('', key)
    $('#picker').add(option)
    radios.set(key, { label, radio, status, option })
  }
  const placeholder = new Option('Choose a state', '')
  placeholder.disabled = true
  $('#picker').prepend(placeholder)
  $('#picker').onchange = event => change(event.target.value)

  function showImage(file, title, type) {
    const stage = $('#stage')
    stage.replaceChildren()
    $('figure').hidden = !file
    $('#zoom').hidden = !file
    $('#zoom').disabled = true
    if (!file) return
    const { width, height, modified, profile } = images[file]
    const simulated = profile || ['simulation','tuning-380','tuning-1220'].includes(file)
    const origin = (simulated ? 'Developer simulation' : 'Test data') + ' · Edge test build'
    set('#origin', origin)
    $('time').dateTime = modified
    set('time', 'PNG modified ' + modified.slice(0, 19).replace('T', ' ') + ' UTC')

    $('#stage').classList.toggle('portrait', height > width)
    const image = new Image(width, height)
    image.alt = [current.screen.name, title, type, origin].join(' · ')
    if (current.key) image.setAttribute('aria-describedby', 'note')
    image.onload = () => {
      if (image.parentNode !== stage) return
      if (image.naturalWidth !== width || image.naturalHeight !== height) return image.onerror()
      $('#zoom').disabled = false
    }
    image.onerror = () => {
      if (image.parentNode !== stage) return
      $('#zoom').hidden = true
      const error = node('p', 'Image unavailable. Keep the original captures folder beside index.html.')
      error.setAttribute('role', 'alert')
      stage.replaceChildren(error)
    }
    stage.append(image)
    image.src = 'captures/' + file + '.png'
    $('#zoom').onclick = () => {
      set('#fullTitle', [current.screen.name, title, type].join(' · '))
      set('#fullOrigin', [origin, width + ' × ' + height + ' px', file + '.png', $('time').textContent].join(' · '))
      const pane = $('.pixels')
      pane.replaceChildren(image.cloneNode())
      $('#full').showModal()
      pane.scrollTo(0, 0)
    }
  }

  function render() {
    for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close()
    current = views.get(location.hash.slice(1) || initial)
    $('main').hidden = !current
    $('.invalid').hidden = !!current
    if (!current) {
      $('#stage').replaceChildren()
      document.title = 'View unavailable · Gauge'
      $('#home').focus()
      return
    }
    const { screen, key, extra } = current
    const state = screen.states[key]
    const title = extra ? extra.title : labels[key]
    const type = extra ? 'Extra capture' : kinds[kind(state)]
    const note = extra ? '' : state.na || state.note
    const file = extra ? extra.file : fileName(state)
    document.title = [screen.name, title, 'Gauge review'].join(' · ')
    const [name, part] = screen.name.split(' · ')
    set('#screen', name)
    $('#screen').ariaLabel = screen.name
    if (part) $('#screen').append(node('span', part))
    set('#job', screen.job)
    set('#source', screen.source)
    set('#freshness', screen.freshness)
    set('#title', title)
    set('#kind', state?.na ? 'Not applicable' : type)
    set('#note', state?.shared ? 'Related view only. ' + note : note)
    $('#note').hidden = !note
    $('.review').dataset.kind = extra ? 'extra' : kind(state)
    for (const [id, { radio, status, label, option }] of radios) {
      const mode = kind(screen.states[id])
      label.dataset.kind = mode
      radio.checked = key === id
      status.textContent = kinds[mode]
      option.textContent = labels[id] + ' · ' + kinds[mode]
    }
    $('#picker').value = key ?? ''

    const list = extra ? extras : entries
    const index = list.indexOf(extra || screen)
    const noun = extra ? 'Extra capture' : 'Screen'
    set('#position', (extra ? 'Extra' : 'Screen') + ' ' + (index + 1) + ' of ' + list.length)
    for (const [direction, step] of [['Previous', -1], ['Next', 1]]) {
      const button = $('#' + direction.toLowerCase())
      const item = list[(index + step + list.length) % list.length]
      button.title = button.ariaLabel = direction + ' ' + noun.toLowerCase()
      button.onclick = () => go(extra ? extraRoute(item) : route(item, key))
    }
    showImage(file, title, type)
    set('#announcement', [screen.name, title, type, $('#note').textContent, file && $('#origin').textContent]
      .filter(Boolean).join('. '))
  }

  // Use native links in the picker so each result can also open in a new tab.
  const results = $('#results')
  const filter = $('#filter')
  function matches() {
    const term = filter.value.trim().toLowerCase()
    const fragment = document.createDocumentFragment()
    function result(target, name, description, file = '') {
      if (term && !(name + ' ' + description + ' ' + file).toLowerCase().includes(term)) return
      const link = node('a', name)
      link.href = '#' + target
      if (views.get(target) === current) link.setAttribute('aria-current', 'page')
      link.append(node('span', description))
      const row = node('li', '')
      row.append(link)
      fragment.append(row)
    }
    if (searchExtras) {
      for (const extra of extras) {
        const target = extraRoute(extra)
        result(target, extra.title, views.get(target).screen.name, extra.file + '.png')
      }
    } else {
      for (const screen of entries) {
        result(route(screen, current?.key || 'first'), screen.name, screen.job, screen.id)
        if (!term) continue
        for (const key of states) {
          const state = screen.states[key]
          const caption = labels[key] + ' · ' + kinds[kind(state)]
          const file = fileName(state)
          const target = route(screen, key)
          const match = [caption, file && file + '.png', target, screen.name + ' ' + labels[key]]
          if (match.some(value => value?.toLowerCase().includes(term)) &&
              !screen.name.toLowerCase().includes(term) && !screen.id.includes(term)) {
            result(target, screen.name + ' · ' + caption, state.note || state.na, match.join(' '))
          }
        }
      }
    }
    const count = fragment.childElementCount
    set('#matches', count ? count + (count === 1 ? ' match' : ' matches') : 'No matches. Try a shorter search.')
    results.replaceChildren(fragment)
    results.scrollTop = 0
  }
  function search(more) {
    searchExtras = more
    set('#searchTitle', more ? 'Extra captures' : 'Find a screen')
    filter.value = ''
    filter.placeholder = filter.ariaLabel = more ? 'Filter by screen, caption or file' : 'Filter by screen, state or file'
    matches()
    $('#search').showModal()
  }
  filter.oninput = matches
  filter.onkeydown = event => {
    if (event.isComposing) return
    if (event.key === 'Escape') $('#search').close()
    if (event.key === 'Enter') results.querySelector('a')?.click()
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      results.querySelector('a')?.focus()
    }
  }
  results.onkeydown = event => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
    event.preventDefault()
    const row = event.target.closest('li')
    if (event.key === 'ArrowUp') (row.previousElementSibling?.firstElementChild || filter).focus()
    else row.nextElementSibling?.firstElementChild.focus()
  }
  results.onclick = event => {
    const link = event.target.closest('a')
    if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    $('#search').close()
    go(link.hash)
  }
  $('#find').onclick = () => search(false)
  $('#extra').onclick = () => search(true)
  $('#help').onclick = () => $('#about').showModal()
  $('#home').onclick = () => go(initial)
  $('#full').onclose = () => $('.pixels').replaceChildren()
  for (const button of document.querySelectorAll('[data-close]')) {
    button.onclick = () => button.closest('dialog').close()
  }
  window.addEventListener('hashchange', render)
  render()
}
