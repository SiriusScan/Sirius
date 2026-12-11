import { z } from "zod";
import { createTRPCRouter, protectedProcedure } from "~/server/api/trpc";
import type { Repository, SyncStatus } from "~/types/repositoryTypes";
import { API_BASE_URL, apiFetch } from "~/server/api/shared/apiClient";
import { readApiJson, requireApiOk } from "~/server/api/shared/apiErrors";
import { encodePathSegment } from "~/server/api/shared/pathSegment";

// Zod schemas for validation
const addRepositorySchema = z.object({
  name: z.string().min(1, "Name is required"),
  url: z.string().url("Must be a valid URL"),
  branch: z.string().min(1, "Branch is required"),
  priority: z.number().int().positive(),
  enabled: z.boolean(),
});

const updateRepositorySchema = z.object({
  id: z.string(),
  name: z.string().min(1).optional(),
  url: z.string().url().optional(),
  branch: z.string().min(1).optional(),
  priority: z.number().int().positive().optional(),
  enabled: z.boolean().optional(),
});

const repositoryIdSchema = z.object({
  id: z.string(),
});

export const repositoriesRouter = createTRPCRouter({
  // Get all repositories
  list: protectedProcedure.query(async (): Promise<Repository[]> => {
    try {
      const response = await apiFetch(
        `${API_BASE_URL}/api/agent-templates/repositories`
      );

      if (!response.ok) {
        console.error("Failed to fetch repositories:", response.status);
        return []; // Return empty array on error
      }

      return (await readApiJson(response)) as Repository[];
    } catch (error) {
      console.error("Error fetching repositories:", error);
      return [];
    }
  }),

  // Add new repository
  add: protectedProcedure
    .input(addRepositorySchema)
    .mutation(async ({ input }): Promise<Repository> => {
      try {
        const response = await apiFetch(
          `${API_BASE_URL}/api/agent-templates/repositories`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
            },
            body: JSON.stringify(input),
          }
        );

        requireApiOk(response, "Failed to add repository");

        return (await readApiJson(response)) as Repository;
      } catch (error) {
        console.error("Error adding repository:", error);
        throw error;
      }
    }),

  // Update repository
  update: protectedProcedure
    .input(updateRepositorySchema)
    .mutation(async ({ input }): Promise<Repository> => {
      const { id, ...updates } = input;
      const idSegment = encodePathSegment(id, "repository id");
      try {
        const response = await apiFetch(
          `${API_BASE_URL}/api/agent-templates/repositories/${idSegment}`,
          {
            method: "PUT",
            headers: {
              "Content-Type": "application/json",
            },
            body: JSON.stringify(updates),
          }
        );

        requireApiOk(response, "Failed to update repository");

        return (await readApiJson(response)) as Repository;
      } catch (error) {
        console.error("Error updating repository:", error);
        throw error;
      }
    }),

  // Delete repository
  delete: protectedProcedure
    .input(repositoryIdSchema)
    .mutation(async ({ input }) => {
      const idSegment = encodePathSegment(input.id, "repository id");
      try {
        const response = await apiFetch(
          `${API_BASE_URL}/api/agent-templates/repositories/${idSegment}`,
          {
            method: "DELETE",
          }
        );

        requireApiOk(response, "Failed to delete repository");

        return await readApiJson(response);
      } catch (error) {
        console.error("Error deleting repository:", error);
        throw error;
      }
    }),

  // Trigger repository sync
  sync: protectedProcedure
    .input(repositoryIdSchema)
    .mutation(async ({ input }) => {
      const idSegment = encodePathSegment(input.id, "repository id");
      try {
        const response = await apiFetch(
          `${API_BASE_URL}/api/agent-templates/repositories/${idSegment}/sync`,
          {
            method: "POST",
          }
        );

        requireApiOk(response, "Failed to start sync");

        return await readApiJson(response);
      } catch (error) {
        console.error("Error starting sync:", error);
        throw error;
      }
    }),

  // Get sync status
  getSyncStatus: protectedProcedure
    .input(repositoryIdSchema)
    .query(async ({ input }): Promise<SyncStatus | null> => {
      const idSegment = encodePathSegment(input.id, "repository id");
      try {
        const response = await apiFetch(
          `${API_BASE_URL}/api/agent-templates/repositories/${idSegment}/sync-status`
        );

        if (response.status === 404) {
          return null;
        }
        requireApiOk(response, "Failed to fetch sync status");

        return (await readApiJson(response)) as SyncStatus;
      } catch (error) {
        console.error("Error fetching sync status:", error);
        return null;
      }
    }),
});
