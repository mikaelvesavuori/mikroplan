// @ts-check
import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";

export default defineConfig({
  site: "https://mikrosuite.com",
  base: "/plan/docs",
  integrations: [
    starlight({
      title: "MikroPlan Docs",
      description:
        "Documentation for the minimal local-first MikroPlan Kanban app for owned work and lightweight collaboration.",
      favicon: "/favicon.svg",
      customCss: ["./src/styles/custom.css"],
      social: [
        {
          icon: "github",
          label: "GitHub",
          href: "https://github.com/mikaelvesavuori/mikroplan",
        },
      ],
      sidebar: [
        {
          label: "Getting Started",
          items: [
            { label: "What is MikroPlan?", slug: "getting-started/intro" },
            { label: "Installation", slug: "getting-started/installation" },
          ],
        },
        {
          label: "Guides",
          items: [
            { label: "Configuration", slug: "guides/configuration" },
            { label: "Boards and Work Items", slug: "guides/boards-and-work-items" },
            {
              label: "Filtering and Commands",
              slug: "guides/filtering-and-command-palette",
            },
            { label: "Local Data and Backups", slug: "guides/local-data-and-backups" },
            { label: "Authentication", slug: "guides/authentication" },
            { label: "Deployment", slug: "guides/deployment" },
          ],
        },
        {
          label: "Reference",
          items: [
            { label: "Comparison", slug: "reference/comparison" },
            { label: "Architecture", slug: "reference/architecture" },
            { label: "API Reference", slug: "reference/api" },
          ],
        },
      ],
    }),
  ],
});
