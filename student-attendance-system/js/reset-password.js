/* ============================================================
   Forgot & Reset Password Flow — ATTENDLY
   ------------------------------------------------------------
   Consolidates the 2-step forgot-password modal (used on login.html)
   and the standalone reset-password page (reset-password.html) into
   a single shared module.
   ============================================================ */

/**
 * Initialize the forgot/reset password flow.
 * @param {object} options
 * @param {'modal'|'page'} options.mode - 'modal' for modal dialog, 'page' for standalone page
 * @param {string|HTMLFormElement} options.formSelector - selector or element for the form
 * @param {function} [options.onSuccess] - callback when reset succeeds
 */
export function initResetPasswordFlow(options) {
  const opts = options || {};
  const mode = opts.mode || 'modal';
  const formEl = typeof opts.formSelector === 'string'
    ? document.querySelector(opts.formSelector)
    : opts.formSelector;

  if (!formEl) return;

  const isPageMode = mode === 'page';

  // DOM elements
  const step1 = formEl.querySelector('#resetStep1') || formEl.querySelector('[data-reset-step="1"]');
  const step2 = formEl.querySelector('#resetStep2') || formEl.querySelector('[data-reset-step="2"]');
  const step2Msg = formEl.querySelector('#resetStep2Msg');
  const backBtn = formEl.querySelector('#resetBackBtn');
  const submitBtn = formEl.querySelector('#resetSubmitBtn') || formEl.querySelector('button[type="submit"]');
  const resetError = formEl.querySelector('#resetError') || formEl.querySelector('#resetPasswordError');
  const emailInput = formEl.querySelector('#resetEmail') || formEl.querySelector('#reset-email-field');
  const otpInput = formEl.querySelector('#resetOtp') || formEl.querySelector('#reset-otp-field');
  const newPwdInput = formEl.querySelector('#resetNewPassword') || formEl.querySelector('#reset-new-password-field');
  const confirmPwdInput = formEl.querySelector('#resetConfirmPassword') || formEl.querySelector('#reset-confirm-password-field');
  const invalidTitle = formEl.querySelector('#resetPasswordInvalidTitle');
  const successAlert = formEl.querySelector('#resetPasswordSuccess');

  let currentEmail = '';
  let currentStep = 1; // 1 = email, 2 = OTP + password

  // If in page mode, check URL query parameters for prefilled email/otp
  if (isPageMode) {
    const urlParams = new URLSearchParams(window.location.search);
    const queryEmail = urlParams.get('email') || '';
    const queryOtp = urlParams.get('otp') || '';
    if (emailInput) emailInput.value = queryEmail;
    if (otpInput && queryOtp) otpInput.value = queryOtp;
    if (queryEmail && queryOtp) {
      currentEmail = queryEmail;
      currentStep = 2;
      if (step1) step1.style.display = 'none';
      if (step2) step2.style.display = '';
      if (backBtn) backBtn.classList.remove('d-none');
      if (submitBtn) submitBtn.textContent = 'Reset Password';
      if (step2Msg) step2Msg.textContent = 'We sent a 6-digit code to ' + currentEmail + '.';
      if (otpInput) otpInput.focus();
    } else if (isPageMode && (!queryEmail || !queryOtp) && emailInput && emailInput.type === 'hidden') {
      // If hidden email field and missing params on standalone page
      if (!queryEmail) {
        if (resetError) {
          resetError.textContent = 'Missing or invalid password reset link. Please request a new one.';
          resetError.hidden = false;
          resetError.classList.remove('d-none');
        }
        if (invalidTitle) invalidTitle.hidden = false;
        if (submitBtn) submitBtn.disabled = true;
      }
    }
  }

  function showStep1() {
    currentStep = 1;
    if (step1) step1.style.display = '';
    if (step2) step2.style.display = 'none';
    if (backBtn) backBtn.classList.add('d-none');
    if (submitBtn) submitBtn.textContent = isPageMode ? 'Update password' : 'Send OTP';
    if (resetError) {
      resetError.textContent = '';
      resetError.hidden = true;
      resetError.classList.add('d-none');
    }
  }

  function showStep2() {
    currentStep = 2;
    if (step1) step1.style.display = 'none';
    if (step2) step2.style.display = '';
    if (backBtn) backBtn.classList.remove('d-none');
    if (submitBtn) submitBtn.textContent = isPageMode ? 'Update password' : 'Reset Password';
    if (resetError) {
      resetError.textContent = '';
      resetError.hidden = true;
      resetError.classList.add('d-none');
    }
    if (step2Msg) step2Msg.textContent = 'We sent a 6-digit code to ' + currentEmail + '.';
    if (otpInput) otpInput.focus();
  }

  function showError(message) {
    if (resetError) {
      resetError.textContent = message;
      resetError.hidden = false;
      resetError.classList.remove('d-none');
    }
  }

  function setLoading(loading) {
    if (submitBtn) {
      submitBtn.disabled = loading;
      submitBtn.textContent = loading ? 'Processing...' : (currentStep === 1 ? 'Send OTP' : (isPageMode ? 'Update password' : 'Reset Password'));
    }
    if (backBtn) backBtn.disabled = loading;
    if (emailInput && emailInput.type !== 'hidden') emailInput.disabled = loading;
    if (otpInput) otpInput.disabled = loading;
    if (newPwdInput) newPwdInput.disabled = loading;
    if (confirmPwdInput) confirmPwdInput.disabled = loading;
  }

  if (backBtn) {
    backBtn.addEventListener('click', function () {
      if (isPageMode) {
        window.location.href = '../login.html';
      } else {
        showStep1();
      }
    });
  }

  formEl.addEventListener('submit', async function (e) {
    e.preventDefault();
    if (resetError) {
      resetError.textContent = '';
      resetError.hidden = true;
      resetError.classList.add('d-none');
    }

    if (currentStep === 1 && !isPageMode) {
      // Step 1: Send OTP (Modal mode)
      var email = emailInput ? emailInput.value.trim() : '';
      if (!email) {
        if (emailInput) emailInput.classList.add('is-invalid');
        showError('Please enter your email address.');
        return;
      }
      if (emailInput) emailInput.classList.remove('is-invalid');
      setLoading(true);
      try {
        await api.forgotPassword(email);
        currentEmail = email;
        showStep2();
      } catch (error) {
        showError(error.message || 'Could not send OTP. Please try again.');
      } finally {
        setLoading(false);
      }
    } else {
      // Step 2: Verify OTP and reset password (or page mode submission)
      var emailVal = emailInput ? emailInput.value.trim() : currentEmail;
      var otp = otpInput ? otpInput.value.trim() : '';
      var newPwd = newPwdInput ? newPwdInput.value : '';
      var confirmPwd = confirmPwdInput ? confirmPwdInput.value : '';

      if (!emailVal) {
        showError('Missing email address.');
        return;
      }

      if (!/^\d{6}$/.test(otp)) {
        if (otpInput) otpInput.classList.add('is-invalid');
        showError('Please enter the 6-digit OTP from your email.');
        return;
      }
      if (otpInput) otpInput.classList.remove('is-invalid');

      if (typeof isStrongPassword === 'function' ? !isStrongPassword(newPwd) : !(newPwd.length >= 10 && /[a-z]/.test(newPwd) && /[A-Z]/.test(newPwd) && /\d/.test(newPwd) && /[^A-Za-z0-9]/.test(newPwd))) {
        if (newPwdInput) newPwdInput.classList.add('is-invalid');
        showError('Password must be at least 10 characters with upper and lower case, a number and a symbol.');
        return;
      }
      if (newPwdInput) newPwdInput.classList.remove('is-invalid');

      if (newPwd !== confirmPwd) {
        if (confirmPwdInput) confirmPwdInput.classList.add('is-invalid');
        showError('Passwords do not match.');
        return;
      }
      if (confirmPwdInput) confirmPwdInput.classList.remove('is-invalid');

      setLoading(true);
      try {
        await api.resetPassword(emailVal, otp, newPwd);

        if (successAlert) {
          successAlert.classList.remove('d-none');
        }

        if (typeof opts.onSuccess === 'function') {
          opts.onSuccess();
        } else {
          // Default success handling
          if (!isPageMode) {
            var modalEl = document.getElementById('forgotPasswordModal');
            if (modalEl && typeof bootstrap !== 'undefined') {
              var modal = bootstrap.Modal.getInstance(modalEl);
              if (modal) modal.hide();
            }
          }
          if (typeof showToast === 'function') {
            showToast('success', 'Password successfully reset. Please log in.');
          } else {
            var toastContainer = document.getElementById('toastContainer');
            if (toastContainer) {
              toastContainer.insertAdjacentHTML('beforeend',
                '<div class="toast align-items-center text-white bg-success border-0" role="alert" aria-live="polite" aria-assertive="true">' +
                '<div class="d-flex"><div class="toast-body">Password successfully reset. Please log in.</div></div></div>');
              var lastToast = toastContainer.lastElementChild;
              new bootstrap.Toast(lastToast, { delay: 3000 }).show();
            }
          }
          formEl.reset();
          if (!isPageMode) {
            showStep1();
            currentEmail = '';
          }
          setTimeout(function () {
            window.location.href = '../login.html';
          }, 1500);
        }
      } catch (error) {
        showError(error.message || 'Could not reset password. The OTP may have expired.');
      } finally {
        setLoading(false);
      }
    }
  });

  // Reset modal state when hidden (if modal mode)
  if (!isPageMode) {
    var modalEl = document.getElementById('forgotPasswordModal');
    if (modalEl) {
      modalEl.addEventListener('hidden.bs.modal', function () {
        showStep1();
        formEl.reset();
        currentEmail = '';
      });
    }
  }

  return {
    destroy: function () {
      // Cleanup listeners if needed
    }
  };
}
