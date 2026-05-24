declare module "html-minifier-terser" {
  export function minify(source: string, options?: Record<string, unknown>): Promise<string>;
}
