/*
 * Four panels upstream linux-dash does not have: threshold alerts, the listening
 * ports, disk throughput, and a five-minute CPU/memory trend. They live outside the Angular app on purpose — the
 * dashboard itself is the untouched upstream bundle, and these cards read the
 * backend's own `/api/live` route.
 */
(function () {
  var REFRESH_MS = 4000

  function el(tag, className, text) {
    var node = document.createElement(tag)
    if (className) node.className = className
    if (text !== undefined) node.textContent = text
    return node
  }

  function card(id, title, hint) {
    var section = el('section', 'ldx-card')
    section.setAttribute('role', 'region')
    section.setAttribute('aria-labelledby', id)
    var head = el('div', 'ldx-head')
    var heading = el('h2', 'ldx-title', title)
    heading.id = id
    head.appendChild(heading)
    var status = el('span', 'ldx-status', hint || '')
    head.appendChild(status)
    section.appendChild(head)
    var body = el('div', 'ldx-body')
    section.appendChild(body)
    return { section: section, body: body, status: status }
  }

  function table(headers, rows, caption) {
    var wrapper = el('div', 'ldx-table-wrap')
    var node = el('table', 'ldx-table')
    if (caption) node.setAttribute('aria-label', caption)
    var thead = el('thead')
    var headRow = el('tr')
    headers.forEach(function (name) {
      var th = el('th', null, name)
      th.setAttribute('scope', 'col')
      headRow.appendChild(th)
    })
    thead.appendChild(headRow)
    node.appendChild(thead)
    var tbody = el('tbody')
    rows.forEach(function (cells) {
      var tr = el('tr')
      cells.forEach(function (cell) {
        tr.appendChild(el('td', null, cell))
      })
      tbody.appendChild(tr)
    })
    node.appendChild(tbody)
    wrapper.appendChild(node)
    return wrapper
  }

  function empty(text) {
    return el('p', 'ldx-empty', text)
  }

  var root = el('section', 'ldx-strip')
  root.id = 'ld-extras'
  root.setAttribute('aria-label', 'Live checks added by this app')

  var alertsCard = card('ldx-alerts-title', 'Health Checks', 'memory, load, disk')
  var portsCard = card('ldx-ports-title', 'Listening Ports', 'ss -ltnp')
  var ioCard = card('ldx-io-title', 'Disk Throughput', 'read / write')
  var trendCard = card('ldx-trend-title', 'Trend', 'last 5 minutes')
  var trendBody = el('div', 'ldx-trend')

  function spark(label) {
    var row = el('div', 'ldx-trend-row')
    row.appendChild(el('span', 'ldx-trend-label', label))
    var canvas = el('canvas', 'ldx-spark')
    canvas.setAttribute('role', 'img')
    canvas.setAttribute('aria-label', label + ' over the last five minutes')
    var value = el('span', 'ldx-trend-value', '—')
    row.appendChild(canvas)
    row.appendChild(value)
    trendBody.appendChild(row)
    return { canvas: canvas, value: value }
  }

  var cpuSpark = spark('CPU')
  var memSpark = spark('Memory')
  trendCard.body.appendChild(trendBody)

  var alertsLive = el('div', 'ldx-alerts')
  alertsLive.setAttribute('aria-live', 'polite')
  alertsCard.body.appendChild(alertsLive)

  root.appendChild(alertsCard.section)
  root.appendChild(portsCard.section)
  root.appendChild(ioCard.section)
  root.appendChild(trendCard.section)

  var started = false
  var timer = null

  var HISTORY = 75
  var history = { cpu: [], mem: [] }

  function drawSpark(target, points, colour) {
    var canvas = target.canvas
    var ratio = window.devicePixelRatio || 1
    var width = canvas.clientWidth || 240
    var height = 34
    canvas.width = Math.round(width * ratio)
    canvas.height = Math.round(height * ratio)
    var ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    ctx.clearRect(0, 0, width, height)
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.08)'
    ctx.beginPath()
    ctx.moveTo(0, height - 0.5)
    ctx.lineTo(width, height - 0.5)
    ctx.stroke()
    if (points.length < 2) return
    var step = width / (HISTORY - 1)
    var offset = (HISTORY - points.length) * step
    ctx.beginPath()
    points.forEach(function (value, index) {
      var x = offset + index * step
      var y = height - (Math.max(0, Math.min(100, value)) / 100) * (height - 2) - 1
      if (index === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    })
    ctx.strokeStyle = colour
    ctx.lineWidth = 1.4
    ctx.stroke()
  }

  function levelText(level) {
    if (level === 'critical') return 'Critical'
    if (level === 'warn') return 'Warning'
    return 'All clear'
  }

  function render(payload) {
    // Alerts
    alertsLive.textContent = ''
    var report = payload.alerts || { level: 'ok', items: [] }
    var headline = el('p', 'ldx-level ldx-level-' + report.level, levelText(report.level))
    alertsLive.appendChild(headline)
    var list = el('ul', 'ldx-list')
    ;(report.items || []).forEach(function (item) {
      var li = el('li', 'ldx-item ldx-item-' + item.level)
      li.appendChild(el('span', 'ldx-item-label', item.label))
      li.appendChild(el('span', 'ldx-item-value', item.value))
      li.appendChild(el('span', 'ldx-item-detail', item.detail))
      list.appendChild(li)
    })
    alertsLive.appendChild(list)
    if (!report.items || !report.items.length) {
      alertsLive.appendChild(empty('No readings from /proc on this system.'))
    }
    alertsCard.status.textContent = report.checked ? report.checked + ' checks' : ''

    // Ports
    portsCard.body.textContent = ''
    var ports = payload.ports || []
    if (ports.length) {
      portsCard.body.appendChild(
        table(
          ['Port', 'Bind', 'Process', 'PID'],
          ports.map(function (row) {
            return [String(row.port), row.address, row.process || '—', row.pid || '—']
          }),
          'Listening TCP ports',
        ),
      )
    } else {
      portsCard.body.appendChild(empty('No listening TCP sockets.'))
    }
    portsCard.status.textContent = ports.length ? ports.length + ' open' : ''

    // Disk io
    ioCard.body.textContent = ''
    var io = payload.io || []
    if (io.length) {
      ioCard.body.appendChild(
        table(
          ['Device', 'Read', 'Write'],
          io.map(function (row) {
            return [row.device, row.read, row.write]
          }),
          'Disk throughput per device',
        ),
      )
    } else {
      ioCard.body.appendChild(empty('Collecting a second sample…'))
    }
    ioCard.status.textContent = io.length ? io.length + ' disks' : ''

    // Trend
    var sample = payload.sample || {}
    var cpu = Number(sample.cpu)
    var mem = Number(sample.mem)
    if (Number.isFinite(cpu) && Number.isFinite(mem)) {
      history.cpu.push(cpu)
      history.mem.push(mem)
      while (history.cpu.length > HISTORY) history.cpu.shift()
      while (history.mem.length > HISTORY) history.mem.shift()
      cpuSpark.value.textContent = cpu + ' %'
      memSpark.value.textContent = mem + ' %'
      trendCard.status.textContent =
        history.cpu.length < HISTORY ? history.cpu.length * (REFRESH_MS / 1000) + 's of 5 min' : '5 min'
    }
    drawSpark(cpuSpark, history.cpu, '#31c1a4')
    drawSpark(memSpark, history.mem, '#4a90d9')
  }

  function refresh() {
    fetch('/api/live', { cache: 'no-store' })
      .then(function (response) {
        if (!response.ok) throw new Error('HTTP ' + response.status)
        return response.json()
      })
      .then(function (payload) {
        render(payload)
      })
      .catch(function (error) {
        alertsCard.status.textContent = 'unavailable: ' + error.message
      })
  }

  function start() {
    if (started) return
    started = true
    var host = document.getElementById('plugins') || document.body
    host.parentNode.insertBefore(root, host.nextSibling)
    refresh()
    timer = setInterval(function () {
      if (document.hidden) return
      refresh()
    }, REFRESH_MS)
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) refresh()
    })
  }

  // The Angular view renders into #plugins, so the strip has to wait for it.
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start)
  } else {
    start()
  }
})()
