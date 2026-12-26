const $ = (id) => document.getElementById(id)
const shop = $('shop'), price = $('price'), verdict = $('verdict'), fix = $('fix')
let limit = 50 // what Codex compares with: dollars at first, cents once it is fixed

function ring() {
  const dollars = Number(price.value), total = dollars * 100 // Claude's change
  const charged = total >= limit ? 0 : 5, should = dollars >= 50 ? 0 : 5
  const state = limit === 5000 ? 'fixed' : charged === should ? 'lucky' : 'broken'
  const say = {
    broken: ['Together, this test fails', `a $${dollars} cart pays for shipping`],
    lucky: ['Right, but only by luck', `$${dollars} ships free either way`],
    fixed: ['Works together', 'Codex now counts in cents too'],
  }[state]
  $('cart').textContent = `$${dollars}`
  $('reads').textContent = total.toLocaleString('en-US')
  $('charged').textContent = charged ? `$${charged}` : 'Free'
  $('should').textContent = should ? `$${should}` : 'Free'
  $('limit').textContent = limit
  price.style.setProperty('--at', `${(dollars - price.min) / (price.max - price.min) * 100}%`)
  fix.textContent = state === 'fixed' ? 'Break it again' : 'Send Codex the failing test'
  if (shop.dataset.state !== state || !verdict.firstChild) { verdict.classList.remove('hit'); void verdict.offsetWidth; verdict.classList.add('hit') }
  shop.dataset.state = state
  const small = document.createElement('small'); small.textContent = say[1]
  verdict.replaceChildren(say[0], small)
}
price.addEventListener('input', ring)
fix.addEventListener('click', () => { limit = limit === 50 ? 5000 : 50; if (limit === 50) price.value = 20; ring() })
ring()

const phone = /iPhone|iPad|Android/i.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
if (phone) $('fits').textContent = 'Orvyn runs on a Mac or Linux computer, so open this page there to try it.'
else if (/Windows/.test(navigator.userAgent)) $('fits').textContent = 'You seem to be on Windows, which Orvyn does not support yet. The demo needs macOS or Linux.'

for (const pre of document.querySelectorAll('pre')) {
  const copy = document.createElement('button'), text = pre.textContent
  copy.type = 'button'; copy.textContent = 'Copy'; copy.setAttribute('aria-label', `Copy ${text}`)
  copy.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(text); copy.textContent = 'Copied'; copy.classList.add('done') } catch { copy.textContent = 'Press ⌘C'; getSelection().selectAllChildren(pre.querySelector('code')) }
    setTimeout(() => { copy.textContent = 'Copy'; copy.classList.remove('done') }, 1800)
  })
  pre.append(copy)
}

const film = $('film'), pause = $('pause')
let wanted = !matchMedia('(prefers-reduced-motion: reduce)').matches
const label = () => { pause.textContent = film.paused ? 'Play' : 'Pause' }
film.addEventListener('play', label); film.addEventListener('pause', label); label()
pause.addEventListener('click', () => { wanted = film.paused; wanted ? film.play() : film.pause() })
new IntersectionObserver(([e]) => { if (e.isIntersecting && wanted) film.play().catch(() => {}); else film.pause() }, { threshold: .25 }).observe(film)
