// Lets `node --test` load the app's TypeScript straight from lib/: extensionless imports and "@/" paths
// resolve to .ts files, the same way the Next.js bundler does it.
import { registerHooks } from "node:module";
import { existsSync, statSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

registerHooks({
  resolve(specifier, context, next) {
    let spec = specifier;
    if (spec.startsWith("@/")) spec = pathToFileURL(path.join(root, spec.slice(2))).href;
    const isRel = spec.startsWith("./") || spec.startsWith("../") || spec.startsWith("file:");
    if (isRel && context.parentURL?.startsWith("file:")) {
      const base = spec.startsWith("file:") ? fileURLToPath(spec) : path.resolve(path.dirname(fileURLToPath(context.parentURL)), spec);
      if (!path.extname(base) || !existsSync(base)) {
        for (const cand of [`${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
          if (existsSync(cand) && statSync(cand).isFile()) return next(pathToFileURL(cand).href, context);
        }
      }
    }
    return next(spec, context);
  },
});
