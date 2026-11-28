import config from "../config";
import { prisma } from "../lib/prisma";

export const escapeHtml = (value: string) => value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");

const fallbackAdminEmail = "perfectgiftsstation@gmail.com";

// Where admin notifications go: ADMIN_EMAIL from .env, else the email saved in
// website Settings, else the shop's default address (same order the contact
// form uses, so every notification lands in the same inbox).
export const getAdminNotificationEmail = async () => {
    if (config.admin_email) {
        return config.admin_email;
    }

    const settings = await prisma.settings.findUnique({
        where: { id: "settings" },
        select: { email: true },
    });

    return settings?.email || fallbackAdminEmail;
};
