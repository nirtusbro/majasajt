// Home page: click a discipline to filter the work.
// Without JavaScript the links simply jump to the full work grid.
(() => {
  const nav = document.querySelector('.disciplines');
  if (!nav) return;

  const root = document.documentElement;
  const grid = document.querySelector('.grid');
  const tiles = [...grid.querySelectorAll('.tile')];
  const bar = document.querySelector('.filter-bar');
  const label = bar.querySelector('span');
  const links = [...nav.querySelectorAll('a')];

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

  links.forEach((link) => link.addEventListener('click', () => filter(link)));
  bar.querySelector('button').addEventListener('click', () => { filter(null); links[0].focus({ preventScroll: true }); });
})();
