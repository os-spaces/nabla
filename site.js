// Nabla home page, without a library.
//
// In a window wide and high enough, and unless the person asked for reduced motion, the scroll
// position drives the page: the hero and the workbench are held in place while they play (the
// class `scrub` on <html>, see site.css), and everything that moves follows the scroll position
// with a little lag. Otherwise the page stays as it is written, and the lenses and workspaces
// switch on a click. A command is copied with the button next to it.
(() => {
  'use strict';

  const page = document.documentElement;
  const one = (sel) => document.querySelector(sel);
  const all = (sel) => Array.from(document.querySelectorAll(sel));
  const still = window.matchMedia('(prefers-reduced-motion: reduce)');

  const clamp = (t) => Math.max(0, Math.min(1, t));
  const seg = (p, a, b) => clamp((p - a) / (b - a));
  const ease = (t) => t * t * (3 - 2 * t);

  const hero = one('.hero'), pics = one('.hero-pics'), pic = all('.hero-pic'), copy = one('.hero-copy');
  const shade = one('.hero-shade'), lens = all('.lens'), say = one('.say');
  const bench = one('.bench'), win = one('.bench-window'), shot = all('.bench-shot'), item = all('.bench-item');
  const meshRow = one('.mesh-row'), slice = one('.mesh-slice'), volume = one('.mesh-volume');
  const planBox = one('.plan-box'), planLine = all('.plan-line'), roadList = one('.road-list'), roadRow = all('.road-row');
  const rise = all('.rise');

  // The hero while it is held, as a share of its way: when each lens fades in, and where it is
  // shown alone (a click on a lens scrolls there).
  const CUTS = [[0.08, 0.22], [0.44, 0.52], [0.62, 0.7], [0.8, 0.88]];
  const SHOWN = [0.32, 0.57, 0.75, 0.94];

  let live = false, wait = 0, now = null, words = [], sentence = '';
  const styled = new Set();
  const put = (node, prop, value) => {
    node.style[prop] = value;
    styled.add(node);
  };
  const mark = (nodes, at) => nodes.forEach((n, i) => n.classList.toggle('on', i === at));

  // how far a held part has played: 0 when it reaches the top, 1 when it lets go
  const held = (node) => {
    const r = node.getBoundingClientRect();
    return clamp(-r.top / Math.max(1, r.height - window.innerHeight));
  };
  // how far a part has come in: 0 with its top at `from` of the window height, 1 at `to`
  const enter = (node, from, to) => {
    const vh = window.innerHeight;
    return clamp((vh * from - node.getBoundingClientRect().top) / (vh * (from - to)));
  };
  const stagger = (nodes, p, spread, dx, dy) => nodes.forEach((node, i) => {
    const o = ease(seg(p, i / (nodes.length + spread), (i + spread) / (nodes.length + spread)));
    put(node, 'opacity', (0.12 + 0.88 * o).toFixed(3));
    put(node, 'transform', `translate(${((1 - o) * dx).toFixed(1)}px, ${((1 - o) * dy).toFixed(1)}px)`);
  });

  function frame() {
    const aim = {
      hero: held(hero), bench: held(bench), benchIn: enter(bench, 1, 0.12), say: enter(say, 0.86, 0.3),
      mesh: enter(meshRow, 0.95, 0.2), plan: enter(planBox, 0.9, 0.35), road: enter(roadList, 0.92, 0.3),
    };
    rise.forEach((node, i) => {
      aim[`rise${i}`] = enter(node.parentElement, 1, 0.7);
    });
    // follow the scroll position with a little lag, so a wheel step reads as one motion
    if (!now) now = { ...aim };
    let moving = false;
    for (const k of Object.keys(aim)) {
      const d = aim[k] - now[k];
      if (Math.abs(d) > 0.0006) {
        now[k] += d * 0.14;
        moving = true;
      } else now[k] = aim[k];
    }

    // hero: the bare wing first, then the flow through each lens
    const h = now.hero;
    put(pics, 'transform', `scale(${(1.08 - 0.08 * ease(h)).toFixed(4)})`);
    pic.forEach((node, i) => put(node, 'opacity', ease(seg(h, CUTS[i][0], CUTS[i][1])).toFixed(3)));
    const gone = ease(seg(h, 0.26, 0.4));
    put(copy, 'opacity', (1 - gone).toFixed(3));
    put(copy, 'transform', `translateY(${(-70 * gone).toFixed(1)}px)`);
    put(copy, 'visibility', gone > 0.98 ? 'hidden' : 'visible');
    put(shade, 'opacity', (1 - 0.7 * gone).toFixed(3));
    mark(lens, h < 0.08 ? -1 : h < 0.48 ? 0 : h < 0.66 ? 1 : h < 0.84 ? 2 : 3);

    // the statement: word after word
    words.forEach((node, i) => {
      const o = seg(now.say, i / (words.length + 6), (i + 6) / (words.length + 6));
      node.style.opacity = (0.22 + 0.78 * o).toFixed(3);
    });

    // workbench: the window tilts up, then steps through the workspaces
    const inn = ease(now.benchIn);
    put(win, 'transform', `rotateX(${((1 - inn) * 18).toFixed(2)}deg) scale(${(0.88 + 0.12 * inn).toFixed(4)}) translateY(${((1 - inn) * 70).toFixed(1)}px)`);
    put(win, 'opacity', (0.25 + 0.75 * inn).toFixed(3));
    const at = Math.min(shot.length - 1, Math.floor(now.bench * shot.length));
    mark(shot, at);
    mark(item, at);

    // meshes: from deep inside the lines out to the whole picture
    const m = ease(now.mesh);
    put(slice, 'transform', `scale(${(1 + 2.2 * (1 - m)).toFixed(4)})`);
    put(volume, 'transform', `scale(${(1 + 0.9 * (1 - m)).toFixed(4)})`);

    stagger(planLine, now.plan, 3, -18, 0);
    stagger(roadRow, now.road, 3, 0, 20);
    rise.forEach((node, i) => {
      const o = ease(now[`rise${i}`]);
      put(node, 'opacity', (0.1 + 0.9 * o).toFixed(3));
      put(node, 'transform', `translateY(${((1 - o) * 30).toFixed(1)}px)`);
    });
    if (moving) kick();
  }

  function kick() {
    if (!live || wait) return;
    wait = requestAnimationFrame(() => {
      wait = 0;
      if (live) frame();
    });
  }

  function start() {
    live = true;
    now = null;
    page.classList.add('scrub');
    // the statement, word by word: each word gets a span of its own while the page is driven
    sentence = say.textContent;
    say.textContent = '';
    words = sentence.trim().split(/\s+/).map((w, i) => {
      if (i) say.append(' ');
      const span = document.createElement('span');
      span.textContent = w;
      say.append(span);
      return span;
    });
    window.addEventListener('scroll', kick, { passive: true });
    kick();
  }

  function stop() {
    live = false;
    page.classList.remove('scrub');
    window.removeEventListener('scroll', kick);
    if (wait) cancelAnimationFrame(wait);
    wait = 0;
    styled.forEach((node) => node.removeAttribute('style'));
    styled.clear();
    say.textContent = sentence;
    words = [];
    mark(pic, 0);
    mark(lens, 0);
    mark(shot, 0);
    mark(item, 0);
  }

  // The same test as the line in the head of the page.
  function mode() {
    const want = !still.matches && window.innerWidth >= 900 && window.innerHeight >= 660;
    if (want && !live) start();
    else if (!want && live) stop();
    else if (!want) page.classList.remove('scrub');
    else kick();
  }

  // A click on a lens or a workspace: scroll to where it is shown, or switch it where nothing scrolls.
  const goTo = (pin, share) => {
    const r = pin.getBoundingClientRect();
    window.scrollTo({ top: r.top + window.scrollY + (r.height - window.innerHeight) * share });
  };
  lens.forEach((node, i) => node.addEventListener('click', () => {
    if (live) goTo(hero, SHOWN[i]);
    else {
      mark(pic, i);
      mark(lens, i);
    }
  }));
  item.forEach((node, i) => node.addEventListener('click', () => {
    if (live) goTo(bench, (i + 0.5) / item.length);
    else {
      mark(shot, i);
      mark(item, i);
    }
  }));

  // Copying a command. Without the clipboard of the browser (a page not served over https), the
  // older way through a selection; if that fails too, the text is selected for the person to copy.
  const said = one('#said');
  const copyText = async (text) => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.cssText = 'position: fixed; top: 0; left: 0; opacity: 0';
      document.body.append(area);
      area.select();
      let ok = false;
      try {
        ok = document.execCommand('copy');
      } catch {
        ok = false;
      }
      area.remove();
      return ok;
    }
  };
  all('.cmd-copy').forEach((button) => button.addEventListener('click', async () => {
    if (await copyText(button.dataset.copy)) {
      button.classList.add('done');
      said.textContent = 'Copied';
      setTimeout(() => {
        button.classList.remove('done');
        said.textContent = '';
      }, 1600);
    } else {
      const range = document.createRange();
      range.selectNodeContents(button.parentElement.querySelector('.cmd-text'));
      const picked = window.getSelection();
      picked.removeAllRanges();
      picked.addRange(range);
    }
  }));

  window.addEventListener('resize', mode);
  window.addEventListener('load', kick);
  still.addEventListener('change', mode);
  mode();
})();
