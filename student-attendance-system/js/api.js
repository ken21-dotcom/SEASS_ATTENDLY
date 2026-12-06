/* ============================================================
   API Client
   ------------------------------------------------------------
   The single place the frontend talks to the PHP backend. Every
   call goes through request(); nothing else uses fetch().

   Authentication requires the backend. The rest of the app still
   reads through the localStorage cache that hydrateFromApi() fills
   after a successful login.

   To run it:

      1. Start it:   php -S localhost:8000 -t public router.php
                    (from the attendly-backend directory)
      2. Allow the frontend origin in config/config.php:
                    'cors' => ['allowed_origin' => 'http://localhost:5173']
      3. Serve this folder on port 5173 (see package.json).
   ============================================================ */

/* eslint-env browser */

/* ── What is and is not synced ─────────────────────────────────────
 *
 * Reading is fully wired; writing is only wired where the form actually
 * collects the data the endpoint requires.
 *
 *   Read  (hydrateFromApi, on login)
 *     users, events, attendance ... synced
 *
 *   Write
 *     login / logout / change password ............ synced
 *     student self-registration (pending) ......... synced
 *     event create / update / delete .............. synced
 *     kiosk fingerprint / manual check-in ................. synced; matching is server-side
 *     officer create / status change ............. synced
 *     student profile edit ....................... synced (administrator)
 *     reenrollment requests ....................... synced
 *
 * The local-only entries are not oversights. There are no endpoints for
 * them yet, or the forms do not collect the fields those endpoints would
 * need. Because their mutations are not sent anywhere, a record changed
 * in the browser is not changed for anyone else.
 * ------------------------------------------------------------------ */

/**
 * True when the app is configured to talk to the PHP backend.
 *
 * This reads the configuration, not the last request outcome, so it is
 * still correct on a freshly loaded page — unlike apiOnline, which
 * starts false again on every navigation.
 *
 * @returns {boolean}
 */
function isApiEnabled() {
  return typeof API_BASE_URL === 'string' && API_BASE_URL.trim() !== '';
}

/**
 * Base URL of the JSON API, including the /api mount point. Resolved from
 * the page's own hostname so laptop, 127.0.0.1 and LAN/phone access all
 * stay same-site with the PHP session cookie.
 * @type {string}
 */
/*
 * IMPORTANT: use the page's own hostname for the API host.
 *  - localhost:5173            -> http://localhost:8000/api
 *  - 127.0.0.1:5173            -> http://127.0.0.1:8000/api
 *  - 192.168.x.x:5173 (phone)  -> http://192.168.x.x:8000/api
 *
 * Mapping 127.0.0.1 to "localhost" (or vice versa) would make the request
 * cross-site, and a SameSite=Lax PHP session cookie is not sent cross-site,
 * so login would appear to succeed and every following call would 401.
 */
var API_HOST = typeof window !== 'undefined' && window.location && window.location.hostname
  ? window.location.hostname
  : 'localhost';
var API_BASE_URL = typeof window !== 'undefined' && typeof window.ATTENDLY_API_BASE_URL === 'string'
  ? window.ATTENDLY_API_BASE_URL
  : 'http://' + API_HOST + ':8000/api';

/** True once a backend call has succeeded at least once. */
var apiOnline = false;

/** True once a backend call has failed with a network/CORS error. */
var apiOffline = false;

/** In-memory CSRF token (never persisted to localStorage). */
var csrfToken = null;

/**
 * How long a single API call may wait before it is aborted.
 *
 * Without a deadline a request that never answers (a dropped connection, a
 * backend stuck on a session lock, a proxy holding the socket open) leaves
 * the caller's promise pending forever. That is what used to leave the
 * login button on "Signing in..." with no error to show.
 *
 * Callers can override this per request with options.timeoutMs.
 * @type {number}
 */
var API_REQUEST_TIMEOUT_MS = 12000;

/**
 * Get the current CSRF token.
 * @returns {string|null}
 */
function getCsrfToken() {
  return csrfToken;
}

/**
 * Set the CSRF token in memory.
 * @param {string} token
 */
function setCsrfToken(token) {
  csrfToken = token;
  if (token) csrfSessionless = false;
}

/**
 * Clear the CSRF token (on logout).
 */
function clearCsrfToken() {
  csrfToken = null;
}

/**
 * Routes the backend accepts without a CSRF token. This mirrors the
 * exemption list in public/index.php: a pre-session POST to one of these
 * must not trigger a token fetch that could only 401.
 * @type {string[]}
 */
