// backend/src/routes/notificationRoutes.js
import express from 'express';
import { requireAuth } from '../middlewares/authMiddleware.js';
import {
    getNotifications,
    getUnreadCount,
    markNotificationsRead,
    markAllNotificationsRead,
    dismissNotification,
} from '../controllers/notificationController.js';

const router = express.Router();

// Notifications are personal — every route is scoped to req.user.id inside the
// service, so no permission check beyond being signed in.
router.use(requireAuth);

// Static paths before any '/:id' route, otherwise Express matches them as an id.
router.get   ('/',             getNotifications);
router.get   ('/unread-count', getUnreadCount);
router.patch ('/read',         markNotificationsRead);
router.patch ('/read-all',     markAllNotificationsRead);
router.delete('/:id',          dismissNotification);

export default router;