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
const errorHandling = (err, req, res, next) => {
  const status = Number(err.statusCode || err.status) || 500;

  // Only unexpected failures deserve a stack trace in the log; a 422 validation
  // rejection is a normal outcome, not a crash.
  if (status >= 500) {
    console.error(err.stack || err);
  } else {
    console.warn(`${status} ${req.method} ${req.originalUrl} — ${err.message}`);
  }

  const body = {
    statusCode: status,
    message:
      status >= 500
        ? 'An unexpected error occurred. Please try again later.'
        : err.message,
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