var CSRF_EXEMPT_PATHS = [
  '/auth/login',
  '/auth/register',
  '/auth/verify-otp',
  '/auth/forgot-password',
  '/auth/reset-password',
];

/**
 * Whether the method changes state, and so needs a CSRF token.
 * @param {string} method
 * @returns {boolean}
 */
function isStateChangingMethod(method) {
  return ['POST', 'PUT', 'PATCH', 'DELETE'].indexOf(String(method || 'GET').toUpperCase()) !== -1;
}

/**
 * Whether a path is exempt from the CSRF check, ignoring the query string.
 * @param {string} path
 * @returns {boolean}
 */
function isCsrfExemptPath(path) {
  var bare = String(path || '').split('?')[0].replace(/\/+$/, '') || '/';
  return CSRF_EXEMPT_PATHS.indexOf(bare) !== -1;
}

/** In-flight token fetch, shared so parallel writes make only one request. */
var csrfTokenPromise = null;

/** True once a token fetch came back 401: there is no session to token. */
var csrfSessionless = false;

/**
 * Fetch this session's CSRF token and cache it in memory.
 *
 * The token itself lives in the PHP session, not in the browser, so it
 * outlives a page load — it is only this page's copy that does not. Called
 * before a state-changing request when that copy is missing, so a freshly
 * loaded page can write without the caller knowing anything about CSRF.
 *
 * Never throws: a failure leaves the original write to fail with the
 * server's own error code instead of masking it as a token problem.
 *
 * @param {number} [timeoutMs] optional deadline for this token fetch
 * @returns {Promise<string|null>} the token, or null when there is no session
 */
function ensureCsrfToken(timeoutMs) {
  if (csrfToken) return Promise.resolve(csrfToken);
  if (csrfSessionless) return Promise.resolve(null);
  if (csrfTokenPromise) return csrfTokenPromise;

  csrfTokenPromise = request('/auth/csrf-token', {
    anonymous: true,
    timeoutMs: timeoutMs,
  })
    .then(function (data) {
      var token = data && typeof data.csrfToken === 'string' ? data.csrfToken : null;
      if (token) setCsrfToken(token);
      return token;
    })
    .catch(function (error) {
      // No session, no token. Remember it so a session-less page (the kiosk
      // before sign-in) does not pay for a 401 on every state change.
      if (error && error.status === 401) csrfSessionless = true;
      return null;
    })
    .then(function (token) {
      csrfTokenPromise = null;
      return token;
    });

  return csrfTokenPromise;
}

/**
 * Absolute URL for an API path.
 * @param {string} path e.g. '/events'
 * @returns {string}
 */
function apiUrl(path) {
  if (!API_BASE_URL) return path;
  return API_BASE_URL.replace(/\/+$/, '') + path;
}

/**
 * Perform a JSON request against the API.
 *
 * @param {string} path    e.g. '/events'
 * @param {Object} [options]
 * @param {string} [options.method='GET']
 * @param {Object} [options.body]     JSON request payload
 * @param {boolean} [options.anonymous=false] skip the 401 redirect
 * @param {number} [options.timeoutMs] override API_REQUEST_TIMEOUT_MS
 * @returns {Promise<*>} resolves with the `data` field, or the
 *   resolved value of options.validate when it returns false
 * @throws {Error} with .code and .status set on failure
 */
