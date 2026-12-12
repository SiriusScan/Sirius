import createMDX from "@next/mdx";
/**
 * Import environment configuration
 */
await import("./src/env.mjs");

/** @type {import("next").NextConfig} */
const config = {
  reactStrictMode: true,
  swcMinify: true,
  pageExtensions: ["js", "jsx", "md", "mdx", "ts", "tsx"],

  // Better error handling for routing
  onDemandEntries: {
    // period (in ms) where the server will keep pages in the buffer
    maxInactiveAge: 25 * 1000,
    // number of pages that should be kept simultaneously without being disposed
    pagesBufferLength: 2,
  },

  async redirects() {
    return [
      {
        source: "/host",
        destination: "/environment",
        permanent: false,
      },
    ];
  },

  /**
   * If you are using `appDir` then you must comment the below `i18n` config out.
   *
   * @see https://github.com/vercel/next.js/issues/41980
   */
  i18n: {
    locales: ["en"],
    defaultLocale: "en",
  },
};

const withMDX = createMDX({
  // Add markdown plugins here, as desired
});

export default withMDX(config);
