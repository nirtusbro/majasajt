// Home page: hover a discipline to preview it, click it to filter the work.
// Without JavaScript the links simply jump to the full work grid.
(() => {
  const nav = document.querySelector('.disciplines');
  if (!nav) return;

  const root = document.documentElement;
  const card = document.querySelector('.id-card');
  const shots = document.querySelector('.shots');
  const grid = document.querySelector('.grid');
  const tiles = [...grid.querySelectorAll('.tile')];
  const bar = document.querySelector('.filter-bar');
  const label = bar.querySelector('span');
  const links = [...nav.querySelectorAll('a')];
  let peeking = null;

  const peek = (link) => {
    if (peeking === link) return;
    peeking = link;
    card.hidden = !!link;
    shots.hidden = !link;
    shots.replaceChildren(...(link ? link.dataset.shots.split(' ') : []).map((name) => {
      const img = new Image();
      img.alt = '';
      img.src = `img/${name}-800.webp`;
      return img;
    }));
  };

  const filter = (link) => {
    const key = link && link.dataset.filter;
    let count = 0;
    tiles.forEach((tile) => {
      tile.hidden = !!key && tile.dataset.discipline !== key;
      if (!tile.hidden) count += 1;
    });
    root.classList.toggle('is-filtered', !!key);
    grid.classList.toggle('single', count === 1);
    links.forEach((l) => l === link ? l.setAttribute('aria-current', 'true') : l.removeAttribute('aria-current'));
    bar.hidden = !key;
    label.textContent = key ? link.textContent : '';
  };

  // Fetch a discipline's preview images only once the pointer nears the row.
  nav.addEventListener('pointerenter', (e) => {
    if (e.pointerType !== 'mouse') return;
    links.forEach((l) => l.dataset.shots.split(' ').forEach((n) => { new Image().src = `img/${n}-800.webp`; }));
  }, { once: true });

  links.forEach((link) => {
    link.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') peek(link); });
    link.addEventListener('focus', () => { if (link.matches(':focus-visible')) peek(link); });
    link.addEventListener('click', () => { peek(null); filter(link); });
  });
  nav.addEventListener('pointerleave', () => peek(null));
  nav.addEventListener('focusout', (e) => { if (!nav.contains(e.relatedTarget)) peek(null); });
  bar.querySelector('button').addEventListener('click', () => { filter(null); links[0].focus({ preventScroll: true }); peek(null); });
})();
