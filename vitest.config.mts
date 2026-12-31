import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
    resolve: {
        alias: [
            {
                find: /^#platform\/(.+)$/,
                replacement: fileURLToPath(new URL("./teleproto/platform/$1/node.ts", import.meta.url)),
            },
        ],
    },
    test: {
        include: ["teleproto_tests/**/*.test.ts"],
        setupFiles: ["teleproto_tests/onlyLocal.ts"],
        testTimeout: 20_000,
    },
});
