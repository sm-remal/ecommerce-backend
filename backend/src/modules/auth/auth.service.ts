import bcrypt from "bcrypt";
import crypto from "node:crypto";
import jwt, { type JwtPayload, type Secret, type SignOptions } from "jsonwebtoken";
import config from "../../config";
import { prisma } from "../../lib/prisma";
import { AppError } from "../../utility/AppError";
import { isEmailConfigured, sendEmailSafely } from "../../utility/sendEmail";
import { loginThrottle } from "../../middleware/security";
import type {
    AuthResponse,
    AuthTokens,
    AuthUser,
    ChangePasswordPayload,
    ForgotPasswordPayload,
    LoginPayload,
    RegisterPayload,
    ResetPasswordPayload,
} from "./auth.interface";

type TokenPayload = JwtPayload & {
    userId: string;
    email: string;
};

const requireEnv = (value: string | undefined, name: string): string => {
    if (!value) {
        throw new AppError(500, `${name} is not configured`);
    }

    return value;
};

const normalizeEmail = (email: string) => email.trim().toLowerCase();

const validateEmail = (email: string) => {
    const isValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
    if (!isValid) {
        throw new AppError(400, "Valid email is required");
    }
};

const validatePassword = (password: string, fieldName = "Password") => {
    if (!password || password.length < 8) {
        throw new AppError(400, `${fieldName} must be at least 8 characters`);
    }
};

const mapUser = (user: {
    id: string;
    name: string;
    email: string;
    phone: string | null;
    avatar: string | null;
    type: string;
    status: string;
    lastLogin: Date | null;
    createdAt: Date;
    updatedAt: Date;
}): AuthUser => ({
    id: user.id,
    name: user.name,
    email: user.email,
    phone: user.phone,
    avatar: user.avatar,
    type: user.type,
    status: user.status,
    lastLogin: user.lastLogin,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
});

const getCurrentUser = async (userId: string): Promise<AuthUser> => {
    try {
        const user = await prisma.user.findUnique({
            where: { id: userId },
        });

        if (!user) {
            throw new AppError(404, "User not found");
        }

        return mapUser(user);
    } catch (error) {
        throw error;
    }
};

const getSaltRounds = () => Number(config.bcrypt_salt_rounds || 12);

// Hash of a random value with the real cost factor, computed once; used to
// make "unknown email" logins take as long as "wrong password" ones.
let dummyPasswordHash: Promise<string> | undefined;
const getDummyPasswordHash = () => {
    dummyPasswordHash ??= bcrypt.hash(crypto.randomBytes(16).toString("hex"), getSaltRounds());
    return dummyPasswordHash;
};

const getAccessSecret = () => requireEnv(config.jwt_access_secrete, "JWT_ACCESS_SECRETE");

const getRefreshSecret = () => requireEnv(config.jwt_refresh_secrete, "JWT_REFRESH_SECRETE");

const signToken = (
    payload: TokenPayload,
    secret: string,
    expiresIn: SignOptions["expiresIn"],
) => jwt.sign(payload, secret as Secret, { expiresIn } as SignOptions);

const createTokens = (user: { id: string; email: string }): AuthTokens => {
    const payload = {
        userId: user.id,
        email: user.email,
    };

    return {
        accessToken: signToken(
            payload,
            getAccessSecret(),
            (config.jwt_access_expires_in || "30m") as SignOptions["expiresIn"],
        ),
        refreshToken: signToken(
            payload,
            getRefreshSecret(),
            (config.jwt_refresh_expires_in || "7d") as SignOptions["expiresIn"],
        ),
    };
};

const hashToken = (token: string) => crypto.createHash("sha256").update(token).digest("hex");

// Refresh tokens are hashed with SHA-256, not bcrypt: bcrypt only reads the
// first 72 bytes, and every JWT for the same user shares that prefix (header +
// userId), so any old token would match the stored hash and rotation would fail.
const isRefreshTokenHashMatch = (token: string, storedHash: string) => {
    const tokenHash = Buffer.from(hashToken(token), "hex");
    const stored = Buffer.from(storedHash, "hex");

    return tokenHash.length === stored.length && crypto.timingSafeEqual(tokenHash, stored);
};

const saveRefreshToken = async (userId: string, refreshToken: string) => {
    const refreshTokenHash = hashToken(refreshToken);

    await prisma.user.update({
        where: { id: userId },
        data: { refreshTokenHash },
    });
};

