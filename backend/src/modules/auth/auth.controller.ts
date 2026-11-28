import type { CookieOptions, Request, Response } from "express";
import config from "../../config";
import type { AuthenticatedRequest } from "../../middleware/auth";
import { AppError } from "../../utility/AppError";
import asyncHandler from "../../utility/asyncHandler";
import { AuthService } from "./auth.service";
import type { AuthResponse } from "./auth.interface";

const accessTokenCookieName = "accessToken";
const refreshTokenCookieName = "refreshToken";

const cookieBaseOptions: CookieOptions = {
    httpOnly: true,
    secure: config.node_env === "production",
    sameSite: config.node_env === "production" ? "none" : "lax",
    path: "/",
};

// "30m" / "7d" / "3600" (seconds, jsonwebtoken style) → milliseconds, so the
// cookie lives exactly as long as the JWT inside it instead of a hardcoded
// value that drifts when JWT_*_EXPIRES_IN changes.
const durationToMs = (value: string, fallbackMs: number) => {
    const match = /^(\d+)\s*(ms|s|m|h|d|w)?$/i.exec(value.trim());
    if (!match) {
        console.warn(`Unrecognised token lifetime "${value}", using ${fallbackMs}ms for the cookie`);
        return fallbackMs;
    }

    const amount = Number(match[1]);
    const unitMs: Record<string, number> = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };
    return amount * unitMs[(match[2] || "s").toLowerCase()]!;
};

const accessTokenCookieOptions: CookieOptions = {
    ...cookieBaseOptions,
    maxAge: durationToMs(config.jwt_access_expires_in, 30 * 60 * 1000),
};

// The 7-day refresh token is only needed by /auth/refresh-token and
// /auth/logout, so the browser only sends it there instead of on every API
// call (less exposure in logs, proxies and any future bug that echoes cookies).
const refreshTokenCookiePath = "/api/v1/auth";

const refreshTokenCookieOptions: CookieOptions = {
    ...cookieBaseOptions,
    path: refreshTokenCookiePath,
    maxAge: durationToMs(config.jwt_refresh_expires_in, 7 * 24 * 60 * 60 * 1000),
};

const setAuthCookies = (res: Response, tokens: Pick<AuthResponse, "accessToken" | "refreshToken">) => {
    res.cookie(accessTokenCookieName, tokens.accessToken, accessTokenCookieOptions);
    res.cookie(refreshTokenCookieName, tokens.refreshToken, refreshTokenCookieOptions);
    // Remove the refresh cookie older versions set on path "/", so browsers
    // don't keep sending a stale copy alongside the new one.
    res.clearCookie(refreshTokenCookieName, cookieBaseOptions);
};

const clearAuthCookies = (res: Response) => {
    res.clearCookie(accessTokenCookieName, cookieBaseOptions);
    res.clearCookie(refreshTokenCookieName, { ...cookieBaseOptions, path: refreshTokenCookiePath });
    res.clearCookie(refreshTokenCookieName, cookieBaseOptions);
};

const register = asyncHandler(async (req: Request, res: Response) => {
    const result = await AuthService.register(req.body);
    setAuthCookies(res, result);

    res.status(201).json({
        success: true,
        message: "Registration successful",
        data: { user: result.user },
    });
});

const login = asyncHandler(async (req: Request, res: Response) => {
    const result = await AuthService.login(req.body);
    setAuthCookies(res, result);

    res.status(200).json({
        success: true,
        message: "Login successful",
        data: { user: result.user },
    });
});

const forgotPassword = asyncHandler(async (req: Request, res: Response) => {
    const result = await AuthService.forgotPassword(req.body);

    // The reset token is delivered only by email. Returning it (or anything
    // that differs between known and unknown emails) would let anyone take
    // over an account or enumerate registered emails. For local testing
    // without SMTP, the token is printed to the server console in development.
    if (config.node_env === "development" && "resetToken" in result) {
        console.info(`[dev] Password reset token for ${req.body?.email}: ${result.resetToken}`);
    }

    res.status(200).json({
        success: true,
        message: result.message,
    });
});

const resetPassword = asyncHandler(async (req: Request, res: Response) => {
    const result = await AuthService.resetPassword(req.body);
    clearAuthCookies(res);

    res.status(200).json({
        success: true,
        message: result.message,
    });
});

const changePassword = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    if (!req.user?.id) {
        throw new AppError(401, "Unauthorized");
    }

    const result = await AuthService.changePassword(req.user.id, req.body);
    clearAuthCookies(res);

    res.status(200).json({
        success: true,
        message: result.message,
    });
});

const refreshToken = asyncHandler(async (req: Request, res: Response) => {
    const token = req.cookies?.[refreshTokenCookieName] as string | undefined;

    try {
        const result = await AuthService.refreshToken(token || "");
        setAuthCookies(res, result);

        res.status(200).json({
            success: true,
            message: "Token refreshed successfully",
            data: { user: result.user },
        });
    } catch (error) {
        clearAuthCookies(res);
        throw error;
    }
});

const logout = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const result = await AuthService.logout(req.user?.id);
    clearAuthCookies(res);

    res.status(200).json({
        success: true,
        message: result.message,
    });
});

const me = asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    if (!req.user?.id) {
        throw new AppError(401, "Unauthorized");
    }

    const user = await AuthService.getCurrentUser(req.user.id);

    res.status(200).json({
        success: true,
        message: "Current user fetched successfully",
        data: { user },
    });
});

export const AuthController = {
    register,
    login,
    forgotPassword,
    resetPassword,
    changePassword,
    refreshToken,
    logout,
    me,
};
