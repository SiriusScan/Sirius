/**
 * This is the client-side entrypoint for your tRPC API. It is used to create the `api` object which
 * contains the Next.js App-wrapper, as well as your type-safe React Query hooks.
 *
 * We also create a few inference helpers for input and output types.
 */
import { httpBatchLink, httpLink, splitLink, loggerLink } from "@trpc/client";
import { createTRPCNext } from "@trpc/next";
import { type inferRouterInputs, type inferRouterOutputs } from "@trpc/server";
import superjson from "superjson";
import { type AppRouter } from "~/server/api/root";
import { skipTerminalLogging } from "./api-logger";

const getBaseUrl = () => {
  if (typeof window !== "undefined") return ""; // browser should use relative url
  if (process.env.VERCEL_URL) return `https://${process.env.VERCEL_URL}`; // SSR should use vercel url
  // Use SIRIUS_API_URL for internal Docker network communication
  if (process.env.SIRIUS_API_URL) return process.env.SIRIUS_API_URL;
  return `http://localhost:${process.env.PORT ?? 3000}`; // fallback for localhost
};

const fetchWithTimeout: typeof fetch = (input, options) => {
  if (typeof window === "undefined") return fetch(input, options);
  const url = input instanceof Request ? input.url : String(input);
  const timeout = url.includes("terminal.executeCommand")
    ? 300000
    : url.includes("agent.") || url.includes("agentScan.startAgentScan") ? 30000 : 15000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  return fetch(input, { ...options, signal: controller.signal })
    .finally(() => clearTimeout(timer));
};

export function createHttpTransport(fetcher = fetchWithTimeout) {
  const options = { url: `${getBaseUrl()}/api/trpc`, fetch: fetcher };
  return splitLink<AppRouter>({
    condition: (op) => op.context.skipBatch === true,
    true: httpLink(options),
    false: httpBatchLink(options),
  });
}

/** A set of type-safe react-query hooks for your tRPC API. */
export const api = createTRPCNext<AppRouter>({
  config() {
    return {
      /**
       * Transformer used for data de-serialization from the server.
       *
       * @see https://trpc.io/docs/data-transformers
       */
      transformer: superjson,

      /**
       * Links used to determine request flow from client to server.
       *
       * @see https://trpc.io/docs/links
       */
      links: [
        skipTerminalLogging(loggerLink<AppRouter>({
          enabled: (opts) =>
            process.env.NODE_ENV === "development" ||
            (opts.direction === "down" && opts.result instanceof Error),
        })),
        createHttpTransport(),
      ],

      /**
       * Query client configuration optimized for terminal operations
       */
      queryClientConfig: {
        defaultOptions: {
          queries: {
            // Prevent queries from blocking navigation
            staleTime: 30 * 1000, // 30 seconds
            retry: (failureCount, error) => {
              const message = error instanceof Error ? error.message : "";
              // Don't retry timeout errors from long-running operations
              if (
                message.includes("aborted") ||
                message.includes("signal")
              ) {
                return false;
              }
              // Don't retry if navigation is happening
              if (message.includes("fetch")) {
                return false;
              }
              return failureCount < 2;
            },
            retryDelay: 1000,
            refetchOnWindowFocus: false,
            refetchOnMount: true,
            // Disable automatic refetching during navigation
            refetchOnReconnect: "always",
          },
          mutations: {
            retry: (failureCount, error) => {
              const message = error instanceof Error ? error.message : "";
              // Don't retry timeout errors from long-running operations
              if (
                message.includes("aborted") ||
                message.includes("signal")
              ) {
                return false;
              }
              return failureCount < 1;
            },
          },
        },
      },
    };
  },
  /**
   * Whether tRPC should await queries when server rendering pages.
   *
   * @see https://trpc.io/docs/nextjs#ssr-boolean-default-false
   */
  ssr: false,
});

/**
 * Inference helper for inputs.
 *
 * @example type HelloInput = RouterInputs['example']['hello']
 */
export type RouterInputs = inferRouterInputs<AppRouter>;

/**
 * Inference helper for outputs.
 *
 * @example type HelloOutput = RouterOutputs['example']['hello']
 */
export type RouterOutputs = inferRouterOutputs<AppRouter>;