const buildAuthResponse = async (user: AuthUser): Promise<AuthResponse> => {
    const tokens = createTokens(user);
    await saveRefreshToken(user.id, tokens.refreshToken);

    return {
        user,
        ...tokens,
    };
};

const register = async (payload: RegisterPayload): Promise<AuthResponse> => {
    try {
        const name = payload.name?.trim();
        const email = normalizeEmail(payload.email || "");
        const phone = payload.phone?.trim();

        if (!name) {
            throw new AppError(400, "Name is required");
        }

        validateEmail(email);
        validatePassword(payload.password);

        const existingUser = await prisma.user.findUnique({ where: { email } });
        if (existingUser) {
            throw new AppError(409, "Email already registered");
        }

        const password = await bcrypt.hash(payload.password, getSaltRounds());
        const user = await prisma.user.create({
            data: {
                name,
                email,
                phone: phone || null,
                password,
            },
        });

        return buildAuthResponse(mapUser(user));
    } catch (error) {
        throw error;
    }
};

const login = async (payload: LoginPayload): Promise<AuthResponse> => {
    try {
        const email = normalizeEmail(payload.email || "");
        validateEmail(email);

        if (!payload.password) {
            throw new AppError(400, "Password is required");
        }

        // Checked before bcrypt: a locked account doesn't even get a guess.
        await loginThrottle.assertNotLocked(email);

        const user = await prisma.user.findUnique({ where: { email } });

        // Always run one bcrypt compare, even for unknown emails, so response
        // time doesn't reveal which emails are registered.
        const isPasswordValid = await bcrypt.compare(payload.password, user?.password ?? await getDummyPasswordHash());
        if (!user || !isPasswordValid) {
            await loginThrottle.recordFailure(email);
            throw new AppError(401, "Invalid email or password");
        }

        await loginThrottle.reset(email);

        // Only after the password is proven: otherwise "Account is not active"
        // would confirm to anyone that the email exists.
        if (user.status !== "ACTIVE") {
            throw new AppError(403, "Account is not active");
        }

        const updatedUser = await prisma.user.update({
            where: { id: user.id },
            data: { lastLogin: new Date() },
        });

        return buildAuthResponse(mapUser(updatedUser));
    } catch (error) {
        throw error;
    }
};

const escapeHtml = (value: string) => value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const buildPasswordResetLink = (resetToken: string) => {
    const firstAppUrl = config.app_url?.split(",").map((url) => url.trim()).find(Boolean);
    const baseUrl = config.password_reset_url || (firstAppUrl ? `${firstAppUrl.replace(/\/+$/, "")}/reset-password` : undefined);

    if (!baseUrl) {
        return undefined;
    }

    const url = new URL(baseUrl);
    url.searchParams.set("token", resetToken);
    return url.toString();
};

const sendPasswordResetEmail = async (user: { name: string; email: string }, resetToken: string, expiresInMinutes: number) => {
    const resetLink = buildPasswordResetLink(resetToken);

    if (!resetLink || !isEmailConfigured()) {
        console.error("Password reset email not sent: configure APP_URL (or PASSWORD_RESET_URL) and SMTP settings");
        return;
    }

    const text = [
        `Hello ${user.name},`,
        "",
        "We received a request to reset your Perfect Gifts Station password.",
        `Open this link to set a new password (valid for ${expiresInMinutes} minutes):`,
        resetLink,
        "",
        "If you did not request this, you can ignore this email. Your password will not change.",
    ].join("\n");

    const html = [
        `<p>Hello ${escapeHtml(user.name)},</p>`,
        "<p>We received a request to reset your Perfect Gifts Station password.</p>",
        `<p><a href="${escapeHtml(resetLink)}">Reset your password</a> (valid for ${expiresInMinutes} minutes)</p>`,
        "<p>If you did not request this, you can ignore this email. Your password will not change.</p>",
    ].join("");

    await sendEmailSafely({
        to: user.email,
        subject: "[Perfect Gifts Station] Reset your password",
        text,
        html,
    });
};

