import { defineConfig } from "tsup";

export default defineConfig({
    // server.js = the app; seed.js = first admin + default settings (npm run seed)
    entry: { server: "src/server.ts", seed: "prisma/seed.ts" },

    format: ["esm"],

    target: "esnext",

    outDir: "dist",

    clean: true,

    bundle: true,

    splitting: false,

    sourcemap: true,

    skipNodeModulesBundle: true,

    // Add this banner to shim require() for CJS dependencies
    banner: {
        js: `
    import { createRequire } from 'module';
    const require = createRequire(import.meta.url);
    `,
    },
});
