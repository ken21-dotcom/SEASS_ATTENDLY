/* ============================================================
   Authentication — login, signup, password change, session guard
   ------------------------------------------------------------
   Credentials are verified only by the PHP backend. There is no
   localStorage fallback: if the server is unreachable the auth
   screens report it and stop. Successful logins hydrate the local
   cache before entering a dashboard; new student accounts stay
   pending until an administrator approves them.
   ============================================================ */

/**
 * Resolve the app's root folder from this script's own location.
 * auth.js is always loaded as "<app-root>/js/auth.js", regardless of
 * which subfolder the host page lives in — so the app root is simply
 * the script's path with "/js/auth.js" stripped off. This keeps page
 * redirects working now that role pages live in subfolders.
 * @type {string} trailing-slash app root, e.g. ".../student-attendance-system/"
 */
var APP_BASE = (function () {
  var scripts = document.getElementsByTagName('script');
  var src = '';
  // Cache-busting suffixes are part of script.src, so the match must allow
  // "?v=4" / "#..." — otherwise every page with a versioned auth.js fell
  // through to the fallback below.
  var namedScript = /\/js\/(?:auth|data)\.js(?:[?#].*)?$/i;
  var anyAppScript = /\/js\/[^/?#]+\.js(?:[?#].*)?$/i;

  for (var i = scripts.length - 1; i >= 0; i--) {
    if (namedScript.test(scripts[i].src)) { src = scripts[i].src; break; }
  }
  // A third-party script loaded last (a CDN bundle, for example) must not
  // move the app root. Prefer any script served from the app's own js folder.
  if (!src) {
    for (var j = scripts.length - 1; j >= 0; j--) {
      if (anyAppScript.test(scripts[j].src)) { src = scripts[j].src; break; }
    }
  }
  if (src) return src.slice(0, src.lastIndexOf('/js/')) + '/';

  // Last resort: derive the root from the current page's own path.
  var path = (window.location && window.location.pathname) || '';
  var pagesIndex = path.indexOf('/pages/');
  if (pagesIndex !== -1) return path.slice(0, pagesIndex + 1);
  return path.slice(0, path.lastIndexOf('/') + 1);
})();

/**
 * Absolute URL of a key page inside the app. Role pages were
 * reorganised into subfolders, so each dashboard lives one level
 * under pages/. login and kiosk stay at the pages root.
 * @param {'login'|'change-password'|'student'|'ssc-officer'|'admin'} role
 * @returns {string}
 */
function pageUrl(role) {
  var P = APP_BASE + 'pages/';
  switch (role) {
    case 'login':           return P + 'login.html';
    case 'change-password': return P + 'change-password.html';
    case 'reset-password':  return P + 'reset-password.html';
    case 'student':         return P + 'student/student-dashboard.html';
    case 'ssc-officer':     return P + 'ssc-officer/ssc-dashboard.html';
    case 'admin':           return P + 'administrator/admin-dashboard.html';
    default:                return P + 'login.html';
  }
}

/**
 * Destroy the current session and return to the login page.
 * Called from every page's "Log out" button. When the backend is
 * configured the server session is ended too, though the local
 * redirect never waits on it.
 */
async function logout() {
  if (API_BASE_URL) {
    await api.logout();
  }
  clearAllAppData();
  initStorage();
  window.location.href = pageUrl('login');
}

/**
 * Guard that ensures the current user is authenticated and
 * optionally has the required role. Redirects to the
 * appropriate page when the check fails.
 *
 * @param {string|string[]|null} role — allowed role(s); null = any
 * @returns {object|null} the current user, or null on redirect
 */
function requireAuth(role = null) {
  const user = getCurrentUser();
  if (!user) {
    window.location.href = pageUrl('login');
    return null;
  }

  // A temporary password must be replaced before any dashboard renders.
  if (user.mustChangePassword === true) {
    window.location.href = pageUrl('change-password');
    return null;
  }

  const roleAllowed = Array.isArray(role)
    ? role.includes(user.role)
    : user.role === role;

  if (role && !roleAllowed) {
    switch (user.role) {
      case 'student':     window.location.href = pageUrl('student'); break;
      case 'ssc-officer': window.location.href = pageUrl('ssc-officer'); break;
      case 'admin':       window.location.href = pageUrl('admin'); break;
      default:            window.location.href = pageUrl('login');
    }
    return null;
  }
  return user;
}

/** Confirm cached page identity against the PHP session before rendering data. */
async function requireServerAuth(role) {
  var cached = requireAuth(role);
  if (!cached) return null;
  if (!isApiEnabled()) return cached;

  try {
    var response = await api.me();
    var user = response && Object.prototype.hasOwnProperty.call(response, 'user')
      ? response.user
      : response;
    if (!user || !user.id || !user.role) throw new Error('Your server session has expired. Sign in again.');
    if (user.mustChangePassword === true) {
      window.location.href = pageUrl('change-password');
      return null;
    }
    if (user.role !== role) {
      window.location.href = pageUrl(user.role);
      return null;
    }
    setSession(user);
    return user;
  } catch (error) {
    clearAllAppData();
    initStorage();
    window.location.href = pageUrl('login');
    return null;
  }
}

/**
 * Sign in through the API and enter the app.
 *
 * The API is the only source of truth. A local row with a matching password
 * must never rescue a failed request: the account may be pending, deactivated,
 * or its password changed on another device.
 *
 * @param {string} email
 * @param {string} password
 * @returns {Promise<boolean>} true when a session was started
 */
async function loginWithCredentials(email, password) {
  if (!isApiEnabled()) {
    if (typeof showToast === 'function') {
      showToast('error', 'Sign-in requires the attendance API. Check that the backend is running.');
    }
    return false;
  }

  var response;
  try {
    response = await api.login(email, password);
  } catch (error) {
    var message = (error && error.message) || 'Invalid email or password.';
    if (typeof showToast === 'function') showToast('error', message);
    return false;
  }

  var user = response && Object.prototype.hasOwnProperty.call(response, 'user')
    ? response.user
    : response;

  if (!user || !user.id || !user.role) {
    if (typeof showToast === 'function') showToast('error', 'Invalid response from server.');
    return false;
  }

  await finishLogin(user);
  return true;
}

/**
 * Disable a form's submit button while an async request is in flight.
 * @param {HTMLFormElement|null} form
 * @param {boolean} busy
 * @param {string} [busyLabel]
 */
function setFormBusy(form, busy, busyLabel) {
  if (!form) return;
  form.setAttribute('aria-busy', busy ? 'true' : 'false');

  const button = form.querySelector('button[type="submit"]');
  if (!button) return;

  if (busy) {
    if (!button.dataset.idleLabel) button.dataset.idleLabel = button.textContent.trim();
    button.disabled = true;
    button.textContent = busyLabel || 'Please wait...';
    return;
  }

  button.disabled = false;
  if (button.dataset.idleLabel) button.textContent = button.dataset.idleLabel;
}

/**
 * Complete a successful login: cache identity, route to the password
 * change screen when required, otherwise hydrate and enter the role page.
 *
 * @param {object} user safe user returned by POST /auth/login
 */
async function finishLogin(user) {
  // Never carry cached records from a previous account into a new session.
  clearAllAppData();
  initStorage();

  // Cache the safe user record so role pages can render immediately;
  // the authoritative session lives in the PHP cookie.
  setSession(user);

  // A toast is cosmetic. If ui.js failed to load, or the toast container is
  // missing, that must not stop the redirect.
  function notify(type, message) {
    try {
      if (typeof showToast === 'function') showToast(type, message);
    } catch (error) {
      console.error('[login] Could not show a toast:', error);
    }
  }

  if (user.mustChangePassword === true) {
    // Schedule navigation before the cosmetic work below.
    setTimeout(function () {
      window.location.href = pageUrl('change-password');
    }, 120);
    notify('info', 'Temporary password detected. Please set a new password.');
    return;
  }

  notify('success', 'Sign-in successful. Loading dashboard...');

  // Hydrate local cache before entering the role page so all views are fresh.
  // hydrateFromApi() reports which collections synced and which failed; a
  // partial failure must be visible instead of silently leaving stale data.
  try {
    if (typeof hydrateFromApi === 'function') {
      var hydration = await hydrateFromApi();
      if (hydration && hydration.failed && hydration.failed.length > 0) {
        notify('warning', 'Some data could not be loaded: ' + hydration.failed.join(', '));
      }
    }
  } catch (error) {
    console.error('[login] Could not hydrate data cache:', error);
  }

  setTimeout(function () {
    switch (user.role) {
      case 'student':     window.location.href = pageUrl('student'); break;
      case 'ssc-officer': window.location.href = pageUrl('ssc-officer'); break;
      case 'admin':       window.location.href = pageUrl('admin'); break;
      default:            window.location.href = pageUrl('login');
    }
  }, 120);
}


/* ============================================================
   DOMContentLoaded — login, sign-up and password change pages
   ============================================================ */

/**
 * Create a student account through the API.
 *
 * Named rather than inline in the submit handler so the registration contract
 * can be exercised directly. It normalises what the form collects into what
 * POST /auth/register expects — canonical program code, the school that owns
 * that program, lower-cased email — and never creates a local account or a
 * session: new students stay pending until an administrator approves them.
 *
 * @param {object} student form values
 * @returns {Promise<object|false>} the API response, or false when refused
 */
async function registerAccount(student) {
  const data = student || {};
  const rawProgram = String(data.program || '').trim();
  const program = (typeof normalizeProgramCode === 'function'
    ? normalizeProgramCode(rawProgram)
    : '') || rawProgram;
  const school = (typeof schoolForProgram === 'function'
    ? schoolForProgram(program)
    : (typeof departmentForProgram === 'function' ? departmentForProgram(program) : ''))
    || String(data.school || data.department || '').trim();

  const payload = {
    firstName: String(data.firstName || '').trim(),
    middleName: String(data.middleName || '').trim(),
    lastName: String(data.lastName || '').trim(),
    email: String(data.email || '').trim().toLowerCase(),
    school: school,
    department: school,
    program: program,
    yearLevel: String(data.yearLevel || '').trim(),
    studentIdNumber: String(data.studentIdNumber || '').trim(),
    password: data.password
  };

  try {
    return await api.registerStudent(payload);
  } catch (error) {
    var message = (error && error.message) || 'Could not create account. Please try again.';
    if (typeof showToast === 'function') showToast('error', message);
    return false;
  }
}

document.addEventListener('DOMContentLoaded', function () {
  // Initialize hero carousel if present
  const heroContainer = document.getElementById('authHero');
  if (heroContainer && typeof initHeroCarousel === 'function') {
    initHeroCarousel(heroContainer, window.HERO_SLIDES);
  }

  // ── Already signed in? Skip the auth screens. ──
  // Without this, a signed-in user can sign up again and silently create
  // a second account while a session is already open for the first one.
  const signupForm = document.getElementById('signupForm');
  if (signupForm) {
    const signedIn = getCurrentUser();
    if (signedIn) {
      window.location.replace(pageUrl(
        signedIn.mustChangePassword === true ? 'change-password' : signedIn.role
      ));
      return;
    }
  }

  // ── Login form submission ──
  const loginForm = document.getElementById('loginForm');
  if (loginForm) {
    let loginInFlight = false;

    loginForm.addEventListener('submit', async function (e) {
      e.preventDefault();
      if (loginInFlight) return;

      const emailField = document.getElementById('login-email-field');
      const passwordField = document.getElementById('login-password-field');
      [emailField, passwordField].forEach(function (field) {
        if (!field) return;
        field.classList.remove('is-invalid');
        field.removeAttribute('aria-invalid');
      });
      ['login-email-error', 'login-password-error'].forEach(function (id) {
        var feedback = document.getElementById(id);
        if (feedback) feedback.style.display = 'none';
      });
      [emailField, passwordField].forEach(function (field) {
        if (!field) return;
        field.addEventListener('input', function () {
          [emailField, passwordField].forEach(function (loginField) {
            if (!loginField) return;
            loginField.classList.remove('is-invalid');
            loginField.removeAttribute('aria-invalid');
          });
        }, { once: true });
      });

      const email = emailField ? emailField.value.trim() : '';
      const password = passwordField ? passwordField.value : '';

      let hasError = false;
      if (!email) {
        if (emailField) {
          emailField.classList.add('is-invalid');
          emailField.setAttribute('aria-invalid', 'true');
        }
        var emailErr = document.getElementById('login-email-error');
        if (emailErr) {
          emailErr.textContent = 'Please enter your email.';
          emailErr.style.display = 'block';
        }
        hasError = true;
      }
      if (!password) {
        if (passwordField) {
          passwordField.classList.add('is-invalid');
          passwordField.setAttribute('aria-invalid', 'true');
        }
        var passErr = document.getElementById('login-password-error');
        if (passErr) {
          passErr.textContent = 'Please enter your password.';
          passErr.style.display = 'block';
        }
        hasError = true;
      }
      if (hasError) return;

      loginInFlight = true;
      setFormBusy(loginForm, true, 'Signing in...');

      try {
        var signedIn = await loginWithCredentials(email, password);
        if (signedIn === false) {
          // loginWithCredentials() already showed the server's reason; mark the
          // fields so the failure is visible next to the form as well.
          [emailField, passwordField].forEach(function (field) {
            if (!field) return;
            field.classList.add('is-invalid');
            field.setAttribute('aria-invalid', 'true');
          });
          var loginErr = document.getElementById('login-password-error');
          if (loginErr) {
            loginErr.textContent = 'Invalid email or password.';
            loginErr.style.display = 'block';
          }
          return;
        }
      } catch (error) {
        console.error('[login] Sign-in error:', error);
        var message = error.message || 'Invalid email or password.';
        [emailField, passwordField].forEach(function (field) {
          if (!field) return;
          field.classList.add('is-invalid');
          field.setAttribute('aria-invalid', 'true');
        });
        var passErr = document.getElementById('login-password-error');
        if (passErr) {
          passErr.textContent = message;
          passErr.style.display = 'block';
        }
        if (typeof showToast === 'function') {
          showToast('error', message);
        }
      } finally {
        loginInFlight = false;
        setFormBusy(loginForm, false);
      }
    });
  }

  // ── Change password (temporary password or voluntary) ──
  const changeForm = document.getElementById('changePasswordForm');
  if (changeForm) {
    const changeError = document.getElementById('changePasswordError');
    const currentField = document.getElementById('change-current-password-field');
    const newField = document.getElementById('change-new-password-field');
    const confirmField = document.getElementById('change-confirm-password-field');

    function showChangeError(message) {
      if (!changeError) return;
      changeError.textContent = message;
      changeError.hidden = false;
    }

    // The cookie is the session; /auth/me proves it is still valid before the
    // form is revealed, so a signed-out visitor never sees a password form.
    api.me().then(function (user) {
      if (!user || !user.id) throw new Error('no session');
      const accountLine = document.getElementById('changePasswordAccount');
      if (accountLine && user.email) accountLine.textContent = 'Signed in as ' + user.email;
      const loading = document.getElementById('changePasswordLoading');
      if (loading) loading.hidden = true;
      changeForm.removeAttribute('hidden');
    }).catch(function () {
      const loading = document.getElementById('changePasswordLoading');
      if (loading) loading.hidden = true;
      const loadError = document.getElementById('changePasswordLoadError');
      if (loadError) {
        loadError.textContent = 'Could not verify your session. Please sign in again.';
        loadError.hidden = false;
      }
      const signOut = document.getElementById('changePasswordLogout');
      if (signOut) signOut.textContent = 'Sign in again';
    });

    const changeSignOut = document.getElementById('changePasswordLogout');
    if (changeSignOut) {
      changeSignOut.addEventListener('click', function (event) {
        event.preventDefault();
        api.logout().finally(function () {
          clearSession();
          window.location.href = pageUrl('login');
        });
      });
    }

    changeForm.addEventListener('submit', async function (event) {
      event.preventDefault();
      if (changeError) changeError.hidden = true;

      const current = currentField ? currentField.value : '';
      const next = newField ? newField.value : '';
      const confirm = confirmField ? confirmField.value : '';

      if (!current) { showChangeError('Enter your current password.'); return; }
      if (next.length < 8 || !/[A-Za-z]/.test(next) || !/[0-9]/.test(next)) {
        showChangeError('The new password needs 8+ characters, a letter and a number.');
        return;
      }
      if (next !== confirm) { showChangeError('The new passwords do not match.'); return; }
      if (next === current) { showChangeError('The new password must be different.'); return; }

      setFormBusy(changeForm, true, 'Updating...');
      try {
        await api.changePassword(current, next);
        // The server clears the temporary-password flag; send the user back
        // through sign-in so the new password is proven to work.
        clearSession();
        if (typeof showToast === 'function') {
          showToast('success', 'Password updated. Please sign in with your new password.');
        }
        window.location.href = pageUrl('login');
      } catch (error) {
        showChangeError((error && error.message) || 'Could not update the password.');
      } finally {
        setFormBusy(changeForm, false);
      }
    });
  }

  // ── Password visibility toggle ──
  document.querySelectorAll('.auth-password-toggle').forEach(function (toggle) {
    toggle.addEventListener('click', function () {
      const container = toggle.closest('.input-group-password');
      const input = container ? container.querySelector('input') : null;
      const icon = toggle.querySelector('i');
      if (!input) return;

      const isPassword = input.type === 'password';
      input.type = isPassword ? 'text' : 'password';
      if (icon) {
        icon.className = isPassword ? 'bi bi-eye-slash' : 'bi bi-eye';
      }
      toggle.setAttribute('aria-label', isPassword ? 'Hide password' : 'Show password');
      toggle.setAttribute('aria-pressed', isPassword ? 'true' : 'false');
    });
  });

  // ── Forgot password modal / form ──
  const forgotForm = document.getElementById('forgotPasswordForm');
  if (forgotForm) {
    let resetStep = 1;
    let resetEmailVal = '';
    const resetError = document.getElementById('resetError');
    const resetStep1 = document.getElementById('resetStep1');
    const resetStep2 = document.getElementById('resetStep2');
    const resetStep2Msg = document.getElementById('resetStep2Msg');
    const resetBackBtn = document.getElementById('resetBackBtn');
    const resetSubmitBtn = document.getElementById('resetSubmitBtn');

    forgotForm.addEventListener('submit', async function (e) {
      e.preventDefault();
      resetError.classList.add('d-none');
      resetError.textContent = '';

      if (resetStep === 1) {
        const emailInput = document.getElementById('resetEmail');
        const email = emailInput ? emailInput.value.trim() : '';
        if (!email) {
          emailInput.classList.add('is-invalid');
          return;
        }
        emailInput.classList.remove('is-invalid');

        setFormBusy(forgotForm, true, 'Sending OTP...');
        try {
          if (isApiEnabled()) {
            await api.forgotPassword(email);
          } else {
            await new Promise(function (resolve) { setTimeout(resolve, 600); });
          }
          resetEmailVal = email;
          resetStep = 2;
          if (resetStep1) resetStep1.style.display = 'none';
          if (resetStep2) resetStep2.style.display = 'block';
          if (resetStep2Msg) resetStep2Msg.textContent = 'Check your email (' + email + ') for the 6-digit OTP and enter it below with your new password.';
          if (resetBackBtn) resetBackBtn.classList.remove('d-none');
          if (resetSubmitBtn) resetSubmitBtn.textContent = 'Reset Password';
          if (typeof showToast === 'function') {
            showToast('success', '6-digit OTP sent to your email.');
          }
        } catch (error) {
          resetError.textContent = error.message || 'Could not send reset OTP. Please try again.';
          resetError.classList.remove('d-none');
        } finally {
          setFormBusy(forgotForm, false);
        }
      } else {
        // Step 2: verify OTP + new password
        const otpInput = document.getElementById('resetOtp');
        const newPassInput = document.getElementById('resetNewPassword');
        const confirmPassInput = document.getElementById('resetConfirmPassword');

        const otp = otpInput ? otpInput.value.trim() : '';
        const newPassword = newPassInput ? newPassInput.value : '';
        const confirmPassword = confirmPassInput ? confirmPassInput.value : '';

        let errs = false;
        if (!otp || otp.length !== 6) {
          if (otpInput) otpInput.classList.add('is-invalid');
          errs = true;
        } else {
          if (otpInput) otpInput.classList.remove('is-invalid');
        }

        if (!newPassword || newPassword.length < 8) {
          if (newPassInput) newPassInput.classList.add('is-invalid');
          errs = true;
        } else {
          if (newPassInput) newPassInput.classList.remove('is-invalid');
        }

        if (newPassword !== confirmPassword) {
          if (confirmPassInput) confirmPassInput.classList.add('is-invalid');
          errs = true;
        } else {
          if (confirmPassInput) confirmPassInput.classList.remove('is-invalid');
        }

        if (errs) return;

        setFormBusy(forgotForm, true, 'Resetting password...');
        try {
          if (isApiEnabled()) {
            await api.resetPassword(resetEmailVal, otp, newPassword);
          } else {
            await new Promise(function (resolve) { setTimeout(resolve, 600); });
          }
          if (typeof showToast === 'function') {
            showToast('success', 'Password reset successfully! You can now sign in.');
          }
          // Close modal
          const modalEl = document.getElementById('forgotPasswordModal');
          if (modalEl && window.bootstrap && window.bootstrap.Modal) {
            var modal = window.bootstrap.Modal.getInstance(modalEl);
            if (modal) modal.hide();
          }
          forgotForm.reset();
          resetStep = 1;
          if (resetStep1) resetStep1.style.display = 'block';
          if (resetStep2) resetStep2.style.display = 'none';
          if (resetBackBtn) resetBackBtn.classList.add('d-none');
          if (resetSubmitBtn) resetSubmitBtn.textContent = 'Send OTP';
        } catch (error) {
          resetError.textContent = error.message || 'Invalid or expired OTP. Please try again.';
          resetError.classList.remove('d-none');
        } finally {
          setFormBusy(forgotForm, false);
        }
      }
    });

    if (resetBackBtn) {
      resetBackBtn.addEventListener('click', function () {
        resetStep = 1;
        if (resetStep1) resetStep1.style.display = 'block';
        if (resetStep2) resetStep2.style.display = 'none';
        resetBackBtn.classList.add('d-none');
        if (resetSubmitBtn) resetSubmitBtn.textContent = 'Send OTP';
        if (resetError) resetError.classList.add('d-none');
      });
    }
  }

  // ── Signup form ──
  if (signupForm) {
    // Populate dropdowns from data.js if available
    const deptSelect = document.getElementById('signupSchool') || document.getElementById('signupDepartment');
    const courseSelect = document.getElementById('signupCourse');
    const yearSelect = document.getElementById('signupYear');

    if (deptSelect && typeof DEPARTMENTS !== 'undefined') {
      const schools = (typeof SCHOOLS !== 'undefined' ? SCHOOLS : (typeof DEPARTMENTS !== 'undefined' ? DEPARTMENTS : []));
      deptSelect.innerHTML = '<option value="" disabled selected>Select School</option>' +
        schools.map(function (s) {
          const val = typeof s === 'string' ? s : (s.code || s.name);
          const name = typeof s === 'string' ? s : s.name;
          return '<option value="' + val + '">' + name + '</option>';
        }).join('');
    }

    if (yearSelect) {
      yearSelect.innerHTML = '<option value="" disabled selected>Select Year Level</option>' +
        '<option value="1">1st Year</option>' +
        '<option value="2">2nd Year</option>' +
        '<option value="3">3rd Year</option>' +
        '<option value="4">4th Year</option>';
    }

    if (deptSelect && courseSelect) {
      deptSelect.addEventListener('change', function () {
        const selectedSchool = deptSelect.value;
        const coursesMap = (typeof COURSES_BY_SCHOOL !== 'undefined' ? COURSES_BY_SCHOOL : (typeof COURSES_BY_DEPARTMENT !== 'undefined' ? COURSES_BY_DEPARTMENT : {}));
        const available = coursesMap[selectedSchool] || [];
        const labels = typeof PROGRAM_LABELS !== 'undefined' ? PROGRAM_LABELS : {};
        courseSelect.innerHTML = '<option value="" disabled selected>Select Course / Program</option>' +
          available.map(function (c) {
            const label = labels[c] || c;
            return '<option value="' + c + '">' + label + '</option>';
          }).join('');
      });
    }

    // Password strength calculation
    const passInput = document.getElementById('signup-password-field');
    const strengthBar = document.getElementById('signupStrength');
    const strengthLabel = document.getElementById('signupStrengthLabel');

    // Mirrors Validator::password() in the API: 10+ characters with upper
    // and lower case, a number and a symbol. The four bars track the four
    // requirement groups so the meter cannot say "Strong" for a password
    // the server will reject.
    function updateStrengthMeter() {
      if (!passInput || !strengthBar || !strengthLabel) return;
      const val = passInput.value;
      const checks = typeof passwordPolicy === 'function'
        ? passwordPolicy(val)
        : { length: val.length >= 10, upper: /[A-Z]/.test(val), lower: /[a-z]/.test(val), number: /[0-9]/.test(val), symbol: /[^A-Za-z0-9]/.test(val) };
      let score = 0;
      if (checks.length) score++;
      if (checks.upper && checks.lower) score++;
      if (checks.number) score++;
      if (checks.symbol) score++;

      if (val.length === 0) score = 0;
      else if (score === 0) score = 1;

      strengthBar.setAttribute('data-level', score);
      const labels = [
        '10+ characters, upper and lower case, a number and a symbol',
        'Weak — add the missing character types',
        'Fair password — almost there',
        'Good password',
        'Strong password'
      ];
      strengthLabel.textContent = labels[Math.min(score, labels.length - 1)];
    }

    if (passInput) {
      passInput.addEventListener('input', updateStrengthMeter);
    }

    signupForm.addEventListener('submit', async function (e) {
      e.preventDefault();
      // Basic validation
      const firstName = document.getElementById('signup-first-name-field')?.value.trim();
      const middleName = document.getElementById('signup-middle-name-field')?.value.trim() || '';
      const lastName = document.getElementById('signup-last-name-field')?.value.trim();
      const email = document.getElementById('signup-email-field')?.value.trim();
      const department = deptSelect?.value;
      const program = courseSelect?.value;
      const yearLevel = yearSelect?.value;
      const studentIdNumber = document.getElementById('signup-student-id-field')?.value.trim();
      // Block removed
      const password = passInput?.value;
      const confirmPassword = document.getElementById('signup-confirm-field')?.value;
      const terms = document.getElementById('signup-terms')?.checked;

      let valid = true;
      function markField(id, ok) {
        const el = document.getElementById(id);
        if (!el) return;
        if (ok) {
          el.classList.remove('is-invalid');
          el.removeAttribute('aria-invalid');
        } else {
          el.classList.add('is-invalid');
          el.setAttribute('aria-invalid', 'true');
          valid = false;
        }
      }

      markField('signup-first-name-field', firstName);
      markField('signup-middle-name-field', middleName.length <= 100);
      markField('signup-last-name-field', lastName);
      markField('signup-email-field', email && email.includes('@'));
      markField('signupSchool', department); markField('signupDepartment', department);
      markField('signupCourse', program);
      markField('signupYear', yearLevel);
      markField('signup-student-id-field', studentIdNumber);
      // Block removed
      markField('signup-password-field', password && (typeof isStrongPassword === 'function'
        ? isStrongPassword(password)
        : (password.length >= 10 && /[a-z]/.test(password) && /[A-Z]/.test(password) && /[0-9]/.test(password) && /[^A-Za-z0-9]/.test(password))));
      markField('signup-confirm-field', password === confirmPassword);

      const termsCheck = document.getElementById('signup-terms');
      if (termsCheck) {
        if (!terms) {
          termsCheck.classList.add('is-invalid');
          valid = false;
        } else {
          termsCheck.classList.remove('is-invalid');
        }
      }

      if (!valid) return;

      setFormBusy(signupForm, true, 'Creating account...');
      try {
        var response;
        if (isApiEnabled()) {
          response = await registerAccount({
            firstName: firstName,
            middleName: middleName,
            lastName: lastName,
            email: email,
            department: department,
            program: program,
            yearLevel: yearLevel,
            studentIdNumber: studentIdNumber,
            password: password
          });
          if (response === false) {
            // registerAccount() already reported the server's message.
            return;
          }
        } else {
          await new Promise(function (resolve) { setTimeout(resolve, 600); });
          response = { success: true, requiresVerification: true };
        }

        // The API answers {ok:true, message:'OTP Sent'} for a new account, so
        // a successful registration always means an OTP was mailed.
        if (response && (response.ok === true || response.requiresVerification === true)) {
          // Show OTP verification panel
          signupForm.style.display = 'none';
          const otpPanel = document.getElementById('otpVerificationPanel');
          if (otpPanel) {
            otpPanel.removeAttribute('hidden');
            otpPanel.classList.remove('d-none');
            const emailSpan = document.getElementById('otpEmailDisplay');
            if (emailSpan) emailSpan.textContent = email;
            otpPanel.focus();
          }
          if (typeof showToast === 'function') {
            showToast('success', 'Account created! Please verify your email with the OTP sent.');
          }
        } else {
          // Show pending approval panel
          signupForm.style.display = 'none';
          const pendingPanel = document.getElementById('signupPendingPanel');
          if (pendingPanel) {
            pendingPanel.removeAttribute('hidden');
            pendingPanel.focus();
          }
          if (typeof showToast === 'function') {
            showToast('success', 'Account created! Awaiting administrator approval.');
          }
        }
      } catch (error) {
        console.error('[signup] Error:', error);
        if (typeof showToast === 'function') {
          showToast('error', error.message || 'Could not create account. Please try again.');
        }
      } finally {
        setFormBusy(signupForm, false);
      }
    });

    // OTP form handling
    const otpForm = document.getElementById('otpForm');
    if (otpForm) {
      otpForm.addEventListener('submit', async function (e) {
        e.preventDefault();
        const otpInput = document.getElementById('otp-field');
        const otp = otpInput ? otpInput.value.trim() : '';
        if (!otp || otp.length !== 6) {
          if (otpInput) otpInput.classList.add('is-invalid');
          return;
        }
        if (otpInput) otpInput.classList.remove('is-invalid');

        setFormBusy(otpForm, true, 'Verifying...');
        try {
          if (isApiEnabled()) {
            // /auth/verify-otp needs the address the code was sent to: the
            // panel shows it, and the signup field still holds it as a
            // fallback when the panel was opened by a reload.
            const otpEmailDisplay = document.getElementById('otpEmailDisplay');
            const otpEmail = (otpEmailDisplay && otpEmailDisplay.textContent.trim())
              || (document.getElementById('signup-email-field') || {}).value
              || '';
            await api.verifyOtp(String(otpEmail).trim(), otp);
          } else {
            await new Promise(function (resolve) { setTimeout(resolve, 600); });
          }
          const otpPanel = document.getElementById('otpVerificationPanel');
          if (otpPanel) otpPanel.classList.add('d-none');
          const pendingPanel = document.getElementById('signupPendingPanel');
          if (pendingPanel) {
            pendingPanel.removeAttribute('hidden');
            pendingPanel.focus();
          }
          if (typeof showToast === 'function') {
            showToast('success', 'Email verified! Awaiting administrator approval.');
          }
        } catch (error) {
          if (otpInput) otpInput.classList.add('is-invalid');
          if (typeof showToast === 'function') {
            showToast('error', error.message || 'Invalid verification code.');
          }
        } finally {
          setFormBusy(otpForm, false);
        }
      });
    }

    updateStrengthMeter();
  }

});
