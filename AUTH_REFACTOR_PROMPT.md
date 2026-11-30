# ATTENDLY Auth System — Refactor Prompt for AI Assistant

## Context
You are working on the ATTENDLY student attendance system (J.H. Cerilles State College). The auth system consists of:
- **Pages**: `login.html`, `signup.html`, `change-password.html`, `reset-password.html`
- **Styles**: `css/variables.css` (tokens), `css/auth.css` (components), `css/dark-style.css` (dark overrides)
- **Logic**: `js/auth.js` (all flows), `js/ui.js` (shared UI), `js/api.js` (backend calls)

The system works but has duplication and inconsistency. Your task: **eliminate duplication, standardize patterns, and improve accessibility** without changing visual design or backend contracts.

---

## High-Priority Tasks (Do First)

### 1. Extract Hero Carousel to Shared Component
**Files**: `login.html`, `signup.html` (both have identical 80-line hero markup)

**Create**: `js/auth-hero.js` — a module that:
- Accepts a container element and slide data array
- Renders the carousel (slides, progress indicators, controls)
- Reads `--auth-slide-duration` from CSS (no magic numbers)
- Respects `prefers-reduced-motion`
- Exposes `initHeroCarousel(container, slides)` function

**Slide data** (move out of HTML):
```js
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
  { /* slide 2 */ },
  { /* slide 3 */ },
  { /* slide 4 */ }
];
```

**Update both HTML pages**: Remove hero markup, add `<div id="authHero"></div>`, call `initHeroCarousel(document.getElementById('authHero'), HERO_SLIDES)` from `auth.js` DOMContentLoaded.

---

### 2. Consolidate Forgot/Reset Password Flow
**Current duplication**:
- Modal in `login.html` (lines 134–197)
- Standalone page `reset-password.html` (lines 38–71)

**Create**: `js/reset-password.js` with:
```js
export function initResetPasswordFlow(options) {
  // options: { mode: 'modal' | 'page', container, onSuccess, onError }
  // Handles both 2-step flow: email → OTP+new-password
  // Returns { destroy() } for cleanup
}
```

**Update**:
- `login.html`: Remove modal HTML, import `initResetPasswordFlow`, wire "Forgot password?" link to open modal version
- `reset-password.html`: Remove form JS, import and call `initResetPasswordFlow({ mode: 'page', container: '#resetPasswordForm', ... })`

**Shared HTML template** (for both modal and page):
```html
<!-- Step 1: Email -->
<div data-step="1">...</div>
<!-- Step 2: OTP + New Password -->
<div data-step="2" hidden>...</div>
```

---

### 3. Create Reusable Password Strength Meter
**Current**: Logic duplicated in `auth.js` (signup lines 1182–1186, change-password lines 640–645)

**Create**: `js/password-meter.js`
```js
export function createPasswordMeter(inputEl, meterEl, labelEl, options = {}) {
  // options: { minLength: 8, labels: [...] }
  // Returns { update(), destroy() }
  // - Scores on input (char classes: lower, upper, digit, symbol)
  // - Updates meter[data-level] and label[aria-live="polite"]
  // - Handles reduced-motion
}
```

**Update**: `auth.js` imports and uses it in both signup and change-password init.

---

### 4. Inject Theme Toggle + Toast Container via JS
**Current**: Every auth page has:
```html
<button class="icon-button theme-toggle-fab" ...>...</button>
<div id="toastContainer" ...></div>
```

**Create**: `js/auth-shell.js`
```js
export function initAuthShell() {
  // Inject theme-toggle FAB (top-right)
  // Inject toastContainer (top-right, z-index 1090)
  // Wire theme toggle to localStorage + document.documentElement.dataset.theme
}
```

**Update**: All 4 auth pages call `initAuthShell()` on DOMContentLoaded; remove hardcoded markup.

---

### 5. Read Carousel Duration from CSS Token
**Current**: `auth.js` line 1361: `const SLIDE_MS = 4500; // keep in sync with --auth-slide-duration`

**Fix**: In `auth-hero.js`:
```js
const SLIDE_MS = parseFloat(
  getComputedStyle(heroEl).getPropertyValue('--auth-slide-duration')
) * 1000;
```
(Note: CSS uses `4.5s` → parseFloat returns `4.5`)

---

## Medium-Priority Tasks

### 6. Six-Field OTP Input Component (Accessibility)
**Current**: Single `<input class="otp-input" pattern="\d{6}">` — screen readers read "123456" as one number.

**Create**: `js/otp-input.js`
```js
export function createOtpInput(container, length = 6) {
  // Renders 6 <input type="text" inputmode="numeric" maxlength="1" aria-label="Digit 1">...
  // Auto-advance on input, backspace moves back
  // Paste splits into fields
  // Returns { getValue(), setValue(val), clear(), focus() }
}
```

**Update**: Signup OTP panel, reset-password page, forgot-password modal step 2.

---

### 7. Standardize Form Validation Utility
**Current**: Four different validation patterns across pages.