const forgotPassword = async (payload: ForgotPasswordPayload) => {
    try {
        const email = normalizeEmail(payload.email || "");
        validateEmail(email);

        const user = await prisma.user.findUnique({ where: { email } });
        if (!user) {
            return {
                message: "If the email exists, password reset instructions will be sent.",
            };
        }

        const resetToken = crypto.randomBytes(32).toString("hex");
        const tokenHash = hashToken(resetToken);
        const expiresInMinutes = Number(config.reset_token_expires_in_minutes || 15);
        const expiresAt = new Date(Date.now() + expiresInMinutes * 60 * 1000);

        await prisma.$transaction([
            // Only the newest link should work; retire any older unused ones.
            prisma.passwordResetToken.updateMany({
                where: { userId: user.id, usedAt: null },
                data: { usedAt: new Date() },
            }),
            prisma.passwordResetToken.create({
                data: {
                    userId: user.id,
                    tokenHash,
                    expiresAt,
                },
            }),
        ]);

        // Fire-and-forget: awaiting SMTP would make responses for existing
        // emails measurably slower, leaking which addresses are registered.
        void sendPasswordResetEmail(user, resetToken, expiresInMinutes).catch((error) => {
            console.error("Password reset email failed", error);
        });

        return {
            message: "If the email exists, password reset instructions will be sent.",
            resetToken,
            expiresAt,
        };
    } catch (error) {
        throw error;
    }
};

const resetPassword = async (payload: ResetPasswordPayload) => {
    try {
        if (!payload.token) {
            throw new AppError(400, "Reset token is required");
        }

        validatePassword(payload.password);

        const tokenHash = hashToken(payload.token);
        const resetToken = await prisma.passwordResetToken.findUnique({
            where: { tokenHash },
            include: { user: true },
        });

        if (!resetToken || resetToken.usedAt || resetToken.expiresAt < new Date()) {
            throw new AppError(400, "Reset token is invalid or expired");
        }

        const password = await bcrypt.hash(payload.password, getSaltRounds());

        await prisma.$transaction([
            prisma.user.update({
                where: { id: resetToken.userId },
                data: {
                    password,
                    refreshTokenHash: null,
                    passwordChangedAt: new Date(),
                },
            }),
            prisma.passwordResetToken.update({
                where: { id: resetToken.id },
                data: { usedAt: new Date() },
            }),
        ]);

        // The owner proved control of the inbox; let them log in right away.
        await loginThrottle.reset(resetToken.user.email);

        return { message: "Password reset successfully" };
    } catch (error) {
        throw error;
    }
};

const changePassword = async (userId: string, payload: ChangePasswordPayload) => {
    try {
        if (!payload.currentPassword) {
            throw new AppError(400, "Current password is required");
        }

        validatePassword(payload.newPassword, "New password");

        const user = await prisma.user.findUnique({ where: { id: userId } });
        if (!user) {
            throw new AppError(404, "User not found");
        }

        const isPasswordValid = await bcrypt.compare(payload.currentPassword, user.password);
        if (!isPasswordValid) {
            throw new AppError(401, "Current password is incorrect");
        }

        const password = await bcrypt.hash(payload.newPassword, getSaltRounds());
        await prisma.user.update({
            where: { id: user.id },
            data: {
                password,
                refreshTokenHash: null,
                passwordChangedAt: new Date(),
            },
        });

        return { message: "Password changed successfully" };
    } catch (error) {
        throw error;
    }
};

const refreshToken = async (refreshTokenValue: string): Promise<AuthResponse> => {
    try {
        if (!refreshTokenValue) {
            throw new AppError(401, "Refresh token is required");
        }

        const decoded = jwt.verify(refreshTokenValue, getRefreshSecret()) as TokenPayload;
        const user = await prisma.user.findUnique({ where: { id: decoded.userId } });

        if (!user || !user.refreshTokenHash || user.status !== "ACTIVE") {
            throw new AppError(401, "Invalid refresh token");
        }

        if (!isRefreshTokenHashMatch(refreshTokenValue, user.refreshTokenHash)) {
            throw new AppError(401, "Invalid refresh token");
        }

        return buildAuthResponse(mapUser(user));
    } catch (error) {
        throw error;
    }
};

const logout = async (userId: string | undefined) => {
    try {
        if (userId) {
            await prisma.user.update({
                where: { id: userId },
                data: { refreshTokenHash: null },
            });
        }

        return { message: "Logged out successfully" };
    } catch (error) {
        throw error;
    }
};

const verifyAccessToken = (token: string): TokenPayload => {
    try {
        return jwt.verify(token, getAccessSecret()) as TokenPayload;
    } catch (error) {
        throw error;
    }
};

export const AuthService = {
    register,
    login,
    getCurrentUser,
    forgotPassword,
    resetPassword,
    changePassword,
    refreshToken,
    logout,
    verifyAccessToken,
};
