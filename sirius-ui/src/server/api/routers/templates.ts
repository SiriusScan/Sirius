import { z } from "zod";
import { createTRPCRouter, protectedProcedure } from "~/server/api/trpc";
import type { AgentScanConfig } from "~/types/scanTypes";
import { API_BASE_URL, apiFetch } from "~/server/api/shared/apiClient";
import {
  readApiJson,
  requireApiOk,
  requireApiOkWithDetail,
} from "~/server/api/shared/apiErrors";
import { encodePathSegment } from "~/server/api/shared/pathSegment";
import {
  scribePolicyArgsSchema,
  type ScribePolicyArgs,
} from "~/utils/scribePolicyArgs";

// Agent scan config interface - duplicates AgentScanConfig from scanTypes.ts
// Kept for Zod schema compatibility, but uses canonical type for actual data
export type AgentScanConfigData = AgentScanConfig;

// Template interfaces
export interface Template {
  id: string;
  name: string;
  description: string;
  type: "system" | "custom";
  enabled_scripts: string[];
  /** Per-module Scribe settings keyed by bare module id. Omitted when none. */
  scribe_policy_args?: ScribePolicyArgs;
  scan_options: {
    scan_types: string[];
    port_range: string;
    aggressive: boolean;
    max_retries: number;
    parallel: boolean;
    exclude_ports?: string[];
    agent_scan?: AgentScanConfigData;
  };
  created_at: string;
  updated_at: string;
}

// Zod schemas for validation
const agentScanConfigSchema = z.object({
  enabled: z.boolean(),
  mode: z.enum(["comprehensive", "templates-only", "scripts-only"]),
  agent_ids: z.array(z.string()),
  timeout: z.number(),
  concurrency: z.number(),
  template_filter: z.array(z.string()).optional(),
});

const templateOptionsSchema = z.object({
  scan_types: z.array(z.string()),
  port_range: z.string(),
  aggressive: z.boolean(),
  max_retries: z.number(),
  parallel: z.boolean(),
  exclude_ports: z.array(z.string()).optional(),
  agent_scan: agentScanConfigSchema.optional(),
});

const templateSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  type: z.enum(["system", "custom"]),
  enabled_scripts: z.array(z.string()),
  // Omit to leave stored settings to the API; {} clears them.
  scribe_policy_args: scribePolicyArgsSchema.optional(),
  scan_options: templateOptionsSchema,
  created_at: z.string().optional(),
  updated_at: z.string().optional(),
});

export const templatesRouter = createTRPCRouter({
  // Get all templates
  getTemplates: protectedProcedure.query(async () => {
    try {
      const response = await apiFetch(`${API_BASE_URL}/templates`);

      requireApiOk(response, "Failed to fetch templates");

      const templates = (await readApiJson(response)) as Template[];
      return templates;
    } catch (error) {
      console.error("Error fetching templates:", error);
      throw new Error("Failed to fetch templates");
    }
  }),

  // Get a single template by ID
  getTemplate: protectedProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ input }) => {
      const idSegment = encodePathSegment(input.id, "template id");
      try {
        const response = await apiFetch(`${API_BASE_URL}/templates/${idSegment}`);

        if (response.status === 404) {
          return null;
        }
        requireApiOk(response, "Failed to fetch template");

        const template = (await readApiJson(response)) as Template;
        return template;
      } catch (error) {
        console.error("Error fetching template:", error);
        throw new Error("Failed to fetch template");
      }
    }),

  // Create a new template
  createTemplate: protectedProcedure
    .input(templateSchema.omit({ created_at: true, updated_at: true }))
    .mutation(async ({ input }) => {
      try {
        const response = await apiFetch(`${API_BASE_URL}/templates`, {
          method: "POST",
          body: JSON.stringify(input),
        });

        await requireApiOkWithDetail(response, "Failed to create template");

        const template = (await readApiJson(response)) as Template;
        return template;
      } catch (error) {
        console.error("Error creating template:", error);
        throw error;
      }
    }),

  // Update an existing template
  updateTemplate: protectedProcedure
    .input(templateSchema.partial().extend({ id: z.string() }))
    .mutation(async ({ input }) => {
      const idSegment = encodePathSegment(input.id, "template id");
      try {
        const response = await apiFetch(`${API_BASE_URL}/templates/${idSegment}`, {
          method: "PUT",
          body: JSON.stringify(input),
        });

        await requireApiOkWithDetail(response, "Failed to update template");

        const template = (await readApiJson(response)) as Template;
        return template;
      } catch (error) {
        console.error("Error updating template:", error);
        throw error;
      }
    }),

  // Delete a template
  deleteTemplate: protectedProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ input }) => {
      const idSegment = encodePathSegment(input.id, "template id");
      try {
        const response = await apiFetch(`${API_BASE_URL}/templates/${idSegment}`, {
          method: "DELETE",
        });

        await requireApiOkWithDetail(response, "Failed to delete template");

        return { success: true };
      } catch (error) {
        console.error("Error deleting template:", error);
        throw error;
      }
    }),
});



