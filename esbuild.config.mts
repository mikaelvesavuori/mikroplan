import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { build } from "esbuild";
import { minify } from "html-minifier-terser";
import { transform } from "lightningcss";

const target = getTarget();
const packageVersion = JSON.parse(readFileSync("./package.json", "utf8")).version as string;

if (target === "app") {
  await buildApp();
} else if (target === "api") {
  await buildApi();
} else {
  rmSync("dist", { force: true, recursive: true });
  await buildApp();
  await buildApi();
}

async function buildApp() {
  rmSync("dist/app", { force: true, recursive: true });
  mkdirSync("dist/app", { recursive: true });

  await build({
    banner: {
      js: `/* MikroPlan v${packageVersion} | ${new Date().toISOString()} */`,
    },
    bundle: true,
    define: {
      "process.env.NODE_ENV": '"production"',
    },
    entryPoints: ["app/main.ts"],
    format: "esm",
    logLevel: "info",
    minify: true,
    outfile: "dist/app/main.js",
    platform: "browser",
    sourcemap: false,
    target: ["chrome109", "safari16", "edge109", "firefox109"],
    treeShaking: true,
  });

  const css = transform({
    code: Buffer.from(readFileSync("app/styles.css")),
    filename: "styles.css",
    minify: true,
    sourceMap: false,
  }).code;
  writeFileSync("dist/app/styles.css", css);

  const html = await minify(readFileSync("app/index.html", "utf8"), {
    collapseWhitespace: true,
    minifyCSS: true,
    minifyJS: true,
    removeComments: true,
  });
  writeFileSync("dist/app/index.html", html);
  writeFileSync("dist/app/app-icon.svg", readFileSync("app/app-icon.svg"));
  writeFileSync("dist/app/app-icon-192.png", readFileSync("app/app-icon-192.png"));
  writeFileSync("dist/app/app-icon-512.png", readFileSync("app/app-icon-512.png"));
  writeFileSync("dist/app/apple-touch-icon.png", readFileSync("app/apple-touch-icon.png"));
  writeFileSync("dist/app/favicon.svg", readFileSync("app/favicon.svg"));
  writeFileSync("dist/app/favicon-16.png", readFileSync("app/favicon-16.png"));
  writeFileSync("dist/app/favicon-32.png", readFileSync("app/favicon-32.png"));
  writeFileSync("dist/app/favicon.ico", readFileSync("app/favicon.ico"));
  writeFileSync("dist/app/manifest.webmanifest", readFileSync("app/manifest.webmanifest"));
  writeFileSync("dist/app/config.json", readFileSync("app/config.json"));
}

async function buildApi() {
  rmSync("dist/server", { force: true, recursive: true });
  mkdirSync("dist/server", { recursive: true });
  await build({
    banner: {
      js: `/* MikroPlan Server v${packageVersion} | ${new Date().toISOString()} */`,
    },
    bundle: true,
    define: {
      "process.env.NODE_ENV": '"production"',
    },
    entryPoints: ["api/src/server.ts"],
    external: ["mikroauth", "node:*"],
    format: "esm",
    logLevel: "info",
    minify: true,
    outfile: "dist/server/server.mjs",
    platform: "node",
    sourcemap: false,
    target: "node25",
    treeShaking: true,
  });
}

function getTarget() {
  const targetIndex = process.argv.indexOf("--target");
  return targetIndex >= 0 ? process.argv[targetIndex + 1] : "all";
}