async function request(path, options) {
  var opts = options || {};

  if (!API_BASE_URL) {
    throw new Error('API is not configured');
  }

  var init = {
    method: opts.method || 'GET',
    // Send the PHP session cookie. Requires the backend to echo a
    // matching Access-Control-Allow-Origin (see config/config.php).
    credentials: 'include',
    headers: { 'Accept': 'application/json' },
  };

  var stateChanging = isStateChangingMethod(init.method);
  var needsCsrf = stateChanging && !isCsrfExemptPath(path);

  // The token is kept in memory only, so a reload or a new tab starts
  // without one. Fetch it before the write goes out instead of sending a
  // request the server is certain to reject.
  if (needsCsrf && !getCsrfToken()) {
    await ensureCsrfToken();
  }

  if (stateChanging) {
    init.headers['X-Requested-With'] = 'XMLHttpRequest';
    // Attach CSRF token for state-changing requests
    var token = getCsrfToken();
    if (token) {
      init.headers['X-CSRF-Token'] = token;
    }
  }

  if (opts.body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(opts.body);
  }

  // A hung connection must not hang the UI. AbortController is available in
  // every supported browser; when it is missing the request simply keeps the
  // old behaviour instead of failing. The clock starts with the fetch, not
  // with the CSRF pre-flight above.
  var timeoutMs = typeof opts.timeoutMs === 'number' && opts.timeoutMs > 0
    ? opts.timeoutMs
    : API_REQUEST_TIMEOUT_MS;
  var controller = null;
  var timeoutTimer = null;
  var timedOut = false;
  if (typeof AbortController === 'function') {
    controller = new AbortController();
    init.signal = controller.signal;
    timeoutTimer = setTimeout(function () {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  }

  function stopTimeout() {
    if (timeoutTimer) clearTimeout(timeoutTimer);
    timeoutTimer = null;
  }

  function timeoutError() {
    apiOffline = true;
    var timeout = new Error('The server took too long to respond. Please try again.');
    timeout.code = 'timeout';
    timeout.status = 0;
    return timeout;
  }

  var response;
  try {
    response = await fetch(apiUrl(path), init);
  } catch (networkError) {
    stopTimeout();
    if (timedOut) throw timeoutError();
    apiOffline = true;
    var offline = new Error('Cannot reach the server. Check that the backend is running.');
    offline.code = 'network_error';
    throw offline;
  }

  var payload = null;
  try {
    payload = await response.json();
  } catch {
    stopTimeout();
    // Aborting during the body read looks like a parse failure; report the
    // real cause instead of blaming the payload.
    if (timedOut) throw timeoutError();
    // A non-JSON body means something other than the API answered
    // (a PHP notice, a proxy error page).
    var malformed = new Error('The server returned an unexpected response.');
    malformed.code = 'invalid_response';
    throw malformed;
  }
  stopTimeout();

  if (!response.ok) {
    var detail = payload && payload.error ? payload.error : null;
    var error = new Error(detail ? detail.message : 'Request failed.');
    error.code = detail ? detail.code : 'http_error';
    error.status = response.status;
    // Optional diagnostics (for example fingerprint score/threshold/finger)
    // are exposed for ?debug=1; normal UI copy never reads them.
    error.details = detail && detail.details ? detail.details : null;

    // A token can go stale while the session stays valid (server-side
    // rotation, or another tab refreshing it). Recover once and replay
    // this same write; the flag stops a permanent 403 from looping.
    if (error.code === 'csrf_rejected' && needsCsrf && !opts.csrfRetried) {
      clearCsrfToken();
      await ensureCsrfToken();
      if (getCsrfToken()) {
        return request(path, Object.assign({}, opts, { csrfRetried: true }));
      }
    }

    // 401 means the PHP session expired. Only bounce to login for
    // calls the user initiated, never for a background probe.
    if (response.status === 401 && !opts.anonymous) {
      redirectToLogin();
    }
    throw error;
  }

  apiOnline = true;
  apiOffline = false;

  var data = payload && Object.prototype.hasOwnProperty.call(payload, 'data')
    ? payload.data
    : payload;

  if (typeof opts.validate === 'function' && !opts.validate(data)) {
    var invalid = new Error('The server response was missing required fields.');
    invalid.code = 'invalid_response';
    throw invalid;
  }

  return data;
}

/**
 * Send the browser to the login page, preserving where the user was.
 * Defined in auth.js; guarded because the kiosk does not load auth.js —
 * it keeps its own lock overlay instead of navigating away.
 */
function redirectToLogin() {
  if (typeof clearSession === 'function') clearSession();
  if (typeof pageUrl === 'function') {
    window.location.href = pageUrl('login');
  }
}

/**
 * Whether the app should read through the backend.
 *
 * True only when a base URL is configured and the backend answered a
 * health check. Until then the prototype keeps using localStorage.
 * @returns {Promise<boolean>}
 */
/**
 * Prime the localStorage cache from the backend.
 *
 * Every page reads its data through synchronous accessors such as
 * getEvents(), so rather than converting all of them to async this pulls
 * the collections the API can serve into the same keys the accessors read.
 * A page load after login therefore behaves identically whether the data
 * came from the database or from the seed data.
 *
 * Deliberately never throws: a partial backend must not block sign-in.
 * The return value lets the caller report what did not load, because
 * silently serving demo data as though it were real data is the one
 * failure mode worth surfacing.
 *
 * @returns {Promise<{synced: string[], failed: string[]}>}
 */
async function hydrateFromApi() {
  var result = { synced: [], failed: [] };
  if (!isApiEnabled()) return result;

  // Sequential on purpose: these share one PHP session, and a 401 mid-run
  // should surface as a clean failure rather than five parallel redirects.
  var jobs = [
    ['users', function () { return api.listUsers(); }, 'setUsers'],
    ['events', function () { return api.listEvents(); }, 'setEvents'],
    ['announcements', function () { return api.listAnnouncements(); }, 'setAnnouncements'],
    ['attendance', function () { return api.listAttendance(); }, 'setAttendance'],
    ['sanctions', function () { return api.listSanctions(); }, 'setSanctions'],
    ['reenrollment requests', function () { return api.listReenrollmentRequests(); }, 'setReenrollmentRequests'],
    ['audit logs', function () { return api.listAuditLogs(50); }, 'setAuditLogs'],
  ];

  // /reports/sanctions and /audit-logs are staff-only. Requesting them as a
  // student is a guaranteed 403, which used to surface as a login error toast
  // even though every student-readable collection had synced correctly.
  var viewer = typeof getCurrentUser === 'function' ? getCurrentUser() : null;
  if (viewer && viewer.role === 'student') {
    jobs = jobs.filter(function (job) {
      return job[0] !== 'sanctions' && job[0] !== 'audit logs';
    });
  }

  // Login waits for this function, so one slow collection must not hold the
  // redirect hostage. Each job gets only the time left in the overall budget;
  // the rest are reported as failed so the caller can still enter the app.
  var HYDRATION_BUDGET_MS = 10000;
  var deadline = Date.now() + HYDRATION_BUDGET_MS;

  function withinBudget(promise, ms, label) {
    if (!(ms > 0)) {
      return Promise.reject(new Error(label + ' skipped: hydration budget exceeded'));
    }
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        reject(new Error(label + ' timed out'));
      }, ms);
      promise.then(
        function (value) { clearTimeout(timer); resolve(value); },
        function (error) { clearTimeout(timer); reject(error); }
      );
    });
  }

  for (var i = 0; i < jobs.length; i++) {
    var name = jobs[i][0];
    try {
      var rows = await withinBudget(jobs[i][1](), deadline - Date.now(), name);
      if (!Array.isArray(rows)) throw new Error('expected a list');
      // Resolved by name at call time: data.js is not loaded when this
      // file is parsed, but it always is by the time we run.
      var store = window[jobs[i][2]];
      if (typeof store !== 'function') throw new Error('accessor missing');
      store(rows);
      // Repair legacy school/program values in the local cache. The same
      // normalization happens on every server read, so this is belt-and-braces.
      if (jobs[i][2] === 'setUsers' && typeof backfillStudentOrg === 'function') {
        backfillStudentOrg();
      }
      result.synced.push(name);
    } catch (err) {
      // Keep the collection name in the result for the UI, and the real
      // reason in the console so a timeout is distinguishable from a 403.
      console.warn('[api] Could not load ' + name + ':', err);
      result.failed.push(name);
    }
  }
  return result;
}

