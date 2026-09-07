// backend/src/controllers/notificationController.js
import {
  listNotifications,
  unreadCount,
  markRead,
  markAllRead,
  deleteNotification,
} from "../services/notificationService.js";

const handleResponse = (res, statusCode, message, data = null) =>
  res.status(statusCode).json({ statusCode, message, data });

// ── GET /api/notifications ────────────────────────────────────────────────────
// Query: ?unread=true&limit=20&before=<id>
//
// Returns the feed and the unread count together, so the bell badge and the
// dropdown stay consistent — fetching them separately can show "3 unread" above
// a list whose items are already read.
export const getNotifications = async (req, res, next) => {
  try {
    const userId = req.user.id;
    const [items, unread] = await Promise.all([
      listNotifications(userId, {
        unreadOnly: req.query.unread === "true",
        limit: parseInt(req.query.limit) || 20,
        before: req.query.before ? parseInt(req.query.before) : null,
      }),
      unreadCount(userId),
    ]);

    return handleResponse(res, 200, "Notifications retrieved", { items, unread });
  } catch (err) {
    next(err);
  }
};

// ── GET /api/notifications/unread-count ───────────────────────────────────────
// Lightweight endpoint for the badge poller — no joins, no payload.
export const getUnreadCount = async (req, res, next) => {
  try {
    const unread = await unreadCount(req.user.id);
    return handleResponse(res, 200, "Unread count retrieved", { unread });
  } catch (err) {
    next(err);
  }
};

// ── PATCH /api/notifications/read ─────────────────────────────────────────────
// Body: { ids: number[] }
export const markNotificationsRead = async (req, res, next) => {
  try {
    const ids = Array.isArray(req.body?.ids)
      ? req.body.ids.map(Number).filter(Number.isInteger)
      : [];
    if (!ids.length) return handleResponse(res, 400, "No notification ids supplied");

    const updated = await markRead(req.user.id, ids);
    const unread = await unreadCount(req.user.id);
    return handleResponse(res, 200, `${updated} marked as read`, { updated, unread });
  } catch (err) {
    next(err);
  }
};

// ── PATCH /api/notifications/read-all ─────────────────────────────────────────
export const markAllNotificationsRead = async (req, res, next) => {
  try {
    const updated = await markAllRead(req.user.id);
    return handleResponse(res, 200, `${updated} marked as read`, {
      updated,
      unread: 0,
    });
  } catch (err) {
    next(err);
  }
};

// ── DELETE /api/notifications/:id ─────────────────────────────────────────────
export const dismissNotification = async (req, res, next) => {
  try {
    const removed = await deleteNotification(req.user.id, parseInt(req.params.id));
    if (!removed) return handleResponse(res, 404, "Notification not found");

    const unread = await unreadCount(req.user.id);
    return handleResponse(res, 200, "Notification dismissed", { unread });
  } catch (err) {
    next(err);
  }
};