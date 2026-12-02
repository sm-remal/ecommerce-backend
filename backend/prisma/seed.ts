// Database seed: creates the first admin account and the default website
// settings on a fresh database. Safe to run any number of times.
//
//   Development:  npm run seed:dev
//   Production:   npm run build && npm run seed      (runs dist/seed.js)
//
// Admin credentials come from the environment, never from this file:
//   SEED_ADMIN_EMAIL     required (falls back to ADMIN_EMAIL)
//   SEED_ADMIN_PASSWORD  optional; if empty a strong random password is
//                        generated and printed ONCE — change it after login
//   SEED_ADMIN_NAME      optional, default "Admin"
//   SEED_ADMIN_RESET_PASSWORD=true  set the password again for an existing
//                        admin (e.g. you lost it); otherwise it is kept
import crypto from "node:crypto";
import bcrypt from "bcrypt";
import config from "../src/config";
import { prisma } from "../src/lib/prisma";

const isTrue = (value: string | undefined) => ["true", "1", "yes"].includes((value ?? "").trim().toLowerCase());

// Default shop details from the project README; editable later in the admin panel.
const defaultSettings = {
    siteName: "Perfect Gifts Station",
    whatsappNumber: "01734584990",
    email: "perfectgiftsstation@gmail.com",
    address: "Collate Gate, Tongi, Gazipur",
    businessHours: "Every day from 10:00 AM to 8:00 PM",
    facebookUrl: "https://www.facebook.com/perfectgiftsstation",
    instagramUrl: "https://www.instagram.com/perfectgiftsstation",
    tiktokUrl: "https://www.tiktok.com/@perfectgiftsstation",
};

const generatePassword = () => {
    // 20 chars from an unambiguous alphabet (no 0/O, 1/l/I), ~115 bits of entropy.
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
    return Array.from(crypto.randomBytes(20), (byte) => alphabet[byte % alphabet.length]).join("");
};

const seedAdmin = async () => {
    const email = (process.env.SEED_ADMIN_EMAIL || process.env.ADMIN_EMAIL || "").trim().toLowerCase();
    const name = (process.env.SEED_ADMIN_NAME || "Admin").trim();
    const providedPassword = process.env.SEED_ADMIN_PASSWORD || "";
    const resetPassword = isTrue(process.env.SEED_ADMIN_RESET_PASSWORD);

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        throw new Error("Set SEED_ADMIN_EMAIL (or ADMIN_EMAIL) in .env to a valid email address");
    }

    if (providedPassword && providedPassword.length < 8) {
        throw new Error("SEED_ADMIN_PASSWORD must be at least 8 characters");
    }

    const saltRounds = Number(config.bcrypt_salt_rounds || 12);
    const existing = await prisma.user.findUnique({ where: { email }, select: { id: true, type: true, status: true } });

    if (existing && !resetPassword) {
        // Never touch an existing password unless explicitly asked; just make
        // sure the account is an active admin.
        if (existing.type !== "ADMIN" || existing.status !== "ACTIVE") {
            await prisma.user.update({ where: { id: existing.id }, data: { type: "ADMIN", status: "ACTIVE" } });
            console.log(`✔ ${email} already existed — promoted to an active ADMIN (password unchanged)`);
        } else {
            console.log(`✔ Admin ${email} already exists — nothing to do (password unchanged)`);
        }
        return;
    }

    const password = providedPassword || generatePassword();
    const passwordHash = await bcrypt.hash(password, saltRounds);

    if (existing) {
        // Reset: new password, all old sessions revoked.
        await prisma.user.update({
            where: { id: existing.id },
            data: { password: passwordHash, type: "ADMIN", status: "ACTIVE", refreshTokenHash: null, passwordChangedAt: new Date() },
        });
        console.log(`✔ Admin ${email}: password reset, old sessions signed out`);
    } else {
        await prisma.user.create({
            data: { name, email, password: passwordHash, type: "ADMIN", status: "ACTIVE" },
        });
        console.log(`✔ Admin account created: ${email}`);
    }

    if (!providedPassword) {
        console.log("");
        console.log("  ┌────────────────────────────────────────────────────────────┐");
        console.log(`  │ Generated password: ${password.padEnd(39)}│`);
        console.log("  │ Shown only once. Log in and change it right away.          │");
        console.log("  └────────────────────────────────────────────────────────────┘");
        console.log("");
    }
};

const seedSettings = async () => {
    const existing = await prisma.settings.findUnique({ where: { id: "settings" }, select: { id: true } });
    if (existing) {
        console.log("✔ Website settings already exist — left unchanged");
        return;
    }

    await prisma.settings.create({ data: { id: "settings", ...defaultSettings } });
    console.log("✔ Default website settings created (edit them in the admin panel)");
};

const main = async () => {
    console.log(`Seeding ${config.database.database} on ${config.database.host}:${config.database.port} ...`);
    await seedAdmin();
    await seedSettings();
    console.log("Seed finished.");
};

main()
    .catch((error) => {
        console.error(`✖ Seed failed: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
    })
    .finally(async () => {
        await prisma.$disconnect();
    });
