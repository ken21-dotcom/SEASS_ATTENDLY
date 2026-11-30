/**
 * Hero Carousel Component for Auth Pages
 * Shared between login.html and signup.html
 * Reads --auth-slide-duration from CSS (no magic numbers)
 * Respects prefers-reduced-motion
 */

function initHeroCarousel(container, slides) {
  if (!container || !slides || !slides.length) return;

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
  const playPauseBtn = hero.querySelector('#heroPlayPause');
  const prevBtn = hero.querySelector('#heroPrev');
  const nextBtn = hero.querySelector('#heroNext');

  // 3. Read slide duration from CSS token (4.5s -> 4500ms)
  const SLIDE_MS = parseFloat(
    getComputedStyle(hero).getPropertyValue('--auth-slide-duration')
  ) * 1000;

  // 4. Respect prefers-reduced-motion
  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // 5. State
  let current = 0;
  let remaining = SLIDE_MS;
  let rafId = null;
  let lastTick = 0;
  let isPlaying = !prefersReducedMotion;

  // 6. Update UI for a given index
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
        // Reset animation for the active one
        fill.style.animation = isActive
          ? `heroProgressFill ${SLIDE_MS}ms linear forwards`
          : 'none';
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

  // 7. Animation loop using requestAnimationFrame for smooth progress bars
  function schedule(duration) {
    cancelAnimationFrame(rafId);
    remaining = duration;
    lastTick = performance.now();

    function tick(now) {
      if (prefersReducedMotion) return;
      const elapsed = now - lastTick;
      remaining -= elapsed;
      lastTick = now;

      if (remaining <= 0) {
        advance();
      } else {
        rafId = requestAnimationFrame(tick);
      }
    }

    rafId = requestAnimationFrame(tick);
  }

  function advance() {
    showSlide(current + 1);
    schedule(SLIDE_MS);
  }

  function pause() {
    isPlaying = false;
    cancelAnimationFrame(rafId);
    playPauseBtn?.setAttribute('aria-pressed', 'false');
    playPauseBtn?.setAttribute('aria-label', 'Play slideshow');
    playPauseBtn?.querySelector('[data-play-icon]')?.classList.replace('bi-play-fill', 'bi-pause-fill');
  }

  function play() {
    if (prefersReducedMotion) return;
    isPlaying = true;
    playPauseBtn?.setAttribute('aria-pressed', 'true');
    playPauseBtn?.setAttribute('aria-label', 'Pause slideshow');
    playPauseBtn?.querySelector('[data-play-icon]')?.classList.replace('bi-pause-fill', 'bi-play-fill');
    schedule(remaining);
  }

  function togglePlayPause() {
    if (isPlaying) pause();
    else play();
  }

  // 8. Event listeners
  // Indicator clicks
  indicators.forEach((ind, i) => {
    ind.addEventListener('click', () => {
      showSlide(i);
      if (isPlaying) schedule(SLIDE_MS);
    });
  });

  // Arrow buttons
  prevBtn?.addEventListener('click', () => {
    showSlide(current - 1);
    if (isPlaying) schedule(SLIDE_MS);
  });

  nextBtn?.addEventListener('click', () => {
    showSlide(current + 1);
    if (isPlaying) schedule(SLIDE_MS);
  });

  // Play/pause
  playPauseBtn?.addEventListener('click', togglePlayPause);

  // Keyboard navigation
  hero.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      showSlide(current - 1);
      if (isPlaying) schedule(SLIDE_MS);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      showSlide(current + 1);
      if (isPlaying) schedule(SLIDE_MS);
    } else if (e.key === ' ' || e.key === 'Enter') {
      const target = e.target.closest('#heroPlayPause');
      if (target) {
        e.preventDefault();
        togglePlayPause();
      }
    }
  });

  // Pause on hover/focus
  hero.addEventListener('mouseenter', pause);
  hero.addEventListener('focusin', pause);
  hero.addEventListener('mouseleave', () => { if (isPlaying) play(); });
  hero.addEventListener('focusout', () => { if (isPlaying) play(); });

  // 9. Handle prefers-reduced-motion changes
  const mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  mediaQuery.addEventListener?.('change', (e) => {
    if (e.matches) {
      pause();
    } else if (!isPlaying) {
      play();
    }
  });

  // 10. Initialize: show first slide and start
  showSlide(0, { animate: false });
  if (isPlaying) schedule(SLIDE_MS);

  // Return API for external control if needed
  return {
    destroy() {
      cancelAnimationFrame(rafId);
      mediaQuery.removeEventListener?.('change', () => {});
    },
    showSlide,
    pause,
    play,
    getCurrentIndex: () => current,
  };
}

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
    <!-- Carousel controls -->
    <div class="auth-hero-controls" id="heroControls">
      <div class="auth-hero-indicators">
        ${indicators}
      </div>
      <span class="auth-hero-slide-label">Slide <span class="auth-hero-slide-num" id="slideNum"><span class="auth-hero-slide-num-inner current">01</span></span> / ${String(slides.length).padStart(2, '0')}</span>
      <div class="auth-hero-arrows">
        <button class="auth-hero-arrow auth-hero-play" id="heroPlayPause" type="button" aria-label="Pause slideshow" aria-pressed="false"><i class="bi bi-pause-fill" data-play-icon></i></button>
        <button class="auth-hero-arrow" id="heroPrev" aria-label="Previous slide"><i class="bi bi-arrow-left"></i></button>
        <button class="auth-hero-arrow" id="heroNext" aria-label="Next slide"><i class="bi bi-arrow-right"></i></button>
      </div>
    </div>
  `;
}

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

// Plain <script src> on login.html and signup.html, so the two symbols auth.js
// consumes are published on window instead of through the module system.
// Loading this file as a module made `import` a syntax error in a classic
// script, which took auth.js down with it.
window.initHeroCarousel = initHeroCarousel;
window.HERO_SLIDES = HERO_SLIDES;