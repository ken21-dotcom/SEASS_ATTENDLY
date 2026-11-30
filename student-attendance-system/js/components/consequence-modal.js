/*
 * Consequence Modal (UI Blueprint 3.1).
 * Replaces native confirm() for every destructive or state-changing action.
 *
 * Anatomy, in order:
 *   1. Action-named title
 *   2. Before → after summary           (only when the caller has real values)
 *   3. Impact counts                    (only from a preview request)
 *   4. Locked warning text              (optional)
 *   5. Reversibility line
 *   6. Required reason                  (deny, deactivate)
 *   7. Actions: Cancel (default focus), then the action-named confirm
 *
 * Rules enforced here:
 *   - The browser never estimates counts. Pass only values received from the server.
 *   - Server text is set with textContent, never parsed as HTML.
 *   - Escape or Cancel resolves { confirmed: false }. Backdrop click does not close,
 *     so an accidental click cannot dismiss a decision.
 *   - Focus returns to the element that opened the modal.
 *
 * Usage:
 *   ConsequenceModal.open({
 *     title: 'Approve correction for Maria Santos?',
 *     change: { label: 'Absences', before: 3, after: 2 },
 *     impact: ['1 sanction may be removed'],
 *     warning: 'Approving this will change the student\'s absence count from 3 to 2, and may remove their sanction.',
 *     reversibility: 'You can reverse this within 10 minutes.',
 *     requireReason: false,
 *     confirmLabel: 'Approve correction',
 *     tone: 'primary'            // 'danger' (default) or 'primary'
 *   }).then(function (result) { ... result.confirmed, result.reason });
 */
(function (global) {
  'use strict';

  var FOCUSABLE = [
    'button:not([disabled])',
    'textarea:not([disabled])',
    'input:not([disabled])',
    'a[href]',
    '[tabindex]:not([tabindex="-1"])'
  ].join(', ');

  var idCounter = 0;

  function make(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = String(text);
    return node;
  }

  function hasValue(v) {
    return v !== null && v !== undefined && v !== '';
  }

  function buildChange(change) {
    if (!change || !hasValue(change.before) || !hasValue(change.after)) return null;
    var prefix = change.label ? change.label + ': ' : '';
    return make('p', 'ds-modal__change', prefix + change.before + ' → ' + change.after);
  }

  function buildImpact(items) {
    if (!items || !items.length) return null;
    var list = make('ul', 'ds-modal__impact');
    items.forEach(function (item) { list.appendChild(make('li', null, item)); });
    return list;
  }

  /**
   * @param {object} options see file header
   * @returns {Promise<{confirmed:boolean, reason:string}>}
   */
  function open(options) {
    var opts = options || {};
    var isPrimary = opts.tone === 'primary';
    var opener = document.activeElement;
    idCounter += 1;
    var titleId = 'ds-modal-title-' + idCounter;
    var helpId = 'ds-modal-help-' + idCounter;

    return new Promise(function (resolve) {
      var backdrop = make('div', 'ds-modal-backdrop');
      var dialog = make('div', 'ds-modal');
      dialog.setAttribute('role', 'dialog');
      dialog.setAttribute('aria-modal', 'true');
      dialog.setAttribute('aria-labelledby', titleId);

      // 1. Title
      var title = make('h2', 'ds-modal__title', opts.title || '');
      title.id = titleId;
      dialog.appendChild(title);

      // 2. Before → after
      var change = buildChange(opts.change);
      if (change) dialog.appendChild(change);

      // 3. Impact counts (from preview only)
      var impact = buildImpact(opts.impact);
      if (impact) dialog.appendChild(impact);

      // 4. Warning text
      if (opts.warning) dialog.appendChild(make('p', 'ds-modal__warning', opts.warning));

      // 5. Reversibility
      if (opts.reversibility) dialog.appendChild(make('p', 'ds-modal__reversibility', opts.reversibility));

      // 6. Required reason
      var textarea = null;
      var confirmBtn = null;
      if (opts.requireReason) {
        var field = make('div', 'ds-modal__field');
        var reasonId = 'ds-modal-reason-' + idCounter;
        var label = make('label', null, opts.reasonLabel || 'Reason (required)');
        label.setAttribute('for', reasonId);
        textarea = make('textarea');
        textarea.id = reasonId;
        textarea.setAttribute('aria-describedby', helpId);
        textarea.required = true;
        var help = make('span', 'ds-modal__help', opts.reasonHelp || 'Required before you can continue.');
        help.id = helpId;
        field.appendChild(label);
        field.appendChild(textarea);
        field.appendChild(help);
        dialog.appendChild(field);
      }

      // 7. Actions. Cancel is first and gets default focus.
      var actions = make('div', 'ds-modal__actions');
      var cancelBtn = make('button', 'ds-btn ds-btn--secondary', opts.cancelLabel || 'Cancel');
      cancelBtn.type = 'button';

      confirmBtn = make('button', isPrimary ? 'ds-btn ds-btn--primary' : 'ds-btn ds-btn--danger', opts.confirmLabel || 'Confirm');
      confirmBtn.type = 'button';
      if (textarea) confirmBtn.disabled = true;

      actions.appendChild(cancelBtn);
      actions.appendChild(confirmBtn);
      dialog.appendChild(actions);
      backdrop.appendChild(dialog);

      function reasonValue() {
        return textarea ? textarea.value.trim() : '';
      }

      function close(result) {
        document.removeEventListener('keydown', onKeydown, true);
        if (backdrop.parentNode) backdrop.parentNode.removeChild(backdrop);
        if (opener && typeof opener.focus === 'function' && document.contains(opener)) {
          opener.focus();
        }
        resolve(result);
      }

      function cancel() {
        close({ confirmed: false, reason: '' });
      }

      function confirm() {
        var reason = reasonValue();
        if (textarea && !reason) return;
        close({ confirmed: true, reason: reason });
      }

      function onKeydown(event) {
        if (event.key === 'Escape') {
          event.preventDefault();
          cancel();
          return;
        }
        if (event.key !== 'Tab') return;
        // Keep focus inside the dialog.
        var items = Array.prototype.slice.call(dialog.querySelectorAll(FOCUSABLE));
        if (!items.length) return;
        var first = items[0];
        var last = items[items.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }

      cancelBtn.addEventListener('click', cancel);
      confirmBtn.addEventListener('click', confirm);
      if (textarea) {
        textarea.addEventListener('input', function () {
          confirmBtn.disabled = !reasonValue();
        });
      }
      document.addEventListener('keydown', onKeydown, true);

      document.body.appendChild(backdrop);
      cancelBtn.focus();
    });
  }

  global.ConsequenceModal = { open: open };
})(typeof window !== 'undefined' ? window : globalThis);