/* ── Endpoint helpers ────────────────────────────────────────── */

/**
 * Add one hour to an 'HH:MM' string, wrapping past midnight.
 * @param {string} hhmm
 * @returns {string}
 */
function addHour(hhmm) {
  var parts = String(hhmm).split(':');
  var minutes = (Number(parts[0]) || 0) * 60 + (Number(parts[1]) || 0) + 60;
  var hh = Math.floor(minutes / 60) % 24;
  var mm = minutes % 60;
  return String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0');
}

var api = {
  login: function (email, password) {
    // /auth/login is exempt from the token check, so sign in first and then
    // collect the session token for the writes that follow.
    return request('/auth/login', {
      method: 'POST',
      body: { email: email, password: password },
      anonymous: true,
      validate: function (user) {
        return user && user.id && user.role;
      },
    }).then(function (user) {
      // A successful login opens a new session. An earlier probe may have
      // cached "no session", so clear that before asking for the token.
      csrfSessionless = false;
      // Best effort with a short deadline: a slow or unavailable token
      // endpoint must never keep the user on the login screen. The
      // dashboard's /auth/me probe warms the token again if this fails.
      return ensureCsrfToken(5000).then(function () {
        return user;
      });
    });
  },

  /**
   * Submit a student self-registration. The account is created with
   * pending status and no session, so the caller must not redirect.
   */
  registerStudent: function (student) {
    return request('/auth/register', {
      method: 'POST',
      body: student,
      anonymous: true,
      validate: function (user) {
        return user && user.id && user.role === 'student';
      },
    });
  },

  /**
   * Verify the OTP sent to a pending student's email.
   */
  verifyOtp: function (email, otp) {
    return request('/auth/verify-otp', {
      method: 'POST',
      body: { email: email, otp: otp },
      anonymous: true,
    });
  },

  logout: function () {
    // Always clear locally, even if the server call fails.
    return request('/auth/logout', { method: 'POST', anonymous: true })
      .catch(function () { return { ok: true }; })
      .finally(function () {
        clearCsrfToken();
      });
  },

  me: function () {
    return request('/auth/me', { anonymous: true }).then(function (response) {
      // Warm the token as soon as a page confirms its session, so the first
      // write after a reload does not need an extra round trip. Best effort:
      // a signed-out visitor simply gets no token.
      var user = response && Object.prototype.hasOwnProperty.call(response, 'user')
        ? response.user
        : response;
      if (user && user.id) ensureCsrfToken();
      return response;
    });
  },

  changePassword: function (currentPassword, newPassword) {
    // anonymous: a wrong current password is a 401 too, but it must not
    // bounce the user out of the forced-change screen.
    return request('/auth/password', {
      method: 'POST',
      body: { currentPassword: currentPassword, newPassword: newPassword },
      anonymous: true,
    });
  },

  forgotPassword: function (email) {
    return request('/auth/forgot-password', {
      method: 'POST',
      body: { email: email },
      anonymous: true,
    });
  },

  resetPassword: function (email, otp, password) {
    return request('/auth/reset-password', {
      method: 'POST',
      body: { email: email, otp: otp, password: password },
      anonymous: true,
    });
  },

  listUsers: function (status, role) {
    var params = [];
    if (status) params.push('status=' + encodeURIComponent(status));
    if (role) params.push('role=' + encodeURIComponent(role));
    var query = params.length ? '?' + params.join('&') : '';
    return request('/users' + query, { validate: Array.isArray });
  },

  updateUserStatus: function (userId, status) {
    return request('/users/' + encodeURIComponent(userId) + '/status', {
      method: 'PATCH',
      body: { status: status },
      validate: function (user) {
        return !!user && user.id !== undefined && !!user.role;
      },
    });
  },

  updateStudentProfile: function (userId, profile) {
    return request('/users/' + encodeURIComponent(userId) + '/profile', {
      method: 'PATCH',
      body: profile,
      validate: function (user) { return !!user && user.id !== undefined && user.role === 'student'; },
    });
  },

  /**
   * Store the fingerprint images captured by the DigitalPersona Web SDK
   * against a student profile. Admin and SSC-officer sessions only. The
   * server turns each image into a template and discards the image.
   *
   * @param {number|string} studentId user id of the student
   * @param {string} finger stable key such as `left-thumb`
   * @param {string[]} fingerprintImages base64 PNG samples for that finger
   * @returns {Promise<{ok:boolean,studentId:number,studentName:string,fingerprintEnrolled:boolean}>}
   */
  enrollFingerprint: function (studentId, finger, fingerprintImages) {
    return request('/users/enroll-fingerprint', {
      method: 'POST',
      // Template extraction runs per image; give the matcher longer than a
      // normal CRUD call before the client gives up.
      timeoutMs: 30000,
      body: {
        studentId: studentId,
        finger: finger,
        images: fingerprintImages,
      },
      validate: function (result) {
        return !!result && result.ok === true && Number.isInteger(result.fingerprintFingersCompleted);
      },
    });
  },

  /**
   * Reset a student's enrolled fingerprint templates and status to 0/10.
   * Admin and SSC-officer sessions only.
   *
   * @param {number|string} studentId user id of the student
   * @returns {Promise<Object>}
   */
  resetStudentFingerprint: function (studentId) {
    return request('/users/' + encodeURIComponent(studentId) + '/fingerprint', {
      method: 'DELETE',
    });
  },

  createOfficer: function (officer) {
    return request('/users/officers', {
      method: 'POST',
      body: officer,
      validate: function (user) {
        return !!user && user.id !== undefined && user.role === 'ssc-officer';
      },
    });
  },

  listEvents: function () {
    return request('/events', { validate: Array.isArray });
  },

  listAnnouncements: function () {
    return request('/announcements', { validate: Array.isArray });
  },

  /**
   * Translate a UI event into the API's shape.
   *
   * The event form speaks the dashboard's vocabulary (major/minor,
   * location, a single time) while the schema uses mandatory/optional
   * and venue. Doing the translation in one place keeps the mapper in
   * Repository.php and this function as exact inverses.
   *
   * @param {Object} event a UI event object
   * @param {string} [endTime] 'HH:MM'; defaults to one hour after start
   * @returns {Object} request body for POST/PATCH /events
   */
  toEventPayload: function (event, endTime) {
    var dynamic = event && event._dynamicTimes ? event._dynamicTimes : {};
    var start = dynamic.startTime || (event && (event.startTime || event.time)) || '00:00';
    var end = dynamic.endTime || (event && event.endTime) || endTime;
    if (!end || end === '') {
      end = addHour(start);
    }
    return {
      name: event.name,
      date: event.date,
      startTime: start,
      endTime: end,
      venue: event.location,
      // Mandatory (attendance required) and major/minor (report grouping)
      // are separate fields. Older local events only carry `type`, so fall
      // back to the original inversion when `mandatory` is absent.
      eventType: event.mandatory === true
        ? 'mandatory'
        : (event.type === 'major' ? 'mandatory' : 'optional'),
      eventCategory: event.category || event.type || (event.mandatory === true ? 'major' : 'minor'),
      semester: event.semester || 'N/A',
      targetDepartment: event.targetDepartment || null,
      attendanceType: event.attendanceType || 'single',
      description: event.description || null,
    };
  },

  createEvent: function (event) {
    return request('/events', { method: 'POST', body: api.toEventPayload(event) });
  },

  updateEvent: function (id, payload) {
    return request('/events/' + encodeURIComponent(id), { method: 'PATCH', body: payload });
  },

  deleteEvent: function (id) {
    return request('/events/' + encodeURIComponent(id), { method: 'DELETE' });
  },

  listAttendance: function (eventId) {
    var query = eventId ? '?event_id=' + encodeURIComponent(eventId) : '';
    return request('/attendance' + query, { validate: Array.isArray });
  },

  /**
   * Paginated attendance history for the signed-in student. Unlike
   * listAttendance(), this includes absence rows for ended events with no
   * check-in and returns {items, page, limit, total, totalPages, hasMore}.
   *
   * @param {{page?:number,limit?:number,sort?:string}} [params]
   */
  getMyAttendance: function (params) {
    var p = params || {};
    var query = [];
    if (p.page) query.push('page=' + encodeURIComponent(p.page));
    if (p.limit) query.push('limit=' + encodeURIComponent(p.limit));
    if (p.sort) query.push('sort=' + encodeURIComponent(p.sort));
    return request('/me/attendance' + (query.length ? '?' + query.join('&') : ''), {
      validate: function (result) { return !!result && Array.isArray(result.items); },
    });
  },

  /**
   * Fetch the sanction matrix for the reports page. The matrix is computed
   * purely from absence counts — it is not a list of manual sanction records.
   * Hydrating it on login keeps the reports page fast offline.
   * @returns {Promise<Array>}
   */
  listSanctions: function () {
    // The /reports/sanctions endpoint returns {events, students}; we store
    // the students array (which carries forSanction flags) in the cache.
    return request('/reports/sanctions', {
      validate: function (report) {
        return !!report && Array.isArray(report.students);
      },
    }).then(function (report) { return report.students; });
  },

  /**
   * Staff report rows, optionally narrowed by event and student org fields.
   * Empty filters are omitted so the endpoint treats them as "all".
   *
   * @param {{eventId?:string|number,department?:string,program?:string,yearLevel?:string}} filters
   * @returns {Promise<Array>}
   */
  attendanceReport: function (filters) {
    var f = filters || {};
    var params = [];
    if (f.eventId) params.push('eventId=' + encodeURIComponent(f.eventId));
    if (f.school) params.push('school=' + encodeURIComponent(f.school));
    if (f.department) params.push('department=' + encodeURIComponent(f.department));
    if (f.program) params.push('program=' + encodeURIComponent(f.program));
    if (f.yearLevel) params.push('yearLevel=' + encodeURIComponent(f.yearLevel));
    if (f.semester) params.push('semester=' + encodeURIComponent(f.semester));
    return request('/reports/attendance' + (params.length ? '?' + params.join('&') : ''), {
      validate: Array.isArray,
    });
  },

  /**
   * Staff semester attendance matrix. Returns the events in the selected
   * scope plus one row per active student, including per-event attendance
   * flags and sanction/absence totals. Pass eventIds to scope it to several
   * events, or from/to to scope it to an inclusive date range.
   *
   * @param {{eventIds?:Array<string|number>,eventId?:string|number,from?:string,to?:string}} [filters]
   * @returns {Promise<{range:Object,events:Array,students:Array}>}
   */
  sanctionsReport: function (filters) {
    var f = filters || {};
    var params = [];
    var eventIds = Array.isArray(f.eventIds) ? f.eventIds : [];
    if (!eventIds.length && f.eventId) eventIds = [f.eventId];
    eventIds.forEach(function (eventId) {
      if (eventId !== '' && eventId !== null && eventId !== undefined) {
        params.push('eventIds[]=' + encodeURIComponent(eventId));
      }
    });
    if (f.from) params.push('from=' + encodeURIComponent(f.from));
    if (f.to) params.push('to=' + encodeURIComponent(f.to));
    if (f.semester) params.push('semester=' + encodeURIComponent(f.semester));
    if (f.department) params.push('department=' + encodeURIComponent(f.department));
    if (f.program) params.push('program=' + encodeURIComponent(f.program));
    return request('/reports/sanctions' + (params.length ? '?' + params.join('&') : ''), {
      validate: function (report) {
        return !!report && Array.isArray(report.events) && Array.isArray(report.students);
      },
    });
  },

  notifySanctionedStudents: function () {
    return request('/reports/sanctions/notify', {
      method: 'POST',
    });
  },

  listAttendanceCorrections: function () {
    return request('/attendance-corrections', { validate: Array.isArray });
  },

  /**
   * Paginated correction history for the signed-in student.
   *
   * @param {{page?:number,limit?:number}} [params]
   */
  getMyCorrectionRequests: function (params) {
    var p = params || {};
    var query = [];
    if (p.page) query.push('page=' + encodeURIComponent(p.page));
    if (p.limit) query.push('limit=' + encodeURIComponent(p.limit));
    return request('/me/correction-requests' + (query.length ? '?' + query.join('&') : ''), {
      validate: function (result) { return !!result && Array.isArray(result.items); },
    });
  },

  /** Withdraw one of the signed-in student's pending correction requests. */
  withdrawCorrectionRequest: function (id) {
    return request('/me/correction-requests/' + encodeURIComponent(id) + '/withdraw', {
      method: 'POST',
    });
  },

  /**
   * Fetch one correction request's proof image on demand. The list
   * endpoint only returns hasProof, so the base64 payload stays out of
   * page loads and review responses.
   *
   * @param {number|string} requestId
   * @returns {Promise<{proofImage:string}>}
   */
  attendanceCorrectionProof: function (requestId) {
    return request('/attendance-corrections/' + encodeURIComponent(requestId) + '/proof', {
      validate: function (result) {
        return !!result && typeof result.proofImage === 'string';
      },
    });
  },

  submitAttendanceCorrection: function (eventId, checkInTime, reason, proofImage) {
    return request('/attendance-corrections', {
      method: 'POST',
      body: { eventId: eventId, checkInTime: checkInTime, reason: reason, proofImage: proofImage },
    });
  },

  reviewAttendanceCorrection: function (id, decision, notes) {
    return request('/attendance-corrections/' + encodeURIComponent(id) + '/review', {
      method: 'PATCH',
      body: { decision: decision, notes: notes || '' },
    });
  },

  listAuditLogs: function (limit) {
    var params = limit ? '?limit=' + encodeURIComponent(limit) : '';
    return request('/audit-logs' + params, { validate: Array.isArray });
  },

  listStations: function () {
    return request('/stations', { validate: Array.isArray });
  },

  createStation: function (station) {
    return request('/stations', { method: 'POST', body: station });
  },

  deleteStation: function (id) {
    return request('/stations/' + encodeURIComponent(id), { method: 'DELETE' });
  },

  heartbeatStation: function (id) {
    return request('/stations/' + encodeURIComponent(id) + '/heartbeat', { method: 'POST', anonymous: true });
  },



  /**
   * Match a captured fingerprint against the student candidates found by
   * the kiosk ID and record check-in or check-out.
   *
   * @param {number|string} eventId
   * @param {string} studentIdNumber 5 digits or full YYYY-NNNNN
   * @param {string} fingerprintImage one base64 PNG sample
   * @param {string} [action='in'] 'in' or 'out'
   * @returns {Promise<Object>} the attendance row plus studentName/action
   */
  fingerprintCheckIn: function (eventId, studentIdNumber, fingerprintImage, action) {
    return request('/attendance/fingerprint', {
      method: 'POST',
      anonymous: true,
      // Matching runs against the stored templates; allow more time than a
      // plain read so a slow match is not reported as a network failure.
      timeoutMs: 30000,
      body: {
        eventId: eventId,
        studentIdNumber: studentIdNumber,
        image: fingerprintImage,
        action: action === 'out' ? 'out' : 'in',
      },
      validate: function (row) {
        return !!row && row.studentId !== undefined && typeof row.studentName === 'string';
      },
    });
  },

  /**
   * Encode a captured fingerprint sample as base64 for transport.
   *
   * The Web SDK returns a PNG sample as { Data, ... } where Data is a
   * Uint8Array of image bytes. Base64 conversion is done in small chunks so
   * a full-size capture cannot exceed the argument limit of
   * String.fromCharCode.apply (which throws RangeError). The value is never
   * logged, stored, or rendered.
   *
   * @param {Object} sample
   * @returns {string|null} base64 image, or null when there is no data
   */
  encodeFingerprintSample: function (sample) {
    if (!sample) return null;
    const data = sample.Data != null ? sample.Data : sample;
    if (typeof data === 'string') return data.length ? data : null;

    let bytes;
    if (data instanceof Uint8Array) {
      bytes = data;
    } else if (ArrayBuffer.isView(data)) {
      bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    } else if (typeof ArrayBuffer !== 'undefined' && data instanceof ArrayBuffer) {
      bytes = new Uint8Array(data);
    } else if (Array.isArray(data)) {
      bytes = Uint8Array.from(data);
    } else {
      return null;
    }
    if (!bytes.length) return null;

    const chunks = [];
    const chunkSize = 0x8000;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      chunks.push(String.fromCharCode.apply(null, bytes.subarray(offset, offset + chunkSize)));
    }
    try {
      return btoa(chunks.join(''));
    } catch (error) {
      return null;
    }
  },

  manualCheckIn: function (eventId, studentId, action) {
    return request('/attendance/manual', {
      method: 'POST',
      anonymous: true,
      body: {
        eventId: eventId,
        studentId: studentId,
        action: action === 'out' ? 'out' : 'in',
      },
    });
  },

  listReenrollmentRequests: function (studentId) {
    var query = studentId ? '?student_id=' + encodeURIComponent(studentId) : '';
    return request('/reenrollment-requests' + query, { validate: Array.isArray });
  },

  submitReenrollmentRequest: function (reason) {
    return request('/reenrollment-requests', { method: 'POST', body: { reason: reason } });
  },

  reviewReenrollmentRequest: function (id, decision) {
    return request('/reenrollment-requests/' + encodeURIComponent(id) + '/review', {
      method: 'PATCH', body: { decision: decision },
    });
  },

  /**
   * Update the signed-in student's own contact details (email, contactNumber).
   * Academic fields are read-only on the student profile page; the
   * registrar handles those.
   */
  updateOwnProfile: function (input) {
    var payload = {
      email: input && input.email != null ? String(input.email).trim() : '',
    };

    // contactNumber is optional. Send null when the field is blank so the
    // backend clears it instead of rejecting an empty string, and omit the
    // key entirely when the caller did not supply it.
    if (input && Object.prototype.hasOwnProperty.call(input, 'contactNumber')) {
      var contact = input.contactNumber == null ? '' : String(input.contactNumber).trim();
      payload.contactNumber = contact === '' ? null : contact;
    }

    return request('/users/me/profile', {
      method: 'PATCH',
      body: payload,
      validate: function (result) {
        return !!result && typeof result.email === 'string';
      },
    });
  },

  /**
   * Deactivate the signed-in student's own account.
   */
  deactivateAccount: function () {
    return request('/users/me/deactivate', {
      method: 'POST',
    });
  },

  /**
   * Fetch the signed-in student's own sanction status and standing.
   */
  getMySanctions: function () {
    return request('/users/me/sanctions');
  },

  /**
   * Fetch current weather data for a city from the OpenWeatherMap API.
   *
   * The route is authenticated (session required) but the city is user-
   * supplied; the backend validates and forwards it. Results are passed
   * through to the caller as-is so the UI can shape its display.
   *
   * @param {string} city name of the city
   * @returns {Promise<Object>}
   */
  getWeather: function (city) {
    return request('/api/weather?city=' + encodeURIComponent(city), {
      validate: function (result) {
        return !!result && (result.main !== undefined || result.cod !== undefined);
      },
    });
  },
};
