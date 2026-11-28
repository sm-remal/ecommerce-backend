import type { NextFunction, Request, Response } from "express";
import { prisma } from "../lib/prisma";
import { AuthService } from "../modules/auth/auth.service";
import { AppError } from "../utility/AppError";

type AuthenticatedUser = {
    id: string;
    email: string;
    type: "USER" | "ADMIN";
    roles: string[];
    permissions: string[];
};

export type AuthenticatedRequest = Request & {
    user?: AuthenticatedUser;
};

const getTokenFromRequest = (req: Request) => {
    const cookieToken = req.cookies?.accessToken as string | undefined;
    const authHeader = req.headers.authorization;
    const bearerToken = authHeader?.startsWith("Bearer ")
        ? authHeader.slice("Bearer ".length)
        : undefined;

    return cookieToken || bearerToken;
};

// JWT `iat` has 1-second precision, so compare at second granularity: a token
// issued in the same second as the password change (the fresh login) stays valid.
const isTokenIssuedBeforePasswordChange = (issuedAt: number | undefined, passwordChangedAt: Date | null) => {
    if (!passwordChangedAt) {
        return false;
    }

    if (typeof issuedAt !== "number") {
        return true;
    }

    return issuedAt < Math.floor(passwordChangedAt.getTime() / 1000);
};

const getAuthenticatedUser = async (userId: string, issuedAt: number | undefined): Promise<AuthenticatedUser> => {
    const user = await prisma.user.findUnique({
        where: { id: userId },
        select: {
            id: true,
            email: true,
            type: true,
            status: true,
            passwordChangedAt: true,
            roles: {
                select: {
                    role: {
                        select: {
                            name: true,
                            permissions: {
                                select: {
                                    permission: {
                                        select: {
                                            name: true,
                                            module: true,
                                        },
                                    },
                                },
                            },
                        },
                    },
                },
            },
        },
    });

    if (!user) {
        throw new AppError(401, "Unauthorized");
    }

    if (user.status !== "ACTIVE") {
        throw new AppError(403, "Account is not active");
    }

    if (isTokenIssuedBeforePasswordChange(issuedAt, user.passwordChangedAt)) {
        throw new AppError(401, "Session expired, please log in again");
    }

    const roles = user.roles.map((userRole) => userRole.role.name);
    const permissions = user.roles.flatMap((userRole) => userRole.role.permissions.flatMap(({ permission }) => [
        permission.name,
        `${permission.module}.${permission.name}`,
    ]));

    return {
        id: user.id,
        email: user.email,
        type: user.type,
        roles,
        permissions: Array.from(new Set(permissions)),
    };
};

export const authMiddleware = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
        const token = getTokenFromRequest(req);

        if (!token) {
            next(new AppError(401, "Unauthorized"));
            return;
        }

        const decoded = AuthService.verifyAccessToken(token);
        req.user = await getAuthenticatedUser(decoded.userId, decoded.iat);

        next();
    } catch (error) {
        next(error instanceof AppError ? error : new AppError(401, "Unauthorized"));
    }
};

// For public routes whose response differs for admins (e.g. draft products).
// Attaches req.user when a valid token is present; otherwise continues as a
// guest instead of failing, so an expired cookie never breaks a public page.
export const optionalAuth = async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    const token = getTokenFromRequest(req);

    if (!token) {
        next();
        return;
    }

    try {
        const decoded = AuthService.verifyAccessToken(token);
        req.user = await getAuthenticatedUser(decoded.userId, decoded.iat);
    } catch {
        delete req.user;
    }

    next();
};

export const isAdminRequest = (req: AuthenticatedRequest) => req.user?.type === "ADMIN";

export const requireAdmin =(req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!req.user?.id) {
        next(new AppError(401, "Unauthorized"));
        return;
    }

    if (req.user.type !== "ADMIN") {
        next(new AppError(403, "Forbidden: admin access required"));
        return;
    }

    next();
};

export const requirePermission = (...requiredPermissions: string[]) => (
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction,
) => {
    if (!req.user?.id) {
        next(new AppError(401, "Unauthorized"));
        return;
    }

    if (req.user.type === "ADMIN") {
        next();
        return;
    }

    const userPermissions = new Set(req.user.permissions || []);
    const hasPermissions = requiredPermissions.every((permission) => userPermissions.has(permission));

    if (!hasPermissions) {
        next(new AppError(403, "Forbidden: permission denied"));
        return;
    }

    next();
};