**Create**: `js/form-validation.js`
```js
export function validateForm(formEl, rules) {
  // rules: { fieldName: { required: true, pattern: /.../, minLength: 8, custom: (val) => boolean|string } }
  // Returns { valid: boolean, errors: { fieldName: message } }
  // Drives: field.classList.toggle('is-invalid'), feedbackEl.textContent, feedbackEl.style.display
  // Clears on input (once) per field
}

export function wireFormValidation(formEl, rules, onSubmit) {
  // Attaches blur/input listeners + submit handler
  // Calls onSubmit(validData) only when valid
}
```

**Update**: All 4 auth pages use this for their forms.

---

### 8. Add "Remember Me" to Login
**Backend contract**: POST `/auth/login` accepts optional `remember: true` → issues long-lived token.

**Changes**:
- `login.html`: Add checkbox `<label><input type="checkbox" name="remember"> Remember me</label>`
- `auth.js` `loginWithCredentials()`: Include `remember: form.remember.checked` in payload
- `finishLogin()`: No change needed (backend handles token lifetime)

---

## Low-Priority / Nice to Have

### 9. Signup Department/Course/Year Cascade Fallback
**Current**: Relies on `ui.js`'s `initOrgModalSelects()` — if `ui.js` fails, selects stay empty.

**Fix**: In `auth.js` signup init:
```js
try {
  initOrgModalSelects(...);
} catch {
  // Fallback: fetch from API or inline JSON in data.js
  fetchOrgTaxonomy().then(populateSelects);
}
```

### 10. Sanitize Console Error Logs
**Current**: `auth.js` logs full error objects including stack traces.

**Fix**: Wrap in `if (import.meta.env.DEV) { console.error(...) }` or use a logger utility that strips sensitive fields in production.

### 11. Add Automated Tests
**Create**: `tests/auth.test.js` (Vitest) + `tests/auth.e2e.test.js` (Playwright)

**Coverage**:
- `scorePassword()` → all 5 levels
- `createPasswordMeter()` → updates level/label correctly
- `createOtpInput()` → auto-advance, paste, backspace
- `validateForm()` → required, pattern, minLength, custom
- Login flow: success, invalid creds, pending account, network error
- Signup flow: validation, OTP verify, pending approval
- Change-password: current wrong, new matches current, confirm mismatch, success
- Reset-password: invalid OTP, expired OTP, weak password, mismatch, success

---

## File Structure After Refactor

```
student-attendance-system/
├── js/
│   ├── auth.js                 # Login, signup, change-password orchestration
│   ├── auth-hero.js            # NEW: Shared carousel
│   ├── reset-password.js       # NEW: Shared forgot/reset flow
│   ├── password-meter.js       # NEW: Reusable strength meter
│   ├── otp-input.js            # NEW: 6-field OTP component
│   ├── form-validation.js      # NEW: Unified validation
│   ├── auth-shell.js           # NEW: Theme toggle + toast injection
│   ├── api.js                  # unchanged
│   ├── data.js                 # unchanged (add org taxonomy fallback here)
│   └── ui.js                   # unchanged
├── pages/
│   ├── login.html              # Hero removed, shell init, form uses validation util
│   ├── signup.html             # Hero removed, shell init, OTP uses otp-input
│   ├── change-password.html    # Shell init, meter uses password-meter
│   └── reset-password.html     # Shell init, uses reset-password.js
├── css/
│   ├── variables.css           # unchanged
│   ├── auth.css                # unchanged (component styles only)
│   └── dark-style.css          # unchanged
└── tests/
    ├── auth.test.js
    └── auth.e2e.test.js
```

---

## Acceptance Criteria

- [ ] No duplicate hero markup in HTML files
- [ ] No duplicate forgot/reset password logic
- [ ] Single `createPasswordMeter()` used by signup + change-password
- [ ] Theme toggle + toast container injected by JS on all 4 pages
- [ ] Carousel duration read from CSS token (no magic number)
- [ ] OTP inputs are 6 separate fields with auto-advance
- [ ] All forms use `validateForm()` / `wireFormValidation()`
- [ ] Login has "Remember me" checkbox wired to backend
- [ ] Signup selects have fallback if `ui.js` fails
- [ ] Console errors sanitized in production build
- [ ] Unit + e2e tests pass for all flows
- [ ] Visual design unchanged (pixel-perfect match)
- [ ] Dark mode works identically on all 4 pages
- [ ] Reduced-motion respected everywhere
- [ ] No console errors on any auth page

---

## Notes for the Assistant

- **Do not change CSS tokens or visual design** — only remove duplication and standardize JS
- **Preserve all existing backend API contracts** — `api.js` calls must remain identical
- **Bootstrap 5.3** is the UI framework; use its modal/toast/form classes
- **ES modules** — use `import`/`export` in new JS files; `auth.js` already uses them
- **Browser support**: Modern evergreen + Safari 15+; no IE
- **Run order**: Tasks 1–5 first (high impact, low risk), then 6–8, then 9–11
- **Test after each task** — open each auth page in light/dark mode, verify flows work