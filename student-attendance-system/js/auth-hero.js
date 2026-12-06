/**
 * Hero Carousel Component for Auth Pages
 * Shared between login.html and signup.html
 *
 * Always auto-advances when a slide's progress bar completes and wraps from
 * the last slide back to the first. There is no play/pause control.
 *
 * Loaded as a classic script: publishes its API on window and self-initializes
 * #authHero so the panel still renders if auth.js fails to parse.
 *
 * Reads --auth-slide-duration from CSS (no magic numbers).
 */

// Slide data (moved out of HTML)
const HERO_SLIDES = [
  {
    img: 'LOGIN4.webp',
    title: 'Track attendance<br>with <em>a single scan.</em>',
    body: 'Fast, reliable attendance tracking for campus events, built for the students and council officers of J.H. Cerilles State College.',
    details: [
      { icon: 'bi-fingerprint', text: 'Secure attendance records' },
      { icon: 'bi-lightning-charge', text: 'Instant attendance logs' }
    ]
  },
  {
    img: 'LOGIN.webp',
    title: 'Enroll once,<br><em>check in fast.</em>',
    body: 'Sign in to view your attendance records, event updates, and student services.',
    details: [
      { icon: 'bi-check2-circle', text: 'Automated event check-ins' }
    ]
  },
  {
    img: 'LOGIN2.webp',
    title: 'Real-time<br><em>attendance tracking.</em>',
    body: 'Officers see live attendance dashboards as students check in — no more manual headcounts.',
    details: [
      { icon: 'bi-graph-up', text: 'Live attendance analytics' },
      { icon: 'bi-calendar-check', text: 'Event scheduling' }
    ]
  },
  {
    img: 'LOGIN3.webp',
    title: 'Secure,<br><em>transparent records.</em>',
    body: 'Each check-in is recorded in the attendance audit trail.',
    details: [
      { icon: 'bi-file-earmark-check', text: 'Exportable attendance logs' },
      { icon: 'bi-clock-history', text: 'Audit trail history' }
    ]
  }
];

/**
 * Build the hero HTML from slide data
 * @param {Array} slides - Array of slide objects
 * @returns {string} HTML string
 */
function buildHeroHTML(slides) {
  const bgSlides = slides.map((slide, i) => `
    <div class="auth-hero-slide ${i === 0 ? 'active' : ''}" style="background-image:url('../images/${slide.img}')"></div>
  `).join('');

  const slideContents = slides.map((slide, i) => `
    <div class="auth-hero-slide-content ${i === 0 ? 'active' : ''}">
      <h1>${slide.title}</h1>
      <p>${slide.body}</p>
      <div class="auth-hero-details">
        ${slide.details.map(detail => `
          <span class="auth-hero-detail"><i class="bi ${detail.icon}"></i> ${detail.text}</span>
        `).join('')}
      </div>
    </div>
  `).join('');

  const indicators = slides.map((_, i) => `
    <button class="auth-hero-progress ${i === 0 ? 'active' : ''}" data-slide="${i}" aria-label="Go to slide ${i + 1}" ${i === 0 ? 'aria-pressed="true"' : ''}>
      <span class="auth-hero-track"><span class="auth-hero-progress-fill"></span></span>
    </button>
  `).join('');

  return `
    <div class="auth-hero-slides">
      ${bgSlides}
    </div>
    <div class="auth-hero-content">
      ${slideContents}
    </div>
    <!-- Carousel controls: progress segments plus previous/next arrows -->
    <div class="auth-hero-controls" id="heroControls">
      <div class="auth-hero-indicators">
        ${indicators}
      </div>
      <span class="auth-hero-slide-label">Slide <span class="auth-hero-slide-num" id="slideNum"><span class="auth-hero-slide-num-inner current">01</span></span> / ${String(slides.length).padStart(2, '0')}</span>
      <div class="auth-hero-arrows">
        <button class="auth-hero-arrow" id="heroPrev" aria-label="Previous slide"><i class="bi bi-arrow-left"></i></button>
        <button class="auth-hero-arrow" id="heroNext" aria-label="Next slide"><i class="bi bi-arrow-right"></i></button>
      </div>
    </div>
  `;
}

