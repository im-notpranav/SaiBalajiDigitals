import { Router } from "express";
import { login, logout, getMe, switchRole } from "../controllers/auth.controller";
import { authenticate } from "../middlewares/auth.middleware";
import rateLimit from "express-rate-limit";
import { clientIpKey, loginKey } from "../utils/rate-limit";

const router = Router();

// Only failures count, so a whole office signing in at nine is never turned away.
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyGenerator: loginKey,
  skipSuccessfulRequests: true,
  message: { message: "Too many login attempts. Please try again in 15 minutes." },
});

// The ceiling for one address guessing across many usernames.
const loginAddressLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 100,
  keyGenerator: clientIpKey,
  skipSuccessfulRequests: true,
  message: { message: "Too many login attempts. Please try again in 15 minutes." },
});

router.post("/login", loginAddressLimiter, loginLimiter, login);
router.post("/logout", logout);
// "Who am I?" is asked on every page load, including the login page. With no
// session cookie at all the honest answer is "nobody", not an error — a 401 here
// shows up red in the console of every visitor who simply hasn't signed in yet.
router.get("/me", (req, res, next) => (req.cookies?.token ? next() : res.json({ user: null })), authenticate, getMe);

// Combined roles (D16): switch the session to another role the person holds.
router.post("/switch-role", authenticate, switchRole);

export default router;
