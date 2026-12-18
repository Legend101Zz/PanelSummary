import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// The component tests render with react-dom/server; the classic JSX transform needs React in scope, so use the automatic one.
// "@/" is the frontend root, as in tsconfig.json.
export default defineConfig({
  esbuild: { jsx: "automatic" },
  resolve: { alias: { "@": fileURLToPath(new URL(".", import.meta.url)) } },
});