function initHeroCarousel(container, slides) {
  if (!container || !slides || !slides.length) return;
  // A second call (self-init plus auth.js) would rebuild the DOM and orphan
  // the running timer.
  if (container.dataset.heroReady === '1') return;
  container.dataset.heroReady = '1';

  // 1. Build the hero HTML structure
  container.innerHTML = buildHeroHTML(slides);

  // 2. Grab DOM elements
  // The pages make the mount point the hero itself (#authHero has class
  // auth-hero), so buildHeroHTML() replaces its children and there is no
  // .auth-hero descendant left to find.
  const hero = container.classList.contains('auth-hero')
    ? container
    : container.querySelector('.auth-hero');
  if (!hero) return;
  const bgSlides = hero.querySelectorAll('.auth-hero-slide');
  const slideContents = hero.querySelectorAll('.auth-hero-slide-content');
  const indicators = hero.querySelectorAll('.auth-hero-progress');
  const slideNum = hero.querySelector('.auth-hero-slide-num');
  const prevBtn = hero.querySelector('#heroPrev');
  const nextBtn = hero.querySelector('#heroNext');

  // 3. Read slide duration from CSS token (4.5s -> 4500ms)
  const cssDuration = parseFloat(
    getComputedStyle(hero).getPropertyValue('--auth-slide-duration')
  );
  // Fall back to 4.5s if the token is missing: a NaN duration would stop the
  // timer forever while the CSS bar carried on to full.
  const SLIDE_MS = Number.isFinite(cssDuration) && cssDuration > 0
    ? cssDuration * 1000
    : 4500;

  // 4. prefers-reduced-motion only trims the decorative number swap. It never
  // stops rotation, which previously left slide 1 sitting under a full bar.
  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // 5. State
  let current = 0;
  let remaining = SLIDE_MS;
  let rafId = null;
  let lastTick = 0;

  // 6. Update UI for a given index (wraps at both ends, so the last slide
  // returns to the first instead of stopping).
  function showSlide(index, { animate = true } = {}) {
    if (index < 0) index = slides.length - 1;
    if (index >= slides.length) index = 0;
    current = index;

    // Background slides
    bgSlides.forEach((slide, i) => {
      slide.classList.toggle('active', i === index);
    });

    // Content slides
    slideContents.forEach((content, i) => {
      content.classList.toggle('active', i === index);
    });

    // Progress indicators
    indicators.forEach((ind, i) => {
      const isActive = i === index;
      ind.classList.toggle('active', isActive);
      ind.setAttribute('aria-pressed', isActive);

      const fill = ind.querySelector('.auth-hero-progress-fill');
      if (fill) {
        // Re-assigning the same animation string would not restart a finished
        // CSS animation, so clear it and force a reflow before the active
        // segment animates again (needed when the carousel wraps around).
        fill.style.animation = 'none';
        if (isActive) {
          void fill.offsetWidth;
          fill.style.animation = `heroProgressFill ${SLIDE_MS}ms linear forwards`;
        }
      }
    });

    // Slide number
    if (slideNum) {
      const nextValue = String(index + 1).padStart(2, '0');
      const currentNumber = slideNum.querySelector('.auth-hero-slide-num-inner.current');
      const enterNumber = slideNum.querySelector('.auth-hero-slide-num-inner.enter-down');

      // Clear any existing enter animation
      if (enterNumber) enterNumber.remove();

      // Animate number change
      if (animate && !prefersReducedMotion && currentNumber) {
        currentNumber.classList.add('exit-up');
        const newEnter = document.createElement('span');
        newEnter.className = 'auth-hero-slide-num-inner enter-down';
        newEnter.textContent = nextValue;
        slideNum.appendChild(newEnter);

        // Clean up after animation
        setTimeout(() => {
          if (currentNumber) currentNumber.remove();
          newEnter.classList.remove('enter-down');
          newEnter.classList.add('current');
        }, 300);
      } else if (currentNumber) {
        currentNumber.textContent = nextValue;
      }
    }
  }

  // 7. Timer: one full slide duration per slide, driven by rAF so it matches
  // the CSS progress fill. When the bar is full the next slide is shown.
  function schedule(duration) {
    cancelAnimationFrame(rafId);
    remaining = duration;
    lastTick = performance.now();

    function tick(now) {
      const elapsed = now - lastTick;
      remaining -= elapsed;
      lastTick = now;

      if (remaining <= 0) {
        showSlide(current + 1);
        schedule(SLIDE_MS);
      } else {
        rafId = requestAnimationFrame(tick);
      }
    }

    rafId = requestAnimationFrame(tick);
  }

  // 8. Event listeners
  // Indicator clicks
  indicators.forEach((ind, i) => {
    ind.addEventListener('click', () => {
      showSlide(i);
      schedule(SLIDE_MS);
    });
  });

  // Arrow buttons
  prevBtn?.addEventListener('click', () => {
    showSlide(current - 1);
    schedule(SLIDE_MS);
  });

  nextBtn?.addEventListener('click', () => {
    showSlide(current + 1);
    schedule(SLIDE_MS);
  });

  // Keyboard navigation
  hero.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      showSlide(current - 1);
      schedule(SLIDE_MS);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      showSlide(current + 1);
      schedule(SLIDE_MS);
    }
  });

  // 9. Initialize: show first slide and start the continuous loop.
  showSlide(0, { animate: false });
  schedule(SLIDE_MS);

  return {
    destroy() {
      cancelAnimationFrame(rafId);
    },
    showSlide,
    getCurrentIndex: () => current,
  };
}

// Plain <script src> on login.html and signup.html, so the two symbols auth.js
// consumes are published on window instead of through the module system.
window.initHeroCarousel = initHeroCarousel;
window.HERO_SLIDES = HERO_SLIDES;

// Self-initialize so the hero never depends on auth.js running.
function autoInitHero() {
  const host = document.getElementById('authHero');
  if (host) initHeroCarousel(host, HERO_SLIDES);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', autoInitHero);
} else {
  autoInitHero();
}
