import type { Server } from "node:http";
import app from "./app";
import config from "./config";
import { prisma } from "./lib/prisma";

const port = config.port;
const shutdownTimeoutMs = 10_000;
let server: Server | undefined;
let isShuttingDown = false;

const closeServer = () => new Promise<void>((resolve) => {
    if (!server) {
        resolve();
        return;
    }

    // Stop accepting new connections and wait for in-flight requests to
    // finish; drop idle keep-alive sockets so close() can complete.
    server.close(() => resolve());
    server.closeIdleConnections();
});

const shutdown = async (reason: string, exitCode = 0) => {
    // A second Ctrl+C / SIGTERM while shutting down must not start another run.
    if (isShuttingDown) {
        return;
    }
    isShuttingDown = true;

    console.log(`${reason} received. Shutting down server...`);

    // If something hangs (a stuck request or DB call), don't hang forever:
    // process managers (PM2, systemd, Docker) expect the process to exit.
    const forceExit = setTimeout(() => {
        console.error(`Shutdown did not finish within ${shutdownTimeoutMs}ms, forcing exit`);
        process.exit(1);
    }, shutdownTimeoutMs);
    forceExit.unref();

    try {
        await closeServer();
        console.log("HTTP server closed");

        await prisma.$disconnect();
        console.log("Prisma disconnected from the database successfully");
    } catch (error) {
        console.error("Error during shutdown", error);
        exitCode = 1;
    } finally {
        process.exit(exitCode);
    }
};

const main = async () => {
    try {
        await prisma.$connect();
        // With a driver adapter, $connect() doesn't open a connection, so it
        // "succeeds" even when MySQL is down. Run a real query so a wrong
        // DATABASE_URL fails at startup, not on the first customer request.
        await prisma.$queryRaw`SELECT 1`;
        console.log("Prisma connected to the database successfully");

        server = app.listen(port, () => {
            console.log(`Server is running on ${port}`);
        });

        // e.g. EADDRINUSE: report clearly and exit instead of an unhandled crash.
        server.on("error", (error: NodeJS.ErrnoException) => {
            console.error(error.code === "EADDRINUSE"
                ? `Port ${port} is already in use`
                : `HTTP server error: ${error.message}`);
            void shutdown("Server error", 1);
        });
    } catch (error) {
        console.error("Error starting the server", error);
        await prisma.$disconnect().catch(() => undefined);
        process.exit(1);
    }
};

process.on("SIGINT", () => {
    void shutdown("SIGINT");
});

process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
});

// A forgotten await somewhere must not leave the process in an unknown state.
process.on("unhandledRejection", (reason) => {
    console.error("Unhandled promise rejection", reason);
    void shutdown("unhandledRejection", 1);
});

process.on("uncaughtException", (error) => {
    console.error("Uncaught exception", error);
    void shutdown("uncaughtException", 1);
});

void main();
