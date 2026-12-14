import dotenv from 'dotenv';
dotenv.config();

const isDev = process.env.NODE_ENV !== 'production';

/**
 * Central error handler.
 *
 * Previously this returned 500 with a generic message for EVERY error, which
 * meant a 422 from LHDN carrying per-field rejection detail reached the user as
 * "An unexpected error occurred" — the one thing they could not act on.
 *
 * Errors thrown by our services carry a `statusCode`, and LHDN errors also
 * carry `lhdnError` with the validation steps that failed. Both are passed
 * through so the UI can show something useful.
 */
/**
 * Database and network failures that reach here unhandled, put in words a
 * user can act on. PostgreSQL errors carry a five-character SQLSTATE code;
 * connection failures carry a Node error code.
 */
const DB_UNREACHABLE = new Set(['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'ECONNRESET', '57P01', '57P03', '53300', '08000', '08001', '08003', '08006']);
const explainKnownFailure = (err) => {
  const code = String(err.code || '');
  if (DB_UNREACHABLE.has(code) || /Connection terminated|timeout exceeded when trying to connect/i.test(err.message || ''))
    return { status: 503, message: 'The database is not reachable right now, so nothing was saved. Try again in a minute; if it keeps happening, tell your administrator.' };
  if (code === '57014')
    return { status: 503, message: 'This took too long and was stopped, so nothing was saved. Try again, or narrow the search or date range.' };
  if (code === '23505')
    return { status: 409, message: 'A record with the same number or details already exists. Change the number (or refresh it) and save again.' };
  if (code === '23503')
    return { status: 409, message: 'This record is linked to others (for example a client used on invoices), so it cannot be changed or removed this way.' };
  if (code === '23502' || code === '23514')
    return { status: 400, message: `A required value is missing or not allowed${err.column ? ` (${err.column})` : ''}. Check the form and save again.` };
  if (code === '22P02' || code === '22003' || code === '22007' || code === '22008')
    return { status: 400, message: 'A number or date in the request is not in a valid format. Check the form and save again.' };
  if (err.type === 'entity.too.large')
    return { status: 413, message: 'The upload is too large. Attach smaller files, or fewer at a time.' };
  if (err.type === 'entity.parse.failed')
    return { status: 400, message: 'The request could not be read. Refresh the page and try again.' };
  return null;
};

const errorHandling = (err, req, res, next) => {
  const known = !err.statusCode && !err.status ? explainKnownFailure(err) : null;
  const status = known?.status || Number(err.statusCode || err.status) || 500;
  // A status set on purpose by our own code (LHDN, AI service) comes with a
  // message written for the user; only truly unexpected errors are hidden.
  const ownMessage = known?.message || (err.statusCode || err.status ? err.message : null);

  // Only unexpected failures deserve a stack trace in the log; a 422 validation
  // rejection is a normal outcome, not a crash.
  if (status >= 500 && !known) {
    console.error(err.stack || err);
  } else {
    console.warn(`${status} ${req.method} ${req.originalUrl} — ${err.message}`);
  }

  const body = {
    statusCode: status,
    message:
      ownMessage ||
      'Something went wrong on the server and the request was not completed. Try again; if it keeps happening, tell your administrator.',
    data: null,
  };

  // LHDN's structured rejection detail — the validation steps that failed and
  // which field each one points at.
  if (err.lhdnError) {
    body.data = { lhdnError: err.lhdnError };
  }
  if (err.errors) {
    body.data = { ...(body.data || {}), errors: err.errors };
  }
  if (err.retryAfter) {
    res.set('Retry-After', String(err.retryAfter));
    body.data = { ...(body.data || {}), retryAfter: err.retryAfter };
  }
  // A document LHDN accepted but has not finished validating is not a failure.
  if (err.pending) {
    body.data = { ...(body.data || {}), pending: true };
  }

  if (isDev && status >= 500) {
    body.error = err.message;
  }

  res.status(status).json(body);
};

export default errorHandling;