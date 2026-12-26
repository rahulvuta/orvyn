const $ = (id) => document.getElementById(id)
const still = matchMedia('(prefers-reduced-motion: reduce)').matches

// The break. Claude's total is in cents. Codex compares it with dollars until it is fixed.
const shop = $('shop'), price = $('price'), fix = $('fix')
let limit = 50
function ring() {
  const dollars = Number(price.value), total = dollars * 100
  const charged = total >= limit ? 0 : 5, should = dollars >= 50 ? 0 : 5
  const state = limit === 5000 ? 'fixed' : charged === should ? 'lucky' : 'broken'
  $('cart').textContent = `$${dollars}`
  $('reads').textContent = total.toLocaleString('en-US')
  $('limit').textContent = limit.toLocaleString('en-US')
  $('answer').textContent = charged ? `It isn’t, so shipping costs $${charged}.` : 'It is, so shipping is free.'
  $('verdict').textContent = { broken: `It should cost $${should}.`, lucky: 'That is right, but only by luck.', fixed: 'And that is right.' }[state]
  fix.textContent = state === 'fixed' ? 'Break it again' : 'Send Codex the failing test'
  price.parentElement.style.setProperty('--at', (dollars - price.min) / (price.max - price.min))
  shop.dataset.state = state
}
price.addEventListener('input', ring)
fix.addEventListener('click', () => { limit = limit === 50 ? 5000 : 50; if (limit === 50) price.value = 20; ring() })
ring()

const phone = /iPhone|iPad|Android/i.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
if (phone) $('fits').textContent = 'It runs on a Mac or Linux computer, so open this page there to try it.'
else if (/Windows/.test(navigator.userAgent)) $('fits').textContent = 'You seem to be on Windows, which Orvyn does not support yet.'

for (const cmd of document.querySelectorAll('.cmd')) {
  const say = cmd.querySelector('span')
  cmd.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(cmd.dataset.copy); say.textContent = 'Copied'; cmd.classList.add('done') } catch { say.textContent = 'Press ⌘C'; getSelection().selectAllChildren(cmd.querySelector('code')) }
    setTimeout(() => { say.textContent = 'Copy'; cmd.classList.remove('done') }, 1600)
  })
}

// Every film plays while it is on screen, unless the visitor paused it.
const film = $('film'), scene = $('scene')
if (still) scene.after(film)
for (const box of document.querySelectorAll('[data-film]')) {
  const video = box.querySelector('video'), button = document.createElement('button')
  let wanted = !still
  const label = () => { button.textContent = video.paused ? 'Play' : 'Pause' }
  button.className = 'play'; button.type = 'button'; label(); box.append(button)
  video.addEventListener('play', label); video.addEventListener('pause', label)
  button.addEventListener('click', () => { wanted = video.paused; wanted ? video.play() : video.pause() })
  new IntersectionObserver(([e]) => { e.isIntersecting && wanted ? video.play().catch(() => {}) : video.pause() }, { threshold: .2 }).observe(video)
}

if (still) { film.classList.add('open') } else {
  new Lenis({ autoRaf: true, lerp: .085, anchors: true })

  const ink = $('ink'), end = $('end'), reels = [...document.querySelectorAll('.reel')]
  const said = ink.textContent
  ink.setAttribute('aria-label', said)
  ink.replaceChildren(...said.split(' ').flatMap((w) => { const s = document.createElement('span'); s.textContent = w; s.ariaHidden = 'true'; return [s, ' '] }))
  const words = [...ink.querySelectorAll('span')]

  const clamp = (n) => Math.min(1, Math.max(0, n))
  const ease = (n) => n < .5 ? 4 * n ** 3 : 1 - (2 - 2 * n) ** 3 / 2
  let due = false
  function draw() {
    due = false
    const high = innerHeight, at = (el) => el.getBoundingClientRect()
    const tops = reels.map((r) => at(r).top), line = at(ink), last = at(end).top
    const p = ease(clamp(-at(scene).top / (high * 1.1)))
    scene.style.setProperty('--p', p)
    // The wide view of the film is over quickly, so it starts just before the view moves in.
    if (p > .03 && !film.classList.contains('open')) film.querySelector('video').currentTime = 1.5
    film.classList.toggle('open', p > .03)
    scene.classList.toggle('gone', p > .97)
    reels.forEach((r, i) => {
      r.style.setProperty('--in', 1 - (1 - clamp(1 - tops[i] / high)) ** 2)
      r.style.setProperty('--under', i + 1 < reels.length ? clamp(1 - tops[i + 1] / high) : 0)
    })
    const lit = clamp((high * .85 - line.top) / (high * .35 + line.height)) * words.length
    words.forEach((w, i) => w.style.setProperty('--lit', clamp(lit - i)))
    end.style.setProperty('--join', 1 - (1 - clamp((high * .95 - last) / (high * .8))) ** 3)
  }
  const ask = () => { if (!due) { due = true; requestAnimationFrame(draw) } }
  addEventListener('scroll', ask, { passive: true }); addEventListener('resize', ask); draw()
}
