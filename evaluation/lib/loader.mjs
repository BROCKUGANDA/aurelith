/**
 * ESM loader that resolves extensionless relative specifiers to `.ts`.
 *
 * Node's type stripping executes the real `functions/src/**` TypeScript without
 * a build step, but the project uses CommonJS-style extensionless imports
 * (`../lib/errors`). This hook adds the missing extension so the harness can
 * import the production modules **unmodified** instead of copying them.
 */
export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context);
  } catch (error) {
    const relative = specifier.startsWith(".") || specifier.startsWith("/") || /^[A-Za-z]:[\\/]/.test(specifier);
    if (!relative) throw error;
    for (const suffix of [".ts", ".tsx", "/index.ts"]) {
      try {
        return await next(specifier + suffix, context);
      } catch {
        /* try the next suffix */
      }
    }
    throw error;
  }
}
