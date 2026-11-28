// Loaded before every test file (see the "test" script in package.json).
// Gives config a complete, deterministic environment so tests never depend on
// a developer's local .env, and never need a database or Redis: values set
// here win because dotenv does not override existing variables.
const testEnv: Record<string, string> = {
    NODE_ENV: "test",
    DATABASE_URL: "mysql://test:test@127.0.0.1:3306/test_db",
    JWT_ACCESS_SECRETE: "test-access-secret-at-least-32-characters",
    JWT_REFRESH_SECRETE: "test-refresh-secret-at-least-32-characters",
    APP_URL: "https://shop.example.com,https://admin.example.com",
    REDIS_URL: "",
    SMTP_HOST: "",
};

for (const [key, value] of Object.entries(testEnv)) {
    process.env[key] = value;
}
