/*
 * Unified Status Badge (UI Blueprint 3.4, Status Vocabulary Map section 4).
 *
 * Every status shown in the app goes through this map. Labels come only
 * from MAP, never from raw database tokens. A missing or unrecognised value
 * renders as "Unrecorded", never as Present.
 *
 * Usage:
 *   StatusBadge.render('attendance', record.status, 'student')  -> HTML string
 *   StatusBadge.label('attendance', record.status, 'admin')    -> plain text
 *
 * Event-derived states (no record) are passed explicitly by the caller:
 *   'absent'    event ended with no check-in
 *   'upcoming'  event has not started
 *   'cancelled' event was cancelled
 *
 * Output uses only constants from MAP, so no user input reaches the markup.
 */
(function (global) {
  'use strict';

  var MAP = {
    attendance: {
      present:    { student: 'Present',    admin: 'Present',                   tone: 'success', icon: 'bi-check-circle-fill' },
      late:       { student: 'Late',       admin: 'Late',                      tone: 'warning', icon: 'bi-clock-fill' },
      absent:     { student: 'Absent',     admin: 'Absent',                    tone: 'danger',  icon: 'bi-x-circle-fill' },
      excused:    { student: 'Excused',    admin: 'Excused',                   tone: 'info',    icon: 'bi-info-circle-fill' },
      upcoming:   { student: 'Upcoming',   admin: 'Upcoming',                  tone: 'neutral', icon: 'bi-hourglass-split' },
      cancelled:  { student: 'Cancelled',  admin: 'Cancelled',                 tone: 'neutral', icon: 'bi-slash-circle-fill' },
      unrecorded: { student: 'Unrecorded', admin: 'Unrecorded (needs review)', tone: 'warning', icon: 'bi-question-circle-fill' }
    },
    correction: {
      pending:    { student: 'Pending review', admin: 'Pending review', tone: 'warning', icon: 'bi-hourglass-split' },
      approved:   { student: 'Approved',       admin: 'Approved',       tone: 'success', icon: 'bi-check2-circle' },
      denied:     { student: 'Denied',         admin: 'Denied',         tone: 'danger',  icon: 'bi-x-octagon-fill' },
      withdrawn:  { student: 'Withdrawn',      admin: 'Withdrawn',      tone: 'neutral', icon: 'bi-arrow-counterclockwise' },
      unrecorded: { student: 'Unrecorded',     admin: 'Unrecorded (needs review)', tone: 'warning', icon: 'bi-question-circle-fill' }
    },
    sanction: {
      flagged:    { student: 'Flagged for Sanction', admin: 'Flagged',       tone: 'danger',  icon: 'bi-exclamation-octagon-fill' },
      good:       { student: 'Good Standing',        admin: 'Good Standing', tone: 'success', icon: 'bi-check-circle-fill' },
      unrecorded: { student: 'Unrecorded',           admin: 'Unrecorded (needs review)', tone: 'warning', icon: 'bi-question-circle-fill' }
    }
  };

  /**
   * Resolve a raw value to a key in MAP[domain]. Unknown or missing values
   * resolve to 'unrecorded'.
   */
  function keyFor(domain, raw) {
    var table = MAP[domain];
    if (!table) return null;
    var key = raw == null ? '' : String(raw).trim().toLowerCase();
    return Object.prototype.hasOwnProperty.call(table, key) ? key : 'unrecorded';
  }

  function entryFor(domain, raw) {
    var key = keyFor(domain, raw);
    return key ? { key: key, entry: MAP[domain][key] } : null;
  }

  /** @param {'student'|'admin'} view */
  function labelFor(entry, view) {
    return view === 'admin' ? entry.admin : entry.student;
  }

  /** Plain-text label, for places that cannot take markup (titles, aria-labels). */
  function label(domain, raw, view) {
    var found = entryFor(domain, raw);
    return found ? labelFor(found.entry, view) : '';
  }

  /** Badge markup: icon plus text, so colour is never the only signal. */
  function render(domain, raw, view) {
    var found = entryFor(domain, raw);
    if (!found) return '';
    var e = found.entry;
    return '<span class="ds-badge ds-badge--' + e.tone + '" data-status="' + domain + '-' + found.key + '">' +
      '<i class="bi ' + e.icon + '" aria-hidden="true"></i>' +
      '<span>' + labelFor(e, view) + '</span>' +
    '</span>';
  }

  global.StatusBadge = {
    render: render,
    label: label,
    keyFor: keyFor,
    MAP: MAP
  };
})(typeof window !== 'undefined' ? window : globalThis);